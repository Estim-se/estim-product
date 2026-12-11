// Turning a received mail into the text that is stored and shown: HTML to plain text, quoted history cut.
// Pure (no imports, no Deno or browser APIs), so the Edge Functions and the app's tests share one implementation
// (src/lib/mail-quote.ts re-exports it). Never log what these functions receive or return: it is customer text.

/** Mail is stored as PLAIN TEXT only. React escapes it; no HTML from a customer is ever rendered. */
export function htmlToText(input: string): string {
  return input
    .replace(/\0/g, "")
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The text stored for a received mail: HTML to text, quoted history cut, at most `max` characters. When cutting leaves
 * nothing (a forwarded mail that starts with "Från:"), the whole text is kept instead of dropping the mail as empty.
 */
export function mailText(raw: string, max: number): string {
  const plain = htmlToText(raw);
  return (stripQuoted(plain) || plain).slice(0, max);
}

/** Markers that are unchanged since before the Swedish attribution fix: the separators and "Från:"/"From:". */
const OLD_MARKER =
  /^\s*(-{2,}\s*(Original Message|Ursprungligt meddelande)|Från:|From:)/i;

/** "On <something> wrote:": an attribution only when <something> carries a date or time, i.e. at least one digit. */
const ON_WROTE = /^\s*On (.{5,120}?) wrote:/i;

/** "På <something> skrev": an attribution only when <something> carries a date or time, i.e. at least one digit. */
const PA_SKREV = /^\s*På (.{5,120}?) skrev/i;

/**
 * Swedish attribution lines written by mail programs, each with a full date AND a clock time before "skrev" and a
 * colon at the end:
 *   Gmail:       "Den tors 10 dec. 2026 kl 13:39 skrev Anna Andersson <anna@example.com>:"
 *   Apple Mail:  "10 dec. 2026 kl. 13:39 skrev Anna <anna@example.com>:"
 *   Thunderbird: "Den 2026-12-10 kl. 13:39, skrev Anna:"
 * Deliberately strict: a sentence a customer writes ("Den 10 dec skrev jag till er …") has no year plus time plus
 * closing colon, and is kept.
 */
const SV_ATTRIBUTION =
  /^\s*(?:Den\s+)?(?:(?:mån|tis|ons|tors?|fre|lör|sön)[a-zåäö]*\.?,?\s+)?(?:\d{1,2}\s+[a-zåäö]{3,9}\.?\s+\d{4}|\d{4}-\d{2}-\d{2}),?\s+(?:kl\.?\s*)?\d{1,2}[:.]\d{2}(?::\d{2})?,?\s+skrev\s+.{1,200}:\s*$/i;

/**
 * What a wrapped attribution continues with on its second line: the sender address ("info@example.com>:",
 * "<info@example.com>:") or, once htmlToText has removed "<address>" as a tag, the colon alone.
 */
const WRAP_TAIL = /^\s*(?:<?[^\s<>@]+@[^\s<>@]+>)?\s*:\s*$/;

function isAttribution(line: string, next: string | undefined): boolean {
  if (OLD_MARKER.test(line)) return true;
  const pa = PA_SKREV.exec(line);
  if (pa && /\d/.test(pa[1] ?? "")) return true;
  const on = ON_WROTE.exec(line);
  if (on && /\d/.test(on[1] ?? "")) return true;
  if (SV_ATTRIBUTION.test(line)) return true;
  // A wrapped attribution: the first line holds the date, the time and "skrev" without ending the sentence, and the
  // next line is only the rest of the sender address and the colon. Any other second line is the customer's own text.
  if (
    next !== undefined &&
    WRAP_TAIL.test(next) &&
    !/[.!?:]\s*$/.test(line) &&
    SV_ATTRIBUTION.test(`${line.trimEnd()} ${next.trim()}`)
  )
    return true;
  return false;
}

/**
 * Cuts the quoted history so only the new text is kept. Cuts at the first line that is a quote (">"), an attribution
 * ("On … wrote:", "På <date> skrev", the Swedish Gmail / Apple Mail / Thunderbird forms above), a separator
 * ("--- Original Message ---", "--- Ursprungligt meddelande ---") or a "Från:"/"From:" header.
 */
export function stripQuoted(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (/^\s*>/.test(line)) break;
    if (isAttribution(line, lines[i + 1])) break;
    out.push(line);
  }
  return out.join("\n").trim();
}
