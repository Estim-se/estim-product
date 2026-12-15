// Customer-facing quote email in estim's card layout (M2, flag QUOTE_DELIVERY, off by default).
// Pure: zero I/O, inline styles + tables only (Gmail, Outlook, Apple Mail). Every dynamic value is HTML-escaped.
// Shared by Deno (email-send) and Node/Vitest.
import { escapeHtml } from "./mail-format.ts";

export interface QuoteCardLine {
  t: string;
  typ: string;
  q: number;
  u: string;
  p: number;
  rot: boolean;
  opt?: boolean;
}

export interface QuoteEmailCardSnapshot {
  quote_nr: string;
  quote_version: number;
  /** CASES: parent quote number for an add-on quote ("Tillägg till offert #1002"); omitted when not an add-on. */
  parent_quote_nr?: string | null;
  prisform: "fast" | "ungefar";
  owners: number;
  add_on: boolean;
  issued_at: string;
  expires_at: string;
  job: string;
  company: {
    name: string;
    email?: string | null;
    org_nr?: string | null;
    phone?: string | null;
    address?: string | null;
    terms_text?: string | null;
  };
  customer: {
    name: string;
    address?: string | null;
    place?: string | null;
  };
  lines: QuoteCardLine[];
  totals: {
    exkl: number;
    moms: number;
    inkl: number;
    arb: number;
    mat: number;
    av: number;
    betala: number;
  };
}

export interface QuoteCardEmailInput {
  replyText: string;
  snapshot: QuoteEmailCardSnapshot;
  /** Optional portal CTA URL (used in M3 when QUOTE_PORTAL is enabled). */
  portalUrl?: string | null;
  /** Optional customer parent message quoted at the bottom when threading fallback is used. */
  quotedParentText?: string | null;
}

const FONT = "font-family:Arial,Helvetica,sans-serif;";
const INK = "#2B2539";
const TEXT = "#4A4458";
const MUTED = "#7B7486";
const LINE = "#EBE9E4";
const PANEL = "#F3F2EF";
const PAGE = "#F5F4EF";
const PILL = {
  green: { bg: "#E8F1EA", fg: "#3C6E4A", dot: "#5A8F68" },
  amber: { bg: "#F7EEDC", fg: "#7A5A1E", dot: "#C08A2B" },
} as const;

function svNum(n: number): string {
  return Math.round(n).toLocaleString("sv-SE").replace(/\u202F/g, "\u00a0");
}

function svKr(n: number): string {
  return `${svNum(n)}\u00a0kr`;
}

function svDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("sv-SE", { day: "numeric", month: "short", year: "numeric" });
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts.slice(0, 2).map((w) => w[0] ?? "").join("") || "E").toUpperCase();
}

function sectionLabel(text: string): string {
  return `<p style="margin:24px 0 10px 0;${FONT}font-size:12px;font-weight:700;letter-spacing:0.6px;text-transform:uppercase;color:${MUTED};">${escapeHtml(text)}</p>`;
}

function renderReplyParagraphs(text: string): string {
  const blocks = text.replace(/\r\n/g, "\n").trim().split(/\n{2,}/).filter((b) => b.trim());
  return blocks
    .map(
      (b) =>
        `<p style="margin:14px 0 0 0;${FONT}font-size:15px;line-height:1.6;color:${TEXT};">${escapeHtml(b).replace(/\n/g, "<br>")}</p>`,
    )
    .join("");
}

function renderQuotedParent(quotedText: string | null | undefined): string {
  const cleaned = typeof quotedText === "string" ? quotedText.replace(/\r\n/g, "\n").trim() : "";
  if (!cleaned) return "";
  const truncated = cleaned.length > 1500 ? `${cleaned.slice(0, 1500).trimEnd()}…` : cleaned;
  const body = truncated
    .split(/\n{2,}/)
    .filter((b) => b.trim())
    .map((b) => `<p style="margin:0 0 8px">${escapeHtml(b).replace(/\n/g, "<br>")}</p>`)
    .join("");
  if (!body) return "";
  return (
    `<div style="margin-top:24px;padding-top:16px;border-top:1px solid ${LINE};${FONT}color:${MUTED};font-size:13px">` +
    `<p style="margin:0 0 8px">--- Ursprungligt meddelande ---</p>` +
    `<blockquote style="margin:0;padding:0 0 0 12px;border-left:3px solid #d4d4d4;color:#555">${body}</blockquote>` +
    `</div>`
  );
}

function addOnLabelFor(parentQuoteNr: string | null | undefined): string | null {
  const nr = typeof parentQuoteNr === "string" ? parentQuoteNr.trim() : "";
  return nr ? `Tillägg till offert #${nr}` : null;
}

/** Renders the full card-layout quote email (artisan branding, reply text, all quote lines, totals, terms). */
export function renderQuoteCardEmailHtml(input: QuoteCardEmailInput): string {
  const s = input.snapshot;
  const estimate = s.prisform !== "fast";
  const pillColor = estimate ? PILL.amber : PILL.green;
  const pillText = estimate ? "Prisuppskattning · Ej slutgiltig" : "Slutgiltig offert · Fast pris";
  const heading = estimate ? `Prisuppskattning #${s.quote_nr}` : `Offert #${s.quote_nr}`;
  const addOnLabel = addOnLabelFor(s.parent_quote_nr);
  const preheader = `${heading}${addOnLabel ? ` (${addOnLabel})` : ""} från ${s.company.name} — ${svKr(s.totals.betala)} ${s.totals.av > 0 ? "efter ROT" : "inkl. moms"}`;
  const addOnHtml = addOnLabel
    ? `\n              <p style="margin:6px 0 0 0;${FONT}font-size:14px;font-weight:600;color:${MUTED};">${escapeHtml(addOnLabel)}</p>`
    : "";

  const infoRows: [string, string][] = [
    ["Uppdrag", s.job || "—"],
    ["Prisform", estimate ? "Prisuppskattning (ej slutgiltig)" : "Fast pris"],
    ["Giltig till", svDate(s.expires_at)],
  ];
  const infoHtml = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${PANEL};border-radius:12px;">${
    infoRows
      .map(
        ([k, v], i) => `
      <tr>
        <td style="padding:12px 18px;${i ? `border-top:1px solid ${LINE};` : ""}${FONT}font-size:14px;color:${MUTED};">${escapeHtml(k)}</td>
        <td align="right" style="padding:12px 18px;${i ? `border-top:1px solid ${LINE};` : ""}${FONT}font-size:14px;font-weight:700;color:${INK};">${escapeHtml(v)}</td>
      </tr>`,
      )
      .join("")
  }</table>`;

  const typeLabel = (typ: string) => (typ === "arbete" ? "Arbete" : typ === "material" ? "Material" : "Övrigt");
  const linesRowsHtml = s.lines
    .map((l, i) => {
      const sub = `${svNum(l.q)} ${l.u} × ${svNum(l.p)} kr · ${typeLabel(l.typ)}${l.opt ? " · Tillval" : ""}`;
      return `
      <tr>
        <td style="padding:12px 18px;${i ? `border-top:1px solid ${LINE};` : ""}${FONT}font-size:14px;color:${INK};">
          <div style="font-weight:600;">${escapeHtml(l.t)}</div>
          <div style="margin-top:2px;font-size:12px;color:${MUTED};">${escapeHtml(sub)}</div>
        </td>
        <td align="right" valign="top" style="padding:12px 18px;${i ? `border-top:1px solid ${LINE};` : ""}${FONT}font-size:14px;font-weight:600;color:${INK};white-space:nowrap;">${escapeHtml(svKr(l.q * l.p))}</td>
      </tr>`;
    })
    .join("");

  const summaryRows: [string, string, boolean][] = [
    ["Arbete (exkl. moms)", svKr(s.totals.arb), false],
    ["Material & övrigt (exkl. moms)", svKr(s.totals.mat), false],
    ["Summa exkl. moms", svKr(s.totals.exkl), false],
    ["Moms 25 %", svKr(s.totals.moms), false],
    ...(s.totals.av > 0 ? [[`ROT-avdrag 30 % (${s.owners === 2 ? "2 ägare" : "1 ägare"})`, `−${svKr(s.totals.av)}`, true] as [string, string, boolean]] : []),
  ];
  const summaryHtml = summaryRows
    .map(
      ([k, v, rot]) => `
      <tr>
        <td style="padding:8px 18px;border-top:1px solid ${LINE};${FONT}font-size:13px;color:${rot ? PILL.green.fg : MUTED};">${escapeHtml(k)}</td>
        <td align="right" style="padding:8px 18px;border-top:1px solid ${LINE};${FONT}font-size:13px;font-weight:${rot ? "700" : "400"};color:${rot ? PILL.green.fg : TEXT};white-space:nowrap;">${escapeHtml(v)}</td>
      </tr>`,
    )
    .join("");

  const totalLabel = `${s.totals.av > 0 ? "Att betala efter ROT" : "Totalt inkl. moms"}${estimate ? " (ca)" : ""}`;
  const linesCardHtml = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINE};border-radius:12px;">
      ${linesRowsHtml}
      ${summaryHtml}
      <tr>
        <td style="padding:14px 18px;border-top:1px solid ${LINE};background-color:${PANEL};border-bottom-left-radius:12px;${FONT}font-size:15px;font-weight:700;color:${INK};">${escapeHtml(totalLabel)}</td>
        <td align="right" style="padding:14px 18px;border-top:1px solid ${LINE};background-color:${PANEL};border-bottom-right-radius:12px;${FONT}font-size:16px;font-weight:700;color:${INK};white-space:nowrap;">${escapeHtml(svKr(s.totals.betala))}</td>
      </tr>
    </table>`;

  const terms: string[] = [];
  if (estimate) {
    terms.push("Detta är en prisuppskattning och inte en slutgiltig offert. Slutligt pris bekräftas efter genomgång.");
  }
  if (s.totals.av > 0) {
    terms.push("ROT-avdrag förutsätter att du har rätt till avdraget enligt Skatteverkets regler.");
  }
  if (s.company.terms_text?.trim()) {
    terms.push(s.company.terms_text.trim());
  }
  const termsHtml = terms.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;background-color:${PANEL};border-radius:12px;">
        <tr><td style="padding:14px 18px;${FONT}font-size:13px;line-height:1.55;color:${TEXT};">
          <b style="color:${INK};">Villkor:</b> ${terms.map((t) => escapeHtml(t)).join(" ")}
        </td></tr>
      </table>`
    : "";

  const portalCtaHtml = input.portalUrl
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0 0;">
        <tr>
          <td align="center" bgcolor="${INK}" style="border-radius:999px;">
            <a href="${escapeHtml(input.portalUrl)}" style="display:block;padding:15px 24px;${FONT}font-size:15px;color:#FFFFFF;text-decoration:none;border-radius:999px;">${estimate ? "Öppna och godkänn prisuppskattning" : "Visa och godkänn offert"}&nbsp;&nbsp;&rsaquo;</a>
          </td>
        </tr>
      </table>
      <p style="margin:8px 0 0 0;${FONT}font-size:12px;line-height:1.5;color:${MUTED};text-align:center;">${estimate ? "Inte bindande. På sidan ser du hela prisuppskattningen och godkänner för nästa steg eller avböjer." : "På sidan ser du hela offerten och godkänner eller avböjer."}</p>`
    : "";

  const footerParts = [
    s.company.name,
    s.company.org_nr ? `Org.nr ${s.company.org_nr}` : null,
    s.company.phone,
    s.company.email,
    s.company.address,
  ].filter((x): x is string => Boolean(x && x.trim()));

  return `<!DOCTYPE html>
<html lang="sv">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>${escapeHtml(heading)}</title>
</head>
<body style="margin:0;padding:0;background-color:${PAGE};">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${PAGE};">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background-color:#FFFFFF;border:1px solid ${LINE};border-radius:16px;">
          <tr>
            <td style="padding:32px 36px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td valign="middle" style="padding-right:10px;">
                    <div style="width:32px;height:32px;line-height:32px;text-align:center;border-radius:8px;background-color:${INK};color:#FFFFFF;${FONT}font-size:13px;font-weight:700;">${escapeHtml(initials(s.company.name))}</div>
                  </td>
                  <td valign="middle" style="${FONT}font-size:17px;font-weight:700;color:${INK};">${escapeHtml(s.company.name)}</td>
                </tr>
              </table>
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 0 0;">
                <tr>
                  <td style="padding:6px 12px;background-color:${pillColor.bg};border-radius:999px;${FONT}font-size:12px;color:${pillColor.fg};"><span style="color:${pillColor.dot};">&#9679;</span>&nbsp; ${escapeHtml(pillText)}</td>
                </tr>
              </table>
              <h1 style="margin:14px 0 0 0;${FONT}font-size:26px;line-height:1.25;font-weight:400;color:${INK};">${escapeHtml(heading)}</h1>${addOnHtml}
              ${renderReplyParagraphs(input.replyText)}
              ${sectionLabel("Översikt")}
              ${infoHtml}
              ${portalCtaHtml}
              ${sectionLabel("Specifikation (exkl. moms per rad)")}
              ${linesCardHtml}
              ${termsHtml}
              ${portalCtaHtml}
              <p style="margin:20px 0 0 0;${FONT}font-size:12px;color:${MUTED};">Fullständig ${estimate ? "prisuppskattning" : "offert"} ligger bifogad som PDF i detta mejl. Svara direkt på mejlet om du har frågor.</p>
              ${renderQuotedParent(input.quotedParentText)}
            </td>
          </tr>
        </table>
        ${footerParts.length ? `<p style="margin:20px 0 0 0;${FONT}font-size:12px;line-height:1.6;color:${MUTED};text-align:center;">${escapeHtml(footerParts.join(" · "))}</p>` : ""}
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/** Plain-text counterpart of the quote email card (heading, optional add-on label, reply, summary and totals). */
export function renderQuoteCardEmailText(input: QuoteCardEmailInput): string {
  const s = input.snapshot;
  const estimate = s.prisform !== "fast";
  const heading = estimate ? `Prisuppskattning #${s.quote_nr}` : `Offert #${s.quote_nr}`;
  const addOnLabel = addOnLabelFor(s.parent_quote_nr);
  const totalLabel = `${s.totals.av > 0 ? "Att betala efter ROT" : "Totalt inkl. moms"}${estimate ? " (ca)" : ""}`;
  const blocks = [
    s.company.name,
    heading,
    ...(addOnLabel ? [addOnLabel] : []),
    "",
    input.replyText.replace(/\r\n/g, "\n").trim(),
    "",
    `Uppdrag: ${s.job || "—"}`,
    `Prisform: ${estimate ? "Prisuppskattning (ej slutgiltig)" : "Fast pris"}`,
    `Giltig till: ${svDate(s.expires_at)}`,
    "",
    ...s.lines.map((l) => `- ${l.t}: ${svNum(l.q)} ${l.u} × ${svNum(l.p)} kr = ${svKr(l.q * l.p)}`),
    "",
    `${totalLabel}: ${svKr(s.totals.betala)}`,
    ...(input.portalUrl ? ["", input.portalUrl] : []),
  ];
  return blocks.join("\n").trim();
}
