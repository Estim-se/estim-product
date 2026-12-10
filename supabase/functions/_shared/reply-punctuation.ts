// Punctuation in AI-written customer replies: en dashes and em dashes become a normal hyphen, on every channel.
// Pure and shared so write-reply applies it once, before the guard rails, the reply-safety check and the save.
// Only the dash character changes: digits, spacing and wording stay, so amounts and ranges read the same
// ("5 000–6 000 kr" -> "5 000-6 000 kr"). Links and the given exact strings (the company signature, the customer's
// own product reference) are left as written.

const LINK = /(?:https?:\/\/|www\.)[^\s<>"']+/giu;
const DASH = /[\u2013\u2014]/u;

/** One stretch of ordinary text. An em dash squeezed between two words gets spaces, so it stays a pause. */
function plain(part: string): string {
  return part.replace(/(\p{L})\u2014(?=\p{L})/gu, '$1 - ').replace(/[\u2013\u2014]/gu, '-');
}

/**
 * The reply with en and em dashes written as "-". `keep` lists strings that must stay exactly as they are wherever
 * they occur in the text; links are always kept.
 */
export function normaliseReplyDashes(text: string, keep: readonly (string | null | undefined)[] = []): string {
  if (typeof text !== 'string' || !DASH.test(text)) return text;
  const kept: [number, number][] = [];
  for (const m of text.matchAll(LINK)) kept.push([m.index, m.index + m[0].length]);
  for (const raw of keep) {
    const k = typeof raw === 'string' ? raw.trim() : '';
    if (!k || !DASH.test(k)) continue;
    for (let at = text.indexOf(k); at >= 0; at = text.indexOf(k, at + k.length)) kept.push([at, at + k.length]);
  }
  kept.sort((a, b) => a[0] - b[0]);
  let out = '', pos = 0;
  for (const [from, to] of kept) {
    if (to <= pos) continue;
    const start = Math.max(from, pos);
    out += plain(text.slice(pos, start)) + text.slice(start, to);
    pos = to;
  }
  return out + plain(text.slice(pos));
}
