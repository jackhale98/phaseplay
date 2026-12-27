/**
 * A minimal PDF writer: one JPEG per page. Pages are drawn on a canvas, so they use the app's own
 * font (any accents and scripts included) and no PDF library is needed.
 */
export type PdfPage = { jpeg: Uint8Array; width: number; height: number };

const utf16 = (s: string) => {
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++)
    hex += s.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  return `<${hex}>`;
};

/** `size` is the page in points (1/72 inch). */
export function imagesToPdf(
  pages: PdfPage[],
  opts: { title: string; size: { w: number; h: number } },
): Blob {
  const enc = new TextEncoder();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const offsets: number[] = [];
  let length = 0;
  const put = (x: string | Uint8Array) => {
    const bytes = typeof x === 'string' ? enc.encode(x) : new Uint8Array(x);
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (n: number, dict: string, stream?: string | Uint8Array) => {
    offsets[n] = length;
    put(`${n} 0 obj\n${dict}\n`);
    if (stream !== undefined) {
      put('stream\n');
      put(stream);
      put('\nendstream\n');
    }
    put('endobj\n');
  };
  const { w, h } = opts.size;
  const pageId = (i: number) => 4 + i * 3;
  put('%PDF-1.4\n');
  put(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // marks the file as binary
  object(1, '<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /DisplayDocTitle true >> >>');
  object(
    2,
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>`,
  );
  object(3, `<< /Title ${utf16(opts.title)} /Producer ${utf16('phaseplay.app')} >>`);
  pages.forEach((p, i) => {
    const id = pageId(i);
    const draw = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    object(
      id,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents ${id + 1} 0 R /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> >>`,
    );
    object(id + 1, `<< /Length ${draw.length} >>`, draw);
    object(
      id + 2,
      `<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>`,
      p.jpeg,
    );
  });
  const xref = length;
  const count = 4 + pages.length * 3;
  put(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) put(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  put(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}
