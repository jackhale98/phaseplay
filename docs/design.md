# Design and UX

## Principles

1. **Two taps to anything weekly.** RSVP, check who's in, open the team sheet, watch the new play.
2. **Instant by default.** Render from cache, write optimistically, sync quietly.
3. **Calm and confident.** A sporty feel that stays restrained: generous space, strong type, one accent colour.
4. **Undo over confirm.** Destructive actions show a 5-second undo toast. Confirm dialogs are only for irreversible things like deleting a team or account.
5. **Thumb-first on mobile, keyboard-first on desktop.** It's the same app, with each layout built properly.

## Brand

The brand kit lives in `brand/` (see `brand/README.md`); `scripts/brand/build.py` builds it into `apps/web/static/brand/` (ribbon text outlined with Archivo), the icons and the wordmark font.
- The logo is a shield crest with a loop play on a striped pitch and a PHASEPLAY ribbon. Use `phaseplay-mark.svg` (no ribbon) at 64 px and below (`#lib/marketing/Logo.svelte` inlines it).
- The loading state everywhere is `phaseplay-loader.svg`, which runs the play in a loop (`#lib/components/Loader.svelte`, shown after 300 ms). Don't add other spinners.
- Brand colours (Ink, Pitch, Chalk, Paper, Amber) seed the design tokens below. Amber is reserved for the ball and key accents.
- The wordmark is Archivo expanded, weight 800, all caps (`#lib/marketing/Wordmark.svelte`, a 2 KB caps-only font subset).

## Visual language

- **Tokens** are CSS custom properties in `apps/web/src/lib/styles/tokens.css`:
  - colour: a neutral scale, surfaces, text, and the accent with on-accent
  - selected state: `--sel` / `--on-sel`, a solid fill (never a tint) for the current tab, segment, nav item, designer tool and chosen chips; it differs from the surface by ≥ 3:1 and carries ≥ 4.5:1 text in both themes for any team colour (`e2e/specs/selected-state.spec.ts`)
  - spacing on a 4 px base
  - radius (6/10/16/full) and elevation (3 levels)
  - motion: 120/200/320 ms, standard and emphasised easing
  - z-index layers
- **Type:** one self-hosted variable sans (open licence, Latin subset, woff2). Use tabular numerals for times, scores and clocks. Scale: 12/14/16/20/24/32/40.
- **Themes:** light and dark follow the system, with a manual override.
- **Team theming:** the accent comes from the team colours. On-accent text is chosen automatically to pass WCAG AA, and the accent is nudged if it can't.
- **Icons:** one open icon set, imported per icon as inline SVG.
- **Pitch themes** (shared with diagrams): *Grass* (striped greens, white lines), *Chalkboard* (dark slate) and *Print* (white, high contrast).
- **Shapes carry meaning:** attackers are circles and defenders are rounded squares, so colour is never the only signal.

## Layout

| Breakpoint | Navigation | Pattern |
| --- | --- | --- |
| < 768 px (mobile) | Bottom tab bar: **Home, Schedule, Squad, Playbook (Plays · Drills), More** | Single column; bottom sheets for create and edit; full-screen match mode; safe-area insets |
| 768–1199 px (tablet) | Navigation rail | Two-pane list/detail |
| ≥ 1200 px (desktop) | Sidebar with team switcher | List/detail, side panels, command palette (⌘/Ctrl-K), shortcut sheet (`?`) |

**Home** shows:
- the next event card with my RSVP buttons
- events still awaiting my RSVP
- the latest published team sheet
- new plays shared with me
- for coaches, availability at a glance and non-responders

## Key screens

1. **Landing** (prerendered): the hero, what Phaseplay does, and sign in / create account.
2. **Sign-up / sign-in:** display name, then the passkey prompt, then recovery codes (save, print or copy, with "I've saved these").
3. **Join** (`/join#t=…`): team crest, team name, the inviting coach and the role, then "Join with a passkey".
4. **Schedule:** an agenda list grouped by week, with a month view on desktop and filters by type.
5. **Event detail:** RSVP, meet time and kickoff, the map link, the availability board (coaches), the team sheet link and attendance.
6. **Squad:** members by position group, with jersey and positions. Coaches also see invites and pending names.
7. **Team sheet builder:** see M3 in `PLAN.md`. Pitch and list views, warnings in a collapsible tray, and Export.
8. **Playbook:** a Plays/Drills segmented control, category chips, search and filters, and cards with an animated thumbnail on hover or focus. Coaches see "seen by n/m" on plays.
    - Drill cards also show duration, contact level and player range.
    - A drill's detail page shows the diagram, coaching points, setup, equipment, variations and "Add to practice".
    - **Picture plays and drill photos:** "Upload a play" sits next to "New play" (and "Upload a drill" next to "New drill") and opens a sheet: add pages (camera roll, camera or files; drag-and-drop on laptops), each prepared in the browser with its own progress bar and cancel, then reorder with ↑/↓ buttons (keyboard and screen-reader friendly), caption and remove, plus the usual name, category, tags, format, visibility and notes. Saving needs a connection and says so when offline. Picture plays show their first page as the card thumbnail with a "Picture" marker and "n pages"; drills with only photos show a "Photo" marker. On the play/drill page the current picture fills the main column with ‹ › and a thumbnail strip; "Full screen" opens a black viewer: pinch-zoom, double-tap and swipe on phones, zoom buttons, Ctrl/⌘+wheel, ← → or PgUp/PgDn between pages (arrows move around when zoomed in), + − 0 and Esc on laptops. Accessible names come from captions, else "<title>, page n of m". Share sends every page to the share sheet on phones and downloads them on laptops. The designer, animation and video/PNG exports don't apply to picture plays and are hidden.
9. **Play editor and viewer:** see `docs/diagrams.md`.
10. **Practice planner:** a timeline of blocks with lanes for split groups, and a running total against the session slot (overrun shown in amber).
    - Add drills from the library through a bottom sheet with search, add water breaks in one tap, and see the equipment checklist.
    - Desktop has a drag-to-reorder timeline with a library side panel.
11. **Practice runner:** the current block in large type, a countdown ring, next up, the drill diagram looping, and coaching points.
    - Controls: +2 min, pause, skip, next.
    - The chime and vibration can be toggled.
12. **Match mode:** large game clock with time off/on, score, and players on field (15 v 14).
    - Primary buttons: Score, Penalty, Card, Sub and Stoppage. Each opens a 1–2 tap sheet that pre-fills the game time.
    - The Card sheet lists yellows still in the bin, each with *Upgrade to red*. A card's colour can also be corrected from the log.
    - *Kick off* and later starts first check for a start on another device (a few seconds at most, not at all offline).
    - Active sin-bin countdowns are shown, along with a scrollable timeline with edit and undo.
13. **Settings:**
    - account: passkeys, recovery codes, sign out everywhere, export, delete
    - team: details, colours, invites, members, audit log
    - roles: team roles, and *What each role can do*: a starting point (Coach-led team / Club with a committee / Custom with Reset to default), then switches grouped by area. Laptop: a table with Coach, Manager and Player columns (player cells outside the safe set show "—", read as "not available for players"). Phone: the same table showing one column, picked with a Segmented, so there is one set of inputs. Owner and Admin read "everything" (locked). Save opens one confirm listing what each role gains and loses; non-admins see it read-only. Role descriptions elsewhere (member page, invite sheet) say "Set by your club: …" once customised.
    - notifications (M7)
    - privacy

**Proposals ("Not confirmed yet")** look provisional everywhere: a dashed outline (`--tent-line`), a lighter fill (`--tent-fill`) and a "Tentative" or "Date poll" chip; the month view shows a dashed "?" pill on each candidate date. One card (`ProposalCard`) serves Home, the agenda and the event page: open with the answer buttons until every date has an answer, then folded to one line with Change (the Home replies' slide, instant with reduced motion). The form keeps one new control (Confirmed | Not confirmed yet) and one defaults line with Change for the rest.

**Time TBD** (games and events, never practices or weekly series): one "Time TBD" checkbox under the kickoff/start time. On, it takes the time's place in the grid and the time, meet and finish fields go (and are cleared); off, they come back with what was there, or the team's usual start for that kind of event, else empty and required. The checkbox stays the same element either way, so focus stays on it. Each date row of a proposal has the same checkbox. Wherever a time shows, a TBD event says "Time TBD" ("TBD" in month-view pills; ", time TBD" in labels and copied nudges), with no timezone; the event page offers "Set time" to staff. Helpers: `eventTimeLabel`/`isTimeTbd` (packages/shared `event-time.ts`), `relWhen` (web `format.ts`).

## Interaction details

- **Optimistic writes** come with an undo toast. Sync status is a small dot (synced, pending or offline) with an `aria-live` announcement on change.
- **Haptics:** `navigator.vibrate` where supported (Android) on RSVP, sub and sin-bin end. iOS just gets the visual.
- **Transitions:** View Transitions API for route changes where supported, falling back to crossfades. Reduced motion switches to instant swaps. A transition that hasn't started after 300 ms is skipped: the page changes anyway.
- **Sync, not refresh:** data syncs on focus, so there's no pull-to-refresh.
- **Empty states** have one clear action, e.g. "Add your first training".
- **Copy** is friendly and rugby-literate, but short. Use "Who's in for Saturday?", never "Availability management".
- **Forms:** inline validation, a sensible default for every field, and the timezone always shown for events.

## Looks

Phaseplay has two looks. **Current** is the default for everyone. **Programme** ("New look", in preview) is a match-day-programme style: ink on paper, ruled rather than boxed, square corners, no shadows, narrow caps for titles and numbers and wide caps for section labels. The team colour fills a band at the top of Home and the event page, with hoops in the team's second colour under it.

- **A per-device switch.** More → New look (Current | New). It shows for owners and admins, on `/more?preview=look`, and for anyone who already has it on. `#lib/stores/look.svelte` stores `pp:look` and sets `<html data-look="programme">`; `app.html` applies it before first paint, like the theme. No data or API change.
- **Off means unchanged.** Everything for the look is written under `:root[data-look='programme']`: tokens at the end of `tokens.css` (light and dark), app-wide type in `programme.css` (inside `.pp-app` only, so landing and sign-in keep their design), and per-component overrides under `:global(:root[data-look='programme'])`. New components (`#lib/features/look/`) render only when the look is on.
- **Fonts.** `PP Condensed` (Archivo width 62, weight 900) and `PP Expanded` (width 125, weight 800), Latin-1 subsets built by `scripts/brand/display-fonts.py`. Browsers fetch them only when the look uses them.
- **Team colour.** The band is `--accent` with `--on-accent` text (already AA for any team colour). `--hoop` is the second colour when it reaches 1.5:1 against the band, else `--on-accent` (decorative). Replies on the band (`RsvpButtons tone="band"`) are outlined in `--on-accent`; the chosen one is a solid `--on-accent` fill with its icon, since status colours could vanish on a team colour. `--accent-text` is nudged to 4.5:1 against all three programme paper surfaces and the 12% accent tint behind accent chips (`accessibleAccentOn`), not just plain white or black.
- **Home's top spot.** Anything on today, else a game in the next 7 days (tournaments count), else the soonest event (`#lib/features/look/home.ts`). Under it, a strip with the next game (under a practice or social) or the next practice (under a game), unless that event is waiting for your reply.
- **Done so far:** tokens, app shell, Home, the event page header and the Who's in board, and Schedule (event rows with a date column, the category and view bars, the month grid), and Squad and profiles (a ruled team list, ruled profile sections, square tags; avatars everywhere become ink-ruled square tiles with the shirt number or initials), and the team sheet and match mode (square number boards on the pitch, a ruled line-up with condensed numbers for the list and bench, the scoreboard and final score on the team-colour band with hoops, a condensed clock, ruled summary sections), and Practice, Kit and Stats (an ink-framed today panel and ruled practice rows with condensed dates, ruled kit lists, big condensed season figures and ruled stats sections). Playbook keeps its diagram cards and picks up the tokens; practice templates stay as cards. More and the settings pages (ruled menu, lists and sections; callouts and the calendar panel stay framed). Every signed-in screen has had its pass. Pills and round buttons are square in this look (`--r-full: 4px`); dots and avatars use 50%. Next: decide when the look becomes the default.

## Performance budgets (enforced in CI)

| Metric | Budget |
| --- | --- |
| Initial route JS | ≤ 90 KB gzip |
| CSS | ≤ 20 KB gzip |
| Fonts | ≤ 60 KB total woff2 (all faces, including the programme look's) |
| Play editor chunk (lazy) | ≤ 120 KB gzip; video/GIF encoders load only when exporting |
| Lighthouse mobile (landing, and Home with fixtures) | perf ≥ 95, a11y 100, best practices ≥ 95 |
| LCP / INP / CLS | < 1.8 s (landing, simulated slow 4G; < 2.0 s measured against production) / < 200 ms / < 0.05 |
| Diagram playback | 60 fps on a mid-range Android; no long tasks > 50 ms |

## Accessibility

- WCAG 2.2 AA throughout.
- Touch targets are at least 44×44 px, and focus is always visible.
- Live regions announce timers, sync status and toasts.
- Every flow is keyboard operable, including the team-sheet builder (assign with Enter and arrow keys) and the play editor (see `docs/diagrams.md`).
- Each play, drill and frame has a text description and captions, so they are readable without the animation.
- Timers (practice runner, sin bin) announce milestones politely through `aria-live`, and never rely on sound alone.
- Every key screen gets an axe check in e2e, with zero violations allowed.
