// estim's card mail layout (left-aligned logo, status pill, heading, quote, info rows, price lines, check note, dark
// button), used by the inbox notices, invitations, quote notices, reconnect alerts and information mails. Pure: every dynamic value is
// escaped here, so callers pass plain text. Tables and inline styles only, so it renders in Gmail, Outlook and Apple Mail.
import { escapeHtml } from './mail-format.ts';

export type CardSection =
  /** links: http(s) and www addresses in the text become links that show their full address. */
  | { kind: 'quote'; label?: string; text: string; meta?: string; links?: boolean }
  | { kind: 'warning'; text: string }
  | { kind: 'rows'; label?: string; rows: [string, string][] }
  /** pay: a second total row under total (what the customer pays), in the same style. */
  | { kind: 'lines'; label?: string; lines: [string, string][]; total?: [string, string]; pay?: [string, string] }
  | { kind: 'button'; label: string; url: string; note?: string }
  | { kind: 'note'; title: string; text: string };

export interface CardMail {
  /** Hidden inbox preview line. */
  preheader: string;
  pill?: { text: string; tone: 'green' | 'amber' | 'red' };
  heading: string;
  /** Plain-text paragraphs; **double asterisks** mark bold parts. */
  intro: string[];
  sections: CardSection[];
  /** Left out for a mail that only informs: then the mail carries no button and no link. */
  button?: { label: string; url: string };
  /** Small line under the button, e.g. "Inget skickas till kunden utan ditt godkännande.". */
  buttonNote?: string;
  /** Show the "copy the link" fallback under a divider. */
  fallbackLink?: boolean;
  footer: string[];
  /** App origin for the logo image. */
  appUrl: string;
}

const FONT = 'font-family:Arial,Helvetica,sans-serif;';
const INK = '#2B2539', TEXT = '#4A4458', MUTED = '#7B7486', LINE = '#EBE9E4', PANEL = '#F3F2EF', PAGE = '#F5F4EF';
const PILL = {
  green: { bg: '#E8F1EA', fg: '#3C6E4A', dot: '#5A8F68' },
  amber: { bg: '#F7EEDC', fg: '#7A5A1E', dot: '#C08A2B' },
  red: { bg: '#F8ECE8', fg: '#8A3A2E', dot: '#C0594A' },
} as const;

/** Red circle with a white exclamation mark before a note's title: inline styles only, no image; the title stays text. */
export const NOTE_ICON = `<span aria-hidden="true" style="display:inline-block;width:18px;height:18px;margin-right:8px;border-radius:50%;background-color:${PILL.red.dot};${FONT}font-size:12px;line-height:18px;font-weight:700;color:#FFFFFF;text-align:center;vertical-align:middle;">!</span>`;

const bold = (text: string) => escapeHtml(text).replace(/\*\*(.+?)\*\*/g, `<b style="color:${INK};">$1</b>`);
const label = (text: string) =>
  `<p style="margin:28px 0 10px 0;${FONT}font-size:12px;font-weight:700;letter-spacing:0.6px;text-transform:uppercase;color:${MUTED};">${escapeHtml(text)}</p>`;

function rowsTable(rows: [string, string][], bg: string, border: boolean): string {
  return rows.map(([k, v], i) => `
                <tr>
                  <td style="padding:14px 20px;${i ? `border-top:1px solid ${LINE};` : ''}${FONT}font-size:14px;color:${MUTED};">${escapeHtml(k)}</td>
                  <td align="right" style="padding:14px 20px;${i ? `border-top:1px solid ${LINE};` : ''}${FONT}font-size:14px;font-weight:700;color:${INK};">${escapeHtml(v)}</td>
                </tr>`).join('').replace(/^/, `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${bg};border-radius:12px;${border ? `border:1px solid ${LINE};` : ''}">`) + '</table>';
}

/**
 * Escaped text where http(s) and www addresses become links whose visible text is the full address, so the reader
 * always sees where a link goes. Trailing punctuation stays outside the link.
 */
export function linkedHtml(text: string): string {
  let html = '', last = 0;
  for (const m of text.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"]+/gi)) {
    const url = m[0].replace(/[.,;:!?)\]]+$/, '');
    const start = m.index!;
    const href = /^www\./i.test(url) ? `https://${url}` : url;
    html += `${escapeHtml(text.slice(last, start))}<a href="${escapeHtml(href)}" style="color:${INK};text-decoration:underline;word-break:break-all;">${escapeHtml(url)}</a>`;
    last = start + url.length;
  }
  return html + escapeHtml(text.slice(last));
}

function buttonHtml(button: { label: string; url: string }, note?: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 0 0;">
                <tr>
                  <td align="center" bgcolor="${INK}" style="border-radius:999px;">
                    <a href="${escapeHtml(button.url)}" style="display:block;padding:16px 24px;${FONT}font-size:15px;color:#FFFFFF;text-decoration:none;border-radius:999px;">${escapeHtml(button.label)}&nbsp;&nbsp;&rsaquo;</a>
                  </td>
                </tr>
              </table>
              ${note ? `<p style="margin:12px 0 0 0;${FONT}font-size:13px;color:${MUTED};text-align:center;">${escapeHtml(note)}</p>` : ''}`;
}

function section(s: CardSection): string {
  if (s.kind === 'button') return buttonHtml(s, s.note);
  if (s.kind === 'warning') {
    return `
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;background-color:${PILL.amber.bg};border-radius:12px;">
                <tr><td style="padding:14px 20px;${FONT}font-size:14px;line-height:1.6;color:${PILL.amber.fg};">&#9888;&#65039;&nbsp; ${escapeHtml(s.text)}</td></tr>
              </table>`;
  }
  if (s.kind === 'quote') {
    return `${s.label ? label(s.label) : ''}
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINE};border-radius:12px;">
                <tr><td style="padding:18px 20px;">
                  <p style="margin:0;${FONT}font-size:15px;line-height:1.6;color:${INK};">&rdquo;${s.links ? linkedHtml(s.text) : escapeHtml(s.text)}&rdquo;</p>
                  ${s.meta ? `<p style="margin:10px 0 0 0;${FONT}font-size:12px;color:${MUTED};">${escapeHtml(s.meta)}</p>` : ''}
                </td></tr>
              </table>`;
  }
  if (s.kind === 'rows') return `${s.label ? label(s.label) : '<div style="height:12px;line-height:12px;">&nbsp;</div>'}${rowsTable(s.rows, PANEL, false)}`;
  if (s.kind === 'lines') {
    const totalRow = (row: [string, string]) => `
                <tr>
                  <td style="padding:14px 20px;border-top:1px solid ${LINE};background-color:${PANEL};${FONT}font-size:14px;font-weight:700;color:${INK};">${escapeHtml(row[0])}</td>
                  <td align="right" style="padding:14px 20px;white-space:nowrap;border-top:1px solid ${LINE};background-color:${PANEL};${FONT}font-size:14px;font-weight:700;color:${INK};">${escapeHtml(row[1])}</td>
                </tr>`;
    const total = `${s.total ? totalRow(s.total) : ''}${s.pay ? totalRow(s.pay) : ''}`;
    const lines = s.lines.map(([k, v], i) => `
                <tr>
                  <td style="padding:14px 20px;${i ? `border-top:1px solid ${LINE};` : ''}${FONT}font-size:14px;color:${INK};">${escapeHtml(k)}</td>
                  <td align="right" style="padding:14px 20px;white-space:nowrap;${i ? `border-top:1px solid ${LINE};` : ''}${FONT}font-size:14px;color:${INK};">${escapeHtml(v)}</td>
                </tr>`).join('');
    return `${s.label ? label(s.label) : ''}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINE};border-radius:12px;border-collapse:separate;overflow:hidden;">${lines}${total}</table>`;
  }
  return `
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:16px;background-color:${PILL.red.bg};border-radius:12px;">
                <tr><td style="padding:16px 20px;${FONT}font-size:14px;line-height:1.6;color:${INK};">${NOTE_ICON}<b>${escapeHtml(s.title)}:</b> ${escapeHtml(s.text)}</td></tr>
              </table>`;
}

export function cardMailHtml(m: CardMail): string {
  const url = m.button ? escapeHtml(m.button.url) : '';
  const origin = m.appUrl.replace(/\/+$/, '');
  const icon = escapeHtml(`${origin}/email/icon.png`), logo = escapeHtml(`${origin}/email/wordmark.png`);
  const pill = m.pill ? (() => {
    const c = PILL[m.pill.tone];
    return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 0 0;"><tr><td style="padding:6px 12px;background-color:${c.bg};border-radius:999px;${FONT}font-size:12px;color:${c.fg};"><span style="color:${c.dot};">&#9679;</span>&nbsp; ${escapeHtml(m.pill.text)}</td></tr></table>`;
  })() : '';
  const intro = m.intro.map(p => `<p style="margin:14px 0 0 0;${FONT}font-size:15px;line-height:1.6;color:${TEXT};">${bold(p)}</p>`).join('');
  const fallback = m.fallbackLink && m.button
    ? `<p style="margin:28px 0 0 0;padding-top:20px;border-top:1px solid ${LINE};${FONT}font-size:12px;line-height:1.6;color:${MUTED};">Fungerar inte knappen? Kopiera länken till webbläsaren:<br><a href="${url}" style="color:${INK};text-decoration:none;word-break:break-all;">${url}</a></p>`
    : '';
  return `<!DOCTYPE html>
<html lang="sv">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>${escapeHtml(m.heading)}</title>
</head>
<body style="margin:0;padding:0;background-color:${PAGE};">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(m.preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${PAGE};">
    <tr>
      <td align="center" style="padding:40px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background-color:#FFFFFF;border:1px solid ${LINE};border-radius:16px;">
          <tr>
            <td style="padding:36px 40px 36px 40px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td valign="middle" style="padding-right:10px;"><img src="${icon}" alt="" width="32" height="32" style="display:block;border:0;outline:none;width:32px;height:32px;border-radius:8px;"></td>
                  <td valign="middle"><img src="${logo}" alt="estim" width="83" height="19" style="display:block;border:0;outline:none;width:83px;height:19px;${FONT}font-size:20px;font-weight:700;color:${INK};"></td>
                </tr>
              </table>
              ${pill}
              <h1 style="margin:${m.pill ? '16px' : '32px'} 0 0 0;${FONT}font-size:30px;line-height:1.2;font-weight:400;color:${INK};">${escapeHtml(m.heading)}</h1>
              ${intro}
              ${m.sections.map(section).join('')}
              ${m.button ? buttonHtml(m.button, m.buttonNote) : ''}
              ${fallback}
            </td>
          </tr>
        </table>
        ${m.footer.map((f, i) => `<p style="margin:${i ? '4px' : '24px'} 0 0 0;${FONT}font-size:12px;line-height:1.6;color:${MUTED};text-align:center;">${escapeHtml(f)}</p>`).join('')}
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/** Plain-text version of the same mail. */
export function cardMailText(m: CardMail): string {
  const parts = [m.heading, ...m.intro.map(p => p.replace(/\*\*/g, ''))];
  for (const s of m.sections) {
    if (s.kind === 'warning') parts.push(`OBS: ${s.text}`);
    else if (s.kind === 'quote') parts.push(`${s.label ? `${s.label}:\n` : ''}"${s.text}"${s.meta ? `\n${s.meta}` : ''}`);
    else if (s.kind === 'rows') parts.push([s.label, ...s.rows.map(([k, v]) => `${k}: ${v}`)].filter(Boolean).join('\n'));
    else if (s.kind === 'lines') parts.push([s.label, ...s.lines.map(([k, v]) => `${k}: ${v}`), s.total ? `${s.total[0]}: ${s.total[1]}` : '', s.pay ? `${s.pay[0]}: ${s.pay[1]}` : ''].filter(Boolean).join('\n'));
    else if (s.kind === 'button') {
      parts.push(`${s.label}: ${s.url}`);
      if (s.note) parts.push(s.note);
    }
    else parts.push(`${s.title}: ${s.text}`);
  }
  if (m.button) parts.push(`${m.button.label}: ${m.button.url}`);
  if (m.button && m.buttonNote) parts.push(m.buttonNote);
  return [...parts, ...m.footer].join('\n\n');
}