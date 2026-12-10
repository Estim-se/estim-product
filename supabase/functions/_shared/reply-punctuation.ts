// Punctuation in AI-written customer replies, on every channel. Pure and shared so write-reply applies it once,
// before the guard rails, the reply-safety check and the save.
//  1. En and em dashes become a normal hyphen. Digits and spacing stay, so amounts and ranges read the same
//     ("5 000–6 000 kr" -> "5 000-6 000 kr").
//  2. A dash used as a pause between two words in a sentence becomes ordinary punctuation: "!" after a greeting,
//     a full stop before a question, otherwise a comma.
// A hyphen stays where it belongs: ranges and anything next to a digit, compound words ("el-central",
// "inne- och utebelysning"), list lines, links, and the given exact strings (the company signature and name, the
// customer's own product reference).

const LINK = /(?:https?:\/\/|www\.)[^\s<>"']+/giu;
// A dash with a letter and spaces on both sides, on one line.
const PAUSE = /(\p{L})[ \t]+-[ \t]+(\p{L})/gu;
const GREETING = /^[ \t]*(?:hej|hejsan|hallå|tjena|god morgon|god kväll)(?:[ \t]+\p{L}+(?:-\p{L}+)?)?$/iu;
// Where the sentence after the pause ends.
const END = /[.!?](?=\s|$)|\n|$/u;
// Private-use marks that stand in for kept strings while the rest is rewritten.
const OPEN = '\uE000', CLOSE = '\uE001';

function pauses(text: string): string {
  const edits: [number, number, string][] = [];
  for (const m of text.matchAll(PAUSE)) {
    const first = m[1] ?? '', next = m[2] ?? '';
    const from = m.index + first.length, to = m.index + m[0].length;
    const lineStart = text.lastIndexOf('\n', m.index) + 1;
    const end = to + text.slice(to).search(END);
    if (GREETING.test(text.slice(lineStart, from))) {
      edits.push([from, to, `! ${next.toLocaleUpperCase('sv')}`]);
      // "Hej! Tack för din förfrågan." rather than two exclamations in a row.
      if (text[end] === '!') edits.push([end, end + 1, '.']);
    } else if (text[end] === '?' && !/[ \t]-[ \t]/.test(text.slice(to, end))) {
      edits.push([from, to, `. ${next.toLocaleUpperCase('sv')}`]);
    } else {
      edits.push([from, to, `, ${next}`]);
    }
  }
  edits.sort((a, b) => a[0] - b[0]);
  let out = '', pos = 0;
  for (const [from, to, value] of edits) {
    if (from < pos) continue;
    out += text.slice(pos, from) + value;
    pos = to;
  }
  return out + text.slice(pos);
}

/**
 * The reply with natural punctuation instead of dashes. `keep` lists strings that must stay exactly as they are
 * wherever they occur in the text; links are always kept.
 */
export function normaliseReplyDashes(text: string, keep: readonly (string | null | undefined)[] = []): string {
  if (typeof text !== 'string' || !/[\u2013\u2014-]/u.test(text) || text.includes(OPEN) || text.includes(CLOSE)) return text;
  const ranges: [number, number][] = [];
  for (const m of text.matchAll(LINK)) ranges.push([m.index, m.index + m[0].length]);
  for (const raw of keep) {
    const k = typeof raw === 'string' ? raw.trim() : '';
    if (!k || !/[\u2013\u2014-]/u.test(k)) continue;
    for (let at = text.indexOf(k); at >= 0; at = text.indexOf(k, at + k.length)) ranges.push([at, at + k.length]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const kept: string[] = [];
  let masked = '', pos = 0;
  for (const [from, to] of ranges) {
    if (to <= pos) continue;
    const start = Math.max(from, pos);
    masked += `${text.slice(pos, start)}${OPEN}${kept.length}${CLOSE}`;
    kept.push(text.slice(start, to));
    pos = to;
  }
  masked += text.slice(pos);
  // An em dash squeezed between two words is a pause too.
  const hyphens = masked.replace(/(\p{L})\u2014(?=\p{L})/gu, '$1 - ').replace(/[\u2013\u2014]/gu, '-');
  return pauses(hyphens).replace(/\uE000(\d+)\uE001/gu, (_, i: string) => kept[Number(i)] ?? '');
}
