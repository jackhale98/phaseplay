/**
 * The full match report as an A4 PDF: a team-coloured header with the score and score progression,
 * then tables and the penalty pitch, flowing over as many pages as they need.
 */
import { initials } from '@phaseplay/shared';
import {
  type Ctx2D,
  canvasToBlob,
  context2d,
  defaultCanvasFactory,
  ellipsise,
  wrapText,
} from '../canvas';
import { drawBrandMark, drawCrest, fillRound, font } from './common';
import { type MatchReportInput, drawProgression } from './match-report';
import { imagesToPdf, type PdfPage } from './pdf';
import { type ImageRenderOptions, paintTeamBackground, teamColours } from './sheet';

export type DocTable = {
  kind: 'table';
  title: string;
  note?: string;
  head: string[];
  /** Relative widths. */
  cols: { w: number; align?: 'left' | 'right' }[];
  rows: string[][];
  /** Said instead of an empty table. */
  empty?: string;
};
export type DocPitch = {
  kind: 'pitch';
  title: string;
  note?: string;
  forLabel: string;
  againstLabel: string;
  /** x from our try line (0) to theirs (1), y from left touch (0) to right (1). */
  marks: { x: number; y: number; n: number; kind: 'for' | 'against' }[];
};
export type DocSection = DocTable | DocPitch;

export type MatchDocumentInput = Pick<
  MatchReportInput,
  'team' | 'opponent' | 'score' | 'result' | 'progression' | 'scorers' | 'date'
> & {
  /** e.g. "League · Riverside Park". */
  subtitle: string;
  /** e.g. "Full time". */
  status: string;
  /** A warning about the whole report, boxed above everything else. */
  notice?: string;
  sections: DocSection[];
};

/** A4 in points; pages are drawn at `SCALE` pixels per point (about 180 dpi). */
const W = 595;
const H = 842;
const SCALE = 2.5;
const M = 36;
const BOTTOM = H - 40;
const INNER = W - 2 * M;
const HEADER_H = 300;

const INK = '#111827';
const MUTED = '#4b5563';
const RULE = '#d1d5db';
const US = '#1d4ed8';
const THEM = '#c2410c';

type Op = (ctx: Ctx2D) => void;

/** Lay the sections out: one list of drawing steps per page. `ctx` is only used to measure. */
export function layoutMatchDocument(ctx: Ctx2D, input: MatchDocumentInput): Op[][] {
  const pages: Op[][] = [[(c) => paintHeader(c, input)]];
  let y = HEADER_H + 24;
  const draw = (op: Op) => pages[pages.length - 1]!.push(op);
  const newPage = () => {
    pages.push([]);
    y = M;
  };
  const text = (
    s: string,
    x: number,
    at: number,
    f: string,
    colour: string,
    align: 'left' | 'right' = 'left',
  ) =>
    draw((c) => {
      c.font = f;
      c.fillStyle = colour;
      c.textAlign = align;
      c.textBaseline = 'alphabetic';
      c.fillText(s, x, at);
    });
  const heading = (title: string, note?: string) => {
    text(title, M, y + 13, font(800, 14), INK);
    y += 20;
    if (!note) return;
    ctx.font = font(500, 9);
    for (const line of wrapText(ctx, note, INNER, 3)) {
      text(line, M, y + 9, font(500, 9), MUTED);
      y += 12;
    }
    y += 2;
  };

  if (input.notice) {
    ctx.font = font(650, 10);
    const lines = wrapText(ctx, input.notice, INNER - 24, 4);
    const [top, h] = [y - 8, lines.length * 13 + 14];
    draw((c) => fillRound(c, M, top, INNER, h, 6, '#fef3c7'));
    lines.forEach((l, i) => text(l, M + 12, top + 17 + i * 13, font(650, 10), '#78350f'));
    y = top + h + 18;
  }

  for (const s of input.sections) {
    if (s.kind === 'pitch') {
      const h = 190;
      if (y + h + 56 > BOTTOM) newPage();
      heading(s.title, s.note);
      const top = y;
      draw((c) => paintPitch(c, s, { x: M, y: top, w: (h * 5) / 3, h }));
      y += h + 24;
      continue;
    }

    const total = s.cols.reduce((n, c) => n + c.w, 0);
    let left = M;
    const cols = s.cols.map((c) => {
      const w = (c.w / total) * INNER;
      const box = { x: left, w: w - 8, align: c.align ?? ('left' as const) };
      left += w;
      return box;
    });
    const put = (cells: string[][], at: number, f: string, colour: string) =>
      cells.forEach((lines, i) => {
        const c = cols[i]!;
        lines.forEach((line, j) =>
          text(line, c.align === 'right' ? c.x + c.w : c.x, at + j * 12, f, colour, c.align),
        );
      });
    const rule = (at: number, colour = RULE) =>
      draw((c) => {
        c.fillStyle = colour;
        c.fillRect(M, at, INNER, 0.75);
      });
    const head = () => {
      put(
        s.head.map((t) => [t]),
        y + 10,
        font(700, 9),
        MUTED,
      );
      y += 15;
      rule(y, MUTED);
    };

    // A heading never sits at the foot of a page without at least a few rows under it.
    if (y + 90 > BOTTOM) newPage();
    heading(s.title, s.note);
    if (!s.rows.length) {
      text(s.empty ?? 'Nothing recorded.', M, y + 11, font(500, 10), MUTED);
      y += 34;
      continue;
    }
    head();
    for (const row of s.rows) {
      ctx.font = font(500, 10);
      const cells = row.map((t, i) => wrapText(ctx, t, cols[i]!.w, 3));
      const h = Math.max(1, ...cells.map((c) => c.length)) * 12 + 5;
      if (y + h > BOTTOM) {
        newPage();
        text(`${s.title}, continued`, M, y + 11, font(800, 11), INK);
        y += 18;
        head();
      }
      put(cells, y + 12, font(500, 10), INK);
      y += h;
      rule(y);
    }
    y += 24;
  }

  const name = `${input.team.shortName || input.team.name} v ${input.opponent}, ${input.date}`;
  pages.forEach((ops, i) =>
    ops.push((c) => {
      c.textAlign = 'left';
      c.textBaseline = 'alphabetic';
      c.font = font(500, 8);
      c.fillStyle = MUTED;
      c.fillText(`${name} · Page ${i + 1} of ${pages.length}`, M, H - 18);
      drawBrandMark(c, W - M + 12, H - 8, MUTED, 0.5);
    }),
  );
  return pages;
}

function paintHeader(ctx: Ctx2D, input: MatchDocumentInput): void {
  const c = teamColours(input.team);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, HEADER_H);
  ctx.clip();
  paintTeamBackground(ctx, W, HEADER_H, c);
  ctx.restore();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = c.ink;
  ctx.font = font(800, 18);
  ctx.fillText('Match report', M, 42);
  ctx.fillStyle = c.muted;
  ctx.font = font(500, 10);
  ctx.fillText(ellipsise(ctx, `${input.date} · ${input.subtitle}`, INNER - 90), M, 58);

  const mid = 108;
  drawCrest(ctx, M + 24, mid, 54, {
    ...c.crest,
    text: initials(input.team.shortName || input.team.name, 3),
  });
  drawCrest(
    ctx,
    W - M - 24,
    mid,
    50,
    { text: initials(input.opponent, 3), bg: '#e5e7eb', fg: '#111827' },
    'circle',
  );
  ctx.fillStyle = c.ink;
  ctx.textBaseline = 'middle';
  ctx.font = font(700, 13);
  const nameW = W / 2 - M - 60 - 62;
  ctx.textAlign = 'left';
  ctx.fillText(ellipsise(ctx, input.team.name, nameW), M + 60, mid);
  ctx.textAlign = 'right';
  ctx.fillText(ellipsise(ctx, input.opponent, nameW), W - M - 60, mid);
  ctx.textAlign = 'center';
  ctx.font = font(900, 38);
  ctx.fillText(`${input.score.us}–${input.score.them}`, W / 2, mid - 2);
  ctx.font = font(700, 10);
  ctx.fillStyle = c.muted;
  ctx.fillText([input.status, input.result].filter(Boolean).join(' · '), W / 2, mid + 26);

  drawProgression(
    ctx,
    { x: M, y: 156, w: INNER, h: HEADER_H - 156 - 12 },
    { ...input, template: 'square', cards: [], penalties: { for: 0, against: 0 } },
    c,
    0.48,
  );
}

function paintPitch(ctx: Ctx2D, s: DocPitch, r: { x: number; y: number; w: number; h: number }) {
  fillRound(ctx, r.x, r.y, r.w, r.h, 6, '#dcefe1');
  ctx.strokeStyle = '#6b7280';
  const line = (fx: number, width: number, dashed = false) => {
    ctx.lineWidth = width;
    ctx.setLineDash(dashed ? [4, 4] : []);
    ctx.beginPath();
    ctx.moveTo(r.x + r.w * fx, r.y);
    ctx.lineTo(r.x + r.w * fx, r.y + r.h);
    ctx.stroke();
  };
  line(0.01, 1.5);
  line(0.22, 0.75);
  line(0.4, 0.75, true);
  line(0.5, 1);
  line(0.6, 0.75, true);
  line(0.78, 0.75);
  line(0.99, 1.5);
  ctx.setLineDash([]);
  ctx.font = font(700, 8);
  ctx.fillStyle = INK;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillText('OUR LINE', r.x + 8, r.y + r.h - 6);
  ctx.textAlign = 'right';
  ctx.fillText('THEIR LINE', r.x + r.w - 8, r.y + r.h - 6);

  // Round for us, square for them, so it reads in black and white too.
  const mark = (x: number, y: number, kind: 'for' | 'against', label: string) => {
    if (kind === 'for') {
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fillStyle = US;
      ctx.fill();
    } else fillRound(ctx, x - 6.5, y - 6.5, 13, 13, 2, THEM);
    ctx.fillStyle = '#ffffff';
    ctx.font = font(700, 8);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, y + 0.5);
  };
  for (const m of s.marks) mark(r.x + m.x * r.w, r.y + m.y * r.h, m.kind, String(m.n));
  const kx = r.x + r.w + 24;
  const room = W - M - kx - 16;
  (
    [
      ['for', s.forLabel],
      ['against', s.againstLabel],
    ] as const
  ).forEach(([kind, label], i) => {
    const y = r.y + 12 + i * 22;
    mark(kx, y, kind, '');
    ctx.fillStyle = INK;
    ctx.font = font(600, 10);
    ctx.textAlign = 'left';
    ctx.fillText(ellipsise(ctx, label, room), kx + 14, y);
  });
}

/** Render the report to a PDF. One page is held in memory at a time. */
export async function renderMatchDocument(
  input: MatchDocumentInput,
  opts: ImageRenderOptions = {},
): Promise<Blob> {
  const factory = opts.factory ?? defaultCanvasFactory;
  const scale = opts.scale ?? SCALE;
  const px = { w: Math.round(W * scale), h: Math.round(H * scale) };
  const layout = layoutMatchDocument(context2d(factory(1, 1)), input);
  const pages: PdfPage[] = [];
  for (const ops of layout) {
    const canvas = factory(px.w, px.h);
    const ctx = context2d(canvas);
    ctx.scale(scale, scale);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    for (const op of ops) op(ctx);
    const blob = await canvasToBlob(canvas, 'image/jpeg', 0.9);
    pages.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), width: px.w, height: px.h });
  }
  const title = `${input.team.name} v ${input.opponent}, ${input.date}`;
  return imagesToPdf(pages, { title, size: { w: W, h: H } });
}
