/**
 * A small PDF writer for documents such as payslips: A4 pages with text (Helvetica / Helvetica-Bold, the standard PDF
 * fonts every viewer has), filled rectangles and lines. No dependencies. Coordinates are in points from the TOP-left.
 * Text is WinAnsi-encoded; characters outside it (e.g. ₹) are replaced, so write amounts as "Rs." in documents.
 */
const W_REG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const W_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

export type RGB = [number, number, number];
export const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];

const clean = (s: string) => s.replace(/₹/g, 'Rs.').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/·/g, '-').replace(/[^\x20-\x7E]/g, '?');
const esc = (s: string) => clean(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
const f = (n: number) => (Math.round(n * 100) / 100).toString();

export function textWidth(s: string, size: number, bold = false): number {
  const w = bold ? W_BOLD : W_REG;
  let t = 0;
  for (const ch of clean(s)) t += w[ch.charCodeAt(0) - 32] ?? 556;
  return (t * size) / 1000;
}

export interface TextOpts { size?: number; bold?: boolean; color?: RGB; align?: 'left' | 'right' | 'center'; maxWidth?: number }

export class PdfDoc {
  readonly width = 595.28;
  readonly height = 841.89;
  private pages: string[][] = [];
  private ops: string[] = [];
  constructor(private info: { title: string; author?: string }) {
    this.addPage();
  }
  addPage() {
    this.ops = [];
    this.pages.push(this.ops);
  }
  private y(top: number) {
    return this.height - top;
  }
  rect(x: number, top: number, w: number, h: number, fill: RGB, stroke?: RGB) {
    this.ops.push(`${f(fill[0])} ${f(fill[1])} ${f(fill[2])} rg ${stroke ? `${f(stroke[0])} ${f(stroke[1])} ${f(stroke[2])} RG 0.6 w ` : ''}${f(x)} ${f(this.y(top + h))} ${f(w)} ${f(h)} re ${stroke ? 'B' : 'f'}`);
  }
  line(x1: number, top1: number, x2: number, top2: number, color: RGB = [0.8, 0.78, 0.76], width = 0.6) {
    this.ops.push(`${f(color[0])} ${f(color[1])} ${f(color[2])} RG ${f(width)} w ${f(x1)} ${f(this.y(top1))} m ${f(x2)} ${f(this.y(top2))} l S`);
  }
  /** Draws text with its baseline at `top`; returns the width used. Long text is shortened with "..." to fit maxWidth. */
  text(s: string, x: number, top: number, o: TextOpts = {}): number {
    const size = o.size ?? 10;
    let str = clean(String(s ?? ''));
    if (o.maxWidth && textWidth(str, size, o.bold) > o.maxWidth) {
      while (str.length > 1 && textWidth(`${str}...`, size, o.bold) > o.maxWidth) str = str.slice(0, -1);
      str += '...';
    }
    const w = textWidth(str, size, o.bold);
    const left = o.align === 'right' ? x - w : o.align === 'center' ? x - w / 2 : x;
    const c = o.color ?? [0.17, 0.13, 0.11];
    this.ops.push(`BT /${o.bold ? 'F2' : 'F1'} ${f(size)} Tf ${f(c[0])} ${f(c[1])} ${f(c[2])} rg ${f(left)} ${f(this.y(top))} Td (${esc(str)}) Tj ET`);
    return w;
  }
  /** Wraps text into lines within `width`; returns the top of the next line. */
  paragraph(s: string, x: number, top: number, width: number, o: TextOpts & { leading?: number } = {}): number {
    const size = o.size ?? 9;
    const lead = o.leading ?? size * 1.35;
    for (const para of String(s).split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/)) {
        const next = line ? `${line} ${word}` : word;
        if (textWidth(next, size, o.bold) > width && line) {
          this.text(line, x, top, o);
          top += lead;
          line = word;
        } else line = next;
      }
      this.text(line, x, top, o);
      top += lead;
    }
    return top;
  }
  toBuffer(): Buffer {
    const objs: string[] = [];
    const add = (s: string) => objs.push(s) && objs.length;
    const catalog = add('');
    const pagesId = add('');
    const font1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const font2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids: number[] = [];
    for (const p of this.pages) {
      const content = p.join('\n');
      const cid = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
      kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${f(this.width)} ${f(this.height)}] /Resources << /Font << /F1 ${font1} 0 R /F2 ${font2} 0 R >> >> /Contents ${cid} 0 R >>`));
    }
    objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
    const infoId = add(`<< /Title (${esc(this.info.title)}) /Producer (Aarna CRM) ${this.info.author ? `/Author (${esc(this.info.author)}) ` : ''}>>`);
    let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
    const offsets: number[] = [];
    objs.forEach((o, i) => {
      offsets.push(Buffer.byteLength(out, 'latin1'));
      out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}

// ------------------------------------------------------------------ amounts in words (Indian system)
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function twoDigits(n: number) {
  return n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`;
}
function threeDigits(n: number) {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} Hundred` : '', r ? twoDigits(r) : ''].filter(Boolean).join(' ');
}
export function rupeesInWords(amount: number): string {
  const rupees = Math.floor(Math.abs(amount));
  const paise = Math.round((Math.abs(amount) - rupees) * 100);
  const parts: string[] = [];
  let n = rupees;
  const crore = Math.floor(n / 1e7);
  n %= 1e7;
  const lakh = Math.floor(n / 1e5);
  n %= 1e5;
  const thousand = Math.floor(n / 1e3);
  n %= 1e3;
  if (crore) parts.push(`${crore > 99 ? rupeesInWords(crore).replace(/^Rupees | Only$/g, '') : twoDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (n) parts.push(threeDigits(n));
  const words = parts.join(' ') || 'Zero';
  return `Rupees ${words}${paise ? ` and ${twoDigits(paise)} Paise` : ''} Only`;
}
