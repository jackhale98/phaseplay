import type { Hono } from 'hono';
import {
  can,
  baseCan,
  typesInCategory,
  type AnswerCounts,
  type RsvpCounts,
  type SyncResponse,
} from '@phaseplay/shared';
import type { AppEnv } from '../env';
import { route } from '../lib/router';
import { notFound } from '../lib/http';
import {
  DRILL_META_COLS,
  EVENT_COLS,
  OPTION_COLS,
  ANSWER_COLS,
  RSVP_COLS,
  optionFromRow,
  answerFromRow,
  MEMBER_COLS,
  ROLE_COLS,
  roleFromRow,
  PLAN_COLS,
  PLAY_META_COLS,
  SHEET_COLS,
  ITEM_COLS,
  HANDOFF_COLS,
  itemFromRow,
  handoffFromRow,
  TEAM_COLS,
  drillMetaFromRow,
  eventFromRow,
  memberFromRow,
  planFromRow,
  playMetaFromRow,
  rsvpFromRow,
  seasonFromRow,
  sheetFromRow,
  teamFromRow,
} from '../db/rows';

/** `a, b AS c` → `json_object('a', a, 'c', b)` so one SQL statement can return every table. */
function jsonObject(cols: string): string {
  return (
    'json_object(' +
    cols
      .split(', ')
      .map((c) => {
        const [expr, alias] = c.split(' AS ');
        return `'${(alias ?? expr)!.trim()}', ${expr!.trim()}`;
      })
      .join(', ') +
    ')'
  );
}
const arr = (cols: string, from: string) =>
  `(SELECT json_group_array(${jsonObject(cols)}) FROM ${from})`;

/** Overlap window so rows committed concurrently with the previous sync are never missed. */
const OVERLAP_MS = 10_000;
/** Replies a player may see under the team's "who's going" setting (shared `playersSeeReplies`). */
const GAME_TYPES = typesInCategory('games')
  .map((t) => `'${t}'`)
  .join(', ');
const PLAYERS_SEE = `(SELECT rsvp_visibility FROM teams WHERE id = ?1) = 'all' OR ((SELECT rsvp_visibility FROM teams WHERE id = ?1) = 'games' AND event_id IN (SELECT id FROM events WHERE team_id = ?1 AND type IN (${GAME_TYPES})))`;
/** A full sync only carries dates and answers of proposals still open (not confirmed or dropped). */
const OPEN_PROPOSAL = `event_id IN (SELECT id FROM events WHERE team_id = ?1 AND status = 'proposed' AND deleted_at IS NULL)`;
/** A full sync leaves out replies to events that finished long ago, to keep payloads small. */
const FULL_WINDOW_MS = 120 * 86400e3;
/**
 * Which replies to send. A full sync goes by the event's date as well as the reply's: a "yes" given
 * months before a game that's still to come must be there. Two statements rather than one `OR`, so
 * the every-minute delta keeps using the (team_id, updated_at) index.
 */
const REPLIES = {
  full: `(updated_at > ?5 OR event_id IN (SELECT id FROM events WHERE team_id = ?1 AND starts_at > ?5))`,
  delta: `updated_at > max(?2, ?5)`,
};

const syncSql = (replies: string) => `SELECT
  (SELECT ${jsonObject(TEAM_COLS)} FROM teams WHERE id = ?1) AS team,
  ${arr(MEMBER_COLS, `memberships WHERE team_id = ?1 AND updated_at > ?2 AND (?3 = 1 OR status != 'pending') AND (?2 > 0 OR status != 'removed')`)} AS members,
  ${arr('id, team_id, name, starts_on, ends_on, updated_at, deleted_at', `seasons WHERE team_id = ?1 AND updated_at > ?2 AND (?2 > 0 OR deleted_at IS NULL)`)} AS seasons,
  ${arr(EVENT_COLS, `events WHERE team_id = ?1 AND updated_at > ?2 AND (?2 > 0 OR (deleted_at IS NULL AND status != 'dropped')) AND (?10 = 1 OR status != 'proposed')`)} AS events,
  ${arr(RSVP_COLS, `rsvps WHERE team_id = ?1 AND ${replies} AND (?3 = 1 OR member_id = ?4 OR ${PLAYERS_SEE})`)} AS rsvps,
  (SELECT json_group_array(json_object('event_id', event_id, 'yes', y, 'no', n, 'maybe', m)) FROM (
     SELECT event_id, sum(status = 'yes') AS y, sum(status = 'no') AS n, sum(status = 'maybe') AS m FROM rsvps
     WHERE team_id = ?1 AND event_id IN (SELECT event_id FROM rsvps WHERE team_id = ?1 AND ${replies})
     GROUP BY event_id)) AS counts,
  ${arr(OPTION_COLS, `event_options WHERE ?10 = 1 AND team_id = ?1 AND updated_at > ?2 AND (?2 > 0 OR (deleted_at IS NULL AND ${OPEN_PROPOSAL}))`)} AS options,
  ${arr(ANSWER_COLS, `proposal_answers WHERE ?10 = 1 AND team_id = ?1 AND updated_at > ?2 AND (?2 > 0 OR ${OPEN_PROPOSAL}) AND (?3 = 1 OR member_id = ?4 OR ${PLAYERS_SEE})`)} AS answers,
  (SELECT json_group_array(json_object('option_id', option_id, 'in', y, 'cant', n)) FROM (
     SELECT option_id, sum(answer = 'in') AS y, sum(answer = 'cant') AS n FROM proposal_answers
     WHERE ?10 = 1 AND team_id = ?1 AND event_id IN (SELECT event_id FROM proposal_answers WHERE team_id = ?1 AND updated_at > ?2) AND (?2 > 0 OR ${OPEN_PROPOSAL})
     GROUP BY option_id)) AS answer_counts,
  ${arr(SHEET_COLS, `team_sheets WHERE team_id = ?1 AND updated_at > ?2 AND (?6 = 1 OR published IS NOT NULL)`)} AS sheets,
  ${arr(ROLE_COLS, `team_roles WHERE team_id = ?1 AND updated_at > ?2 AND (?2 > 0 OR deleted_at IS NULL)`)} AS roles,
  ${arr(PLAY_META_COLS, `plays WHERE team_id = ?1 AND updated_at > ?2 AND (?2 > 0 OR deleted_at IS NULL) AND (?7 = 1 OR visibility = 'team' OR deleted_at IS NOT NULL OR ?2 > 0)`)} AS plays,
  ${arr(DRILL_META_COLS, `drills WHERE team_id = ?1 AND updated_at > ?2 AND (?2 > 0 OR deleted_at IS NULL) AND (?8 = 1 OR visibility = 'team' OR deleted_at IS NOT NULL OR ?2 > 0)`)} AS drills,
  ${arr(PLAN_COLS, `practice_plans WHERE team_id = ?1 AND updated_at > ?2 AND (?2 > 0 OR deleted_at IS NULL) AND (?9 = 1 OR visibility = 'team' OR deleted_at IS NOT NULL OR ?2 > 0)`)} AS plans,
  ${arr(ITEM_COLS, `inventory_items WHERE team_id = ?1 AND updated_at > ?2 AND (?2 > 0 OR deleted_at IS NULL)`)} AS items,
  ${arr(HANDOFF_COLS, `inventory_handoffs WHERE team_id = ?1 AND (resolved_at IS NULL OR (?2 > 0 AND updated_at > ?2))`)} AS handoffs`;
const SYNC_SQL = { full: syncSql(REPLIES.full), delta: syncSql(REPLIES.delta) };

/**
 * A row a player can no longer see (made coach-only since their last sync) is sent as a bare
 * tombstone, so it disappears from their cache without leaking its contents.
 */
const hidden =
  (coach: boolean) =>
  <T extends { id: string; visibility: string; deletedAt: number | null; updatedAt: number }>(
    r: T,
  ): T =>
    coach || r.visibility === 'team' || r.deletedAt
      ? r
      : ({
          id: r.id,
          visibility: r.visibility,
          deletedAt: r.updatedAt,
          updatedAt: r.updatedAt,
        } as T);

export function syncRoutes(app: Hono<AppEnv>) {
  /** The main read path: one membership check + one statement returning every changed row. */
  route(app, 'teams.sync', async (c) => {
    const me = c.var.member;
    const t = Date.now();
    const sinceRaw = Number(c.req.query('since') ?? 0);
    let since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.max(1, sinceRaw - OVERLAP_MS) : 0;
    // A change to your base role or team roles changes what you may see: start from a full sync.
    if (since && Math.max(me.updatedAt, c.var.rolesUpdatedAt) > sinceRaw) since = 0;
    const p = c.var.perms;
    const staff = can(p, 'availability.view');
    const drafts = can(p, 'sheets.view_draft');
    const plays = can(p, 'plays.view_private');
    const drills = can(p, 'drills.view_private');
    const plans = can(p, 'practice.view_private');
    const kit = can(p, 'inventory.manage');
    const notes = baseCan(me.role, 'availability.view', p.overrides);
    const row = await c.var.db
      .prepare(since ? SYNC_SQL.delta : SYNC_SQL.full)
      .bind(
        me.teamId,
        since,
        staff ? 1 : 0,
        me.id,
        since ? 0 : t - FULL_WINDOW_MS,
        drafts ? 1 : 0,
        plays ? 1 : 0,
        drills ? 1 : 0,
        plans ? 1 : 0,
        // Builds that know proposals ask for them; older ones never see a proposal as a fixture.
        (c.req.query('caps') ?? '').split(',').includes('proposals') ? 1 : 0,
      )
      .first<Record<string, string>>();
    if (!row?.team) throw notFound();
    const list = (k: string) => JSON.parse(row[k] ?? '[]') as Record<string, unknown>[];
    // Players never see other members' RSVP rows, only counts.
    const rsvpCounts: Record<string, RsvpCounts> = {};
    for (const r of list('counts'))
      rsvpCounts[r.event_id as string] = {
        yes: Number(r.yes ?? 0),
        no: Number(r.no ?? 0),
        maybe: Number(r.maybe ?? 0),
      };
    // Everyone sees how many are in for each proposed date; names follow the same rule as replies.
    const answerCounts: Record<string, AnswerCounts> = {};
    for (const r of list('answer_counts'))
      answerCounts[r.option_id as string] = { in: Number(r.in ?? 0), cant: Number(r.cant ?? 0) };
    const res: SyncResponse = {
      cursor: t,
      full: since === 0,
      team: teamFromRow(JSON.parse(row.team)),
      me,
      members: list('members').map(memberFromRow),
      roles: list('roles').map(roleFromRow),
      seasons: list('seasons').map(seasonFromRow),
      // A dropped proposal is a tombstone, so every build (old ones ignore status) removes it.
      events: list('events')
        .map(eventFromRow)
        .map((e) =>
          e.status === 'dropped' && !e.deletedAt ? { ...e, deletedAt: e.updatedAt } : e,
        ),
      // RSVP notes stay with staff by main role (as the team configures it); a team-role grant
      // shows replies, never notes.
      rsvps: list('rsvps').map((r) => rsvpFromRow(r, notes || r.member_id === me.id)),
      rsvpCounts,
      options: list('options').map(optionFromRow),
      answers: list('answers').map(answerFromRow),
      answerCounts,
      sheets: list('sheets')
        .map((r) => sheetFromRow(r, !drafts))
        .filter((s) => s !== null),
      plays: list('plays').map(playMetaFromRow).map(hidden(plays)),
      drills: list('drills').map(drillMetaFromRow).map(hidden(drills)),
      plans: list('plans').map(planFromRow).map(hidden(plans)),
      // Item notes are for kit managers; a handover's note for the two people involved.
      items: list('items').map((r) => itemFromRow(r, kit)),
      handoffs: list('handoffs').map((r) =>
        handoffFromRow(r, kit || r.from_member_id === me.id || r.to_member_id === me.id),
      ),
    };
    return c.json(res);
  });
}
