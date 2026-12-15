// Server-side A4 PDF generator for customer quotes (M2, flag QUOTE_DELIVERY, off by default).
// Pure Node/Bun using pdf-lib (no browser DOM). Produces an immutable snapshot PDF + SHA-256 hex.
import { createHash } from 'node:crypto';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import type { SentQuoteSnapshot } from './quote-delivery-flag';
import { addOnQuoteLabel } from './thread-cases';

const W = 595.28;
const H = 841.89;
const M = 48;
const CW = W - M * 2;
const BOTTOM = 782;

const INK = rgb(43 / 255, 37 / 255, 57 / 255);
const TEXT = rgb(74 / 255, 68 / 255, 88 / 255);
const MUTED = rgb(123 / 255, 116 / 255, 134 / 255);
const LINE = rgb(235 / 255, 233 / 255, 228 / 255);
const PANEL = rgb(243 / 255, 242 / 255, 239 / 255);
const GREEN_BG = rgb(232 / 255, 241 / 255, 234 / 255);
const GREEN_FG = rgb(60 / 255, 110 / 255, 74 / 255);
const AMBER_BG = rgb(247 / 255, 238 / 255, 220 / 255);
const AMBER_FG = rgb(122 / 255, 90 / 255, 30 / 255);
const WHITE = rgb(1, 1, 1);

function svNum(n: number): string {
  return Math.round(n).toLocaleString('sv-SE').replace(/[\u00a0\u202f]/g, ' ');
}

function svKr(n: number): string {
  return `${svNum(n)} kr`;
}

function svDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('sv-SE', { day: 'numeric', month: 'short', year: 'numeric' });
}

export interface QuotePdfOptions {
  /** Optional raw PNG or JPEG bytes of the company logo from company-logos. */
  logoBytes?: Uint8Array | null;
  logoContentType?: string | null;
  /** Present when rendering the accepted digital receipt PDF after customer approval in M3. */
  approval?: {
    name: string;
    decidedAt: string;
  } | null;
}

export async function generateQuotePdf(
  snapshot: SentQuoteSnapshot,
  options: QuotePdfOptions = {},
): Promise<{ bytes: Uint8Array; sha256: string }> {
  const pdf = await PDFDocument.create();
  const estimate = snapshot.prisform !== 'fast';
  const docTitle = estimate ? `Prisuppskattning #${snapshot.quote_nr}` : `Offert #${snapshot.quote_nr}`;
  pdf.setTitle(docTitle);
  pdf.setAuthor(snapshot.company.name);
  pdf.setCreator('estim');

  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  // Embed company logo if PNG/JPEG bytes are provided; silently fall back to monogram on invalid image.
  let logo: PDFImage | null = null;
  if (options.logoBytes && options.logoBytes.byteLength > 0) {
    const ct = (options.logoContentType ?? '').toLowerCase();
    try {
      if (ct.includes('png') || (options.logoBytes[0] === 0x89 && options.logoBytes[1] === 0x50)) {
        logo = await pdf.embedPng(options.logoBytes);
      } else if (ct.includes('jpeg') || ct.includes('jpg') || (options.logoBytes[0] === 0xff && options.logoBytes[1] === 0xd8)) {
        logo = await pdf.embedJpg(options.logoBytes);
      }
    } catch {
      logo = null;
    }
  }

  const clean = (value: string) =>
    [...value.replace(/\u2212/g, '-').replace(/[\u00a0\u202f]/g, ' ')].map((c) => {
      try {
        font.encodeText(c);
        return c;
      } catch {
        return c === '\n' ? ' ' : '?';
      }
    }).join('');

  const wrap = (value: string, width: number, size: number, f: PDFFont): string[] => {
    const out: string[] = [];
    let cur = '';
    for (const word of clean(value).split(/\s+/).filter(Boolean)) {
      if (f.widthOfTextAtSize(word, size) > width) {
        if (cur) { out.push(cur); cur = ''; }
        for (const ch of word) {
          if (f.widthOfTextAtSize(cur + ch, size) > width) { out.push(cur); cur = ''; }
          cur += ch;
        }
      } else if (f.widthOfTextAtSize(`${cur} ${word}`.trim(), size) > width) {
        out.push(cur);
        cur = word;
      } else {
        cur = `${cur} ${word}`.trim();
      }
    }
    if (cur) out.push(cur);
    return out.length ? out : [''];
  };

  let page!: PDFPage;
  let y = 48;
  const pages: PDFPage[] = [];

  const drawText = (val: string, x: number, topY: number, size: number, heavy = false, color = INK, right = false) => {
    const f = heavy ? bold : font;
    const t = clean(val);
    const dx = right ? x - f.widthOfTextAtSize(t, size) : x;
    page.drawText(t, { x: dx, y: H - topY - size, size, font: f, color });
  };
  const drawRect = (x: number, topY: number, w: number, h: number, color = PANEL, border = false) => {
    page.drawRectangle({ x, y: H - topY - h, width: w, height: h, color, ...(border ? { borderColor: LINE, borderWidth: 0.6 } : {}) });
  };
  const drawRule = (topY: number, x = M, w = CW) => {
    page.drawLine({ start: { x, y: H - topY }, end: { x: x + w, y: H - topY }, color: LINE, thickness: 0.7 });
  };

  const addPage = (continuation = false) => {
    page = pdf.addPage([W, H]);
    pages.push(page);
    y = 44;
    if (continuation) {
      drawText(`${snapshot.company.name} · ${docTitle}`, M, y, 8.5, true, MUTED);
      drawText(`Giltig till ${svDate(snapshot.expires_at)}`, W - M, y, 8.5, false, MUTED, true);
      y += 18;
      drawRule(y);
      y += 16;
    }
  };

  const ensure = (height: number) => {
    if (y + height > BOTTOM) addPage(true);
  };

  addPage(false);

  // Header: logo/monogram + company name + status badge
  if (logo) {
    const scale = Math.min(34 / logo.width, 34 / logo.height);
    page.drawImage(logo, { x: M, y: H - y - logo.height * scale, width: logo.width * scale, height: logo.height * scale });
  } else {
    drawRect(M, y, 30, 30, INK);
    const ini = snapshot.company.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0] ?? '').join('').toUpperCase() || 'E';
    const tw = bold.widthOfTextAtSize(clean(ini), 11);
    drawText(ini, M + (30 - tw) / 2, y + 9, 11, true, WHITE);
  }
  drawText(snapshot.company.name, M + 40, y + 3, 13, true, INK);
  const badgeText = options.approval
    ? 'Godkänd offert · Digitalt kvitto'
    : estimate
      ? 'Prisuppskattning · Ej slutgiltig'
      : 'Slutgiltig offert · Fast pris';
  const badgeW = bold.widthOfTextAtSize(clean(badgeText), 8.5) + 18;
  drawRect(W - M - badgeW, y + 4, badgeW, 19, !options.approval && estimate ? AMBER_BG : GREEN_BG);
  drawText(badgeText, W - M - badgeW + 9, y + 9, 8.5, true, !options.approval && estimate ? AMBER_FG : GREEN_FG);
  y += 42;

  drawText(docTitle, M, y, 22, true, INK);
  const addOnLabel = addOnQuoteLabel(snapshot.parent_quote_nr);
  if (addOnLabel) {
    y += 26;
    drawText(addOnLabel, M, y, 10.5, true, MUTED);
    y += 20;
  } else {
    y += 30;
  }

  // Meta + Parties block
  const colW = (CW - 24) / 2;
  const fromLines = [
    snapshot.company.name,
    snapshot.company.org_nr ? `Org.nr ${snapshot.company.org_nr}` : null,
    snapshot.company.address,
    snapshot.company.phone,
    snapshot.company.email,
  ].filter((v): v is string => Boolean(v && v.trim()));
  const toLines = [
    snapshot.customer.name,
    snapshot.customer.address || snapshot.customer.place,
    snapshot.customer.phone,
    snapshot.customer.email,
  ].filter((v): v is string => Boolean(v && v.trim()));

  const metaStart = y;
  drawText('FRÅN', M, y, 7.5, true, MUTED);
  drawText('TILL', M + colW + 24, y, 7.5, true, MUTED);
  y += 13;
  let yLeft = y;
  for (const line of fromLines) {
    for (const wLine of wrap(line, colW, 9, font)) {
      drawText(wLine, M, yLeft, 9, yLeft === y, TEXT);
      yLeft += 12.5;
    }
  }
  let yRight = y;
  for (const line of toLines) {
    for (const wLine of wrap(line, colW, 9, font)) {
      drawText(wLine, M + colW + 24, yRight, 9, yRight === y, TEXT);
      yRight += 12.5;
    }
  }
  y = Math.max(yLeft, yRight, metaStart + 40) + 12;

  // Date & validity bar
  drawRect(M, y, CW, 28, PANEL);
  drawText(`Offertdatum: ${svDate(snapshot.issued_at)}`, M + 12, y + 9, 8.5, false, TEXT);
  drawText(`Giltig till: ${svDate(snapshot.expires_at)}`, M + 185, y + 9, 8.5, false, TEXT);
  drawText(`Prisform: ${estimate ? 'Prisuppskattning' : 'Fast pris'}`, W - M - 12, y + 9, 8.5, true, INK, true);
  y += 40;

  // Uppdrag
  drawText('UPPDRAG', M, y, 7.5, true, MUTED);
  y += 13;
  for (const l of wrap(snapshot.job || '—', CW, 10, font)) {
    ensure(14);
    drawText(l, M, y, 10, false, INK);
    y += 14;
  }
  y += 12;

  // Lines table header
  const drawTableHeader = () => {
    drawRect(M, y, CW, 22, PANEL);
    drawText('Arbete & material', M + 10, y + 7, 8.5, true, MUTED);
    drawText('Antal × à-pris', M + 310, y + 7, 8.5, true, MUTED);
    drawText('Belopp exkl. moms', W - M - 10, y + 7, 8.5, true, MUTED, true);
    y += 26;
  };
  ensure(48);
  drawTableHeader();

  const typLabel = (typ: string) => (typ === 'arbete' ? 'Arbete' : typ === 'material' ? 'Material' : 'Övrigt');
  for (const line of snapshot.lines) {
    const titleLines = wrap(line.t, 290, 9.5, bold);
    const rowH = titleLines.length * 12 + 16;
    if (y + rowH > BOTTOM) {
      addPage(true);
      drawTableHeader();
    }
    const rowStart = y;
    for (const tl of titleLines) {
      drawText(tl, M + 10, y, 9.5, true, INK);
      y += 12;
    }
    const sub = `${typLabel(line.typ)}${line.opt ? ' · Tillval' : ''}${line.rot && line.typ === 'arbete' ? ' · ROT' : ''}`;
    drawText(sub, M + 10, y, 8, false, MUTED);
    drawText(`${svNum(line.q)} ${line.u} × ${svNum(line.p)} kr`, M + 310, rowStart, 9, false, TEXT);
    drawText(svKr(line.q * line.p), W - M - 10, rowStart, 9.5, true, INK, true);
    y += 14;
    drawRule(y);
    y += 6;
  }

  // Totals block
  const summaryRows: [string, string, boolean][] = [
    ['Arbete (exkl. moms)', svKr(snapshot.totals.arb), false],
    ['Material & övrigt (exkl. moms)', svKr(snapshot.totals.mat), false],
    ['Summa exkl. moms', svKr(snapshot.totals.exkl), false],
    ['Moms 25 %', svKr(snapshot.totals.moms), false],
    ['Totalt inkl. moms', svKr(snapshot.totals.inkl), false],
    ...(snapshot.totals.av > 0
      ? [[`ROT-avdrag 30 % (${snapshot.owners === 2 ? '2 ägare' : '1 ägare'})`, `-${svKr(snapshot.totals.av)}`, true] as [string, string, boolean]]
      : []),
  ];
  ensure(summaryRows.length * 16 + 44);
  y += 6;
  const sumX = M + 250;
  for (const [k, v, rot] of summaryRows) {
    drawText(k, sumX, y, 9, rot, rot ? GREEN_FG : MUTED);
    drawText(v, W - M - 10, y, 9, rot, rot ? GREEN_FG : TEXT, true);
    y += 15;
  }
  y += 4;
  drawRect(sumX - 10, y, W - M - (sumX - 10), 28, PANEL);
  const totalLabel = `${snapshot.totals.av > 0 ? 'Att betala efter ROT' : 'Totalt inkl. moms'}${estimate ? ' (ca)' : ''}`;
  drawText(totalLabel, sumX, y + 9, 10, true, INK);
  drawText(svKr(snapshot.totals.betala), W - M - 10, y + 8, 12, true, INK, true);
  y += 42;

  // Terms
  const terms: string[] = [];
  if (estimate) {
    terms.push('Detta är en prisuppskattning och inte en slutgiltig offert. Slutligt pris bekräftas efter genomgång eller platsbesök.');
  }
  if (snapshot.totals.av > 0) {
    terms.push('ROT-avdrag förutsätter att du har rätt till avdraget enligt Skatteverkets regler.');
  }
  if (snapshot.company.terms_text?.trim()) {
    terms.push(snapshot.company.terms_text.trim());
  }
  if (terms.length > 0) {
    const wrappedTerms = terms.flatMap((t) => wrap(t, CW, 8.5, font));
    ensure(wrappedTerms.length * 12 + 24);
    drawText('VILLKOR', M, y, 7.5, true, MUTED);
    y += 13;
    for (const tl of wrappedTerms) {
      ensure(12);
      drawText(tl, M, y, 8.5, false, TEXT);
      y += 12;
    }
    y += 14;
  }

  // Digital approval stamp (accepted receipt) or paper signature block for pending fast quotes
  if (options.approval) {
    ensure(66);
    drawRect(M, y, CW, 54, GREEN_BG);
    drawText('GODKÄND DIGITALT', M + 14, y + 11, 8, true, GREEN_FG);
    drawText(`Godkänd av: ${options.approval.name}`, M + 14, y + 25, 9.5, true, INK);
    const when = new Date(options.approval.decidedAt);
    const stamped = Number.isNaN(when.getTime())
      ? options.approval.decidedAt
      : when.toLocaleString('sv-SE', { dateStyle: 'medium', timeStyle: 'short' });
    drawText(`Tidpunkt: ${stamped}`, M + 14, y + 39, 8.5, false, TEXT);
    y += 66;
  } else if (!estimate) {
    ensure(54);
    drawRule(y);
    y += 12;
    drawText('GODKÄNNANDE', M, y, 7.5, true, MUTED);
    y += 28;
    drawRule(y, M, 210);
    drawRule(y, M + 250, CW - 250);
    y += 5;
    drawText('Ort och datum', M, y, 8, false, MUTED);
    drawText('Underskrift och namnförtydligande', M + 250, y, 8, false, MUTED);
  }

  // Footer on every page
  const foot = [snapshot.company.name, snapshot.company.org_nr ? `Org.nr ${snapshot.company.org_nr}` : null, snapshot.company.email]
    .filter((v): v is string => Boolean(v && v.trim()))
    .join(' · ');
  pages.forEach((p, idx) => {
    page = p;
    drawRule(H - 38);
    drawText(foot, M, H - 30, 8, false, MUTED);
    drawText(`Sida ${idx + 1} av ${pages.length}`, W - M, H - 30, 8, false, MUTED, true);
  });

  const bytes = await pdf.save();
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return { bytes, sha256 };
}
