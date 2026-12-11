// Pure, conservative reply-trimming engine. Reached only through mail-quote-refs.ts, behind EMAIL_QUOTE_TRIM.
// Unknown structure or comparison evidence keeps the whole message. Never log input/output.
export interface ReplyTrimInput {
  body: string;
  bodyPlain?: string;
  mailbox?: string;
  threadMatched?: boolean;
  comparisonTexts?: readonly string[];
  isForward?: boolean;
  max?: number;
}
export interface ReplyTrimResult {
  text: string;
  rule: string;
  removedChars: number;
  quoteAuthorIsMailbox: boolean;
  replyToUnknownMail: boolean;
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  aring: 'å', Aring: 'Å', auml: 'ä', Auml: 'Ä', ouml: 'ö', Ouml: 'Ö',
  ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»',
};
export function decodeReplyEntities(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (!name.startsWith('#')) return ENTITIES[name] ?? entity;
    const n = name[1]?.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : entity;
  });
}
export function replyHtmlToText(html: string): string {
  if (!/<\/?(?:html|head|body|div|p|br|table|tr|td|span|a|blockquote|ul|ol|li|h[1-6])\b/i.test(html)) {
    return decodeReplyEntities(html.replace(/\0/g, '')).replace(/\r\n?/g, '\n').trim();
  }
  // Decode after removing tags: encoded angle brackets are customer text, not markup.
  return decodeReplyEntities(html.replace(/\0/g, '')
    .replace(/<!--[^]*?-->/g, '')
    .replace(/<(script|style|head)\b[^>]*>[^]*?<\/\1\s*>/gi, '')
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(/<\/(?:p|div|tr|li|h[1-6]|blockquote|table)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ''))
    .replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

interface Tag { name: string; start: number; end: number; attrs: Record<string, string> }
interface Block extends Tag { closeStart: number; closeEnd: number }
function scan(html: string): Block[] | null {
  const stack: Tag[] = [], blocks: Block[] = [];
  const token = /<!--[\s\S]*?-->|<![^>]*>|<\/?[a-z][^"'<>]*(?:(?:"[^"]*"|'[^']*')[^"'<>]*)*>/gi;
  let match: RegExpExecArray | null, count = 0;
  while ((match = token.exec(html))) {
    if (++count > 10000) return null;
    const raw = match[0];
    if (raw.startsWith('<!')) continue;
    const name = /^<\/?([a-z][\w:-]*)/i.exec(raw)?.[1]?.toLowerCase();
    if (!name) return null;
    // A marker written inside a script, stylesheet or head is never a mail quote.
    if (!/^<\//.test(raw) && /^(script|style|head)$/.test(name)) {
      const close = new RegExp(`<\\/${name}\\s*>`, 'gi');
      close.lastIndex = token.lastIndex;
      const ending = close.exec(html);
      if (!ending) return null;
      token.lastIndex = close.lastIndex;
      continue;
    }
    if (/^<\//.test(raw)) {
      const top = stack.pop();
      if (!top || top.name !== name) return null;
      blocks.push({ ...top, closeStart: match.index, closeEnd: token.lastIndex });
    } else if (!/\/>$/.test(raw) && !/^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(name)) {
      const attrs: Record<string, string> = {};
      const attr = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
      let a: RegExpExecArray | null;
      while ((a = attr.exec(raw))) if (a[1]) attrs[a[1].toLowerCase()] = decodeReplyEntities(a[2] ?? a[3] ?? a[4] ?? '');
      stack.push({ name, start: match.index, end: token.lastIndex, attrs });
      if (stack.length > 128) return null;
    }
  }
  return stack.length ? null : blocks.sort((a, b) => a.start - b.start);
}

const HEADER = /^(from|från|sent|skickat|date|datum|to|till|subject|ämne):\s*(.+)$/i;
function headerBlock(lines: string[], start: number): number {
  const labels = new Set<string>();
  let address = false, date = false, end = start;
  for (let i = start; i < Math.min(lines.length, start + 10); i++) {
    const line = (lines[i] ?? '').trim();
    if (!line) continue;
    const m = HEADER.exec(line);
    if (!m) break;
    const label = (m[1] ?? '').toLowerCase(), value = m[2] ?? '';
    labels.add(label.replace('från', 'from').replace('skickat', 'sent').replace('datum', 'date').replace('till', 'to').replace('ämne', 'subject'));
    address ||= /[^\s<>]+@[^\s<>]+/.test(value);
    date ||= /^(sent|skickat|date|datum)$/.test(label) && /\d/.test(value);
    end = i + 1;
  }
  return labels.size >= 3 && address && date ? end : start;
}
function attribution(line: string): boolean {
  return /(?:\b(?:skrev|wrote)\b.*:)\s*$/i.test(line) &&
    /(?:\d{1,2}[:.]\d{2}|\d{4}|\d{1,2}\s+[a-zåäö]{3,9}\b)/i.test(line) &&
    /^(?:Den\s|På\s|On\s|\d)/i.test(line.trim());
}
/**
 * How many lines (1–3) the attribution starting exactly at line i spans, or 0. A wrapped attribution has no blank
 * line inside it, and a span never swallows the customer's line above a shorter attribution that starts later
 * ("100 kr" above "Den fre 11 dec. 2026 kl 10:29 skrev …:" stays the customer's).
 */
function attributionSpan(lines: string[], i: number, max = 3): number {
  for (let n = 1; n <= max && i + n <= lines.length; n++) {
    const part = lines.slice(i, i + n);
    if (part.some(l => !l.trim())) return 0;
    if (!attribution(part.join(' ').trim())) continue;
    for (let later = 1; later < n; later++) if (attributionSpan(lines, i + later, n - later)) return 0;
    return n;
  }
  return 0;
}
function withoutFurniture(text: string): string {
  const all = text.replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/^\s*>\s?/, ''));
  const lines = all.slice(Math.max(0, all.findIndex(l => l.trim())));
  // Only the leading attribution/header is furniture; customer words further down are never allowlisted.
  const span = attributionSpan(lines, 0);
  if (span) return lines.slice(span).join('\n');
  const end = headerBlock(lines, 0);
  return lines.slice(end).join('\n');
}
function words(text: string): string[] {
  return decodeReplyEntities(text).normalize('NFKC').toLowerCase()
    .replace(/https?:\/\/[^\s<>]+/gi, ' ').match(/[\p{L}\p{N}]+/gu) ?? [];
}
/** Ordered subsequence, not a bag of known words: even a one-word insertion can refuse a cut. */
export function quoteMatchesKnownText(quote: string, references: readonly string[]): boolean {
  if (references.length > 100 || references.some(r => r.length > 256000)) return false;
  const candidate = words(withoutFurniture(quote).trim());
  if (!candidate.length) return false;
  return references.some(reference => {
    const known = words(reference);
    let i = 0;
    for (const word of known) if (word === candidate[i]) i++;
    return i === candidate.length;
  });
}
function signatureOnly(text: string): boolean {
  const t = text.trim();
  return !t || /^(?:Skickat från min iPhone|Sent from my iPhone|Hämta Outlook för (?:iOS|Android)|Get Outlook for (?:iOS|Android))\s*$/i.test(t);
}

export function trimEmailReply(input: ReplyTrimInput): ReplyTrimResult {
  const full = replyHtmlToText(input.body);
  const max = Number.isFinite(input.max) ? Math.max(0, Math.min(8000, Math.floor(input.max ?? 8000))) : 8000;
  let quoteAuthorIsMailbox = false;
  const replyToUnknownMail = input.threadMatched !== true;
  const keep = (rule: string): ReplyTrimResult => ({ text: full.slice(0, max), rule, removedChars: 0, quoteAuthorIsMailbox, replyToUnknownMail });
  if (input.body.length > 256000 || (input.bodyPlain?.length ?? 0) > 256000) return keep('keep:input-limit');
  if (input.isForward || /(?:^-{2,}\s*(?:Forwarded message|Vidarebefordrat meddelande)|^Begin forwarded message:)/im.test(full)) return keep('keep:forward');
  let before = '', removed = '', after = '', rule = '', quoteSource = '';
  if (/<\/?[a-z][a-z0-9]*(?:\s[^<>]*)?\/?>/i.test(input.body)) {
    const blocks = scan(input.body);
    if (!blocks) return keep('keep:malformed-html');
    const candidate = blocks.find(b => {
      const cls = (b.attrs['class'] ?? '').split(/\s+/);
      return cls.some(c => ['gmail_quote', 'yahoo_quoted', 'protonmail_quote'].includes(c)) ||
        b.attrs['id'] === 'divRplyFwdMsg' || b.attrs['id'] === 'mail-editor-reference-message-container' ||
        (b.name === 'blockquote' && b.attrs['type'] === 'cite');
    });
    if (candidate) {
      before = replyHtmlToText(input.body.slice(0, candidate.start));
      const outlook = candidate.attrs['id'] === 'divRplyFwdMsg';
      removed = replyHtmlToText(input.body.slice(candidate.end, outlook ? undefined : candidate.closeStart));
      quoteSource = removed;
      after = outlook ? '' : replyHtmlToText(input.body.slice(candidate.closeEnd));
      rule = 'html-marker';
    }
  }
  if (!rule) {
    const lines = full.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? '';
      const span = attributionSpan(lines, i);
      if (span || headerBlock(lines, i) > i || /^\s*>/.test(line) || /^\s*-{2,}\s*(Original Message|Ursprungligt meddelande)/i.test(line)) {
        before = lines.slice(0, i).join('\n').trim();
        removed = lines.slice(i + (span || (/^-{2,}/.test(line) ? 1 : 0))).join('\n');
        quoteSource = lines.slice(i).join('\n');
        if (/^\s*>/.test(line)) {
          let end = i;
          while (end < lines.length && (/^\s*>/.test(lines[end] ?? '') || !(lines[end] ?? '').trim())) end++;
          removed = lines.slice(i, end).join('\n');
          after = lines.slice(end).join('\n');
        }
        rule = 'text-structure';
        break;
      }
    }
  }
  if (!rule) return keep('keep:no-marker');
  // Only identify the quote's author from its leading attribution/header, never an address deeper in history.
  const author = /^(?:From|Från):\s*([^\n]+)/im.exec(quoteSource)?.[1] ??
    quoteSource.split('\n').slice(0, 3).join(' ').split(/\b(?:skrev|wrote)\b/i)[1]?.split(':')[0] ?? '';
  quoteAuthorIsMailbox = !!input.mailbox && author.toLowerCase().includes(input.mailbox.toLowerCase());
  if (quoteAuthorIsMailbox && replyToUnknownMail) return keep('keep:mailbox-context');
  if (!before || signatureOnly(before) || /(?:se\s+(?:mina\s+)?svar\s+nedan|see\s+(?:my\s+)?(?:answers|comments)\s+below)/i.test(before)) return keep('keep:empty-or-inline');
  if (!signatureOnly(after)) return keep('keep:text-after-quote');
  if (!quoteMatchesKnownText(removed, input.comparisonTexts ?? [])) return keep('keep:unconfirmed-quote');
  return { text: before.slice(0, max), rule, removedChars: Math.max(0, full.length - before.length), quoteAuthorIsMailbox, replyToUnknownMail };
}

/** EMAIL_QUOTE_TRIM: unset or anything unknown is off (today's rule only), "shadow" only measures, "true"/"1" is on. */
export type QuoteTrimMode = 'off' | 'shadow' | 'on';
export function quoteTrimMode(flag: string | null | undefined): QuoteTrimMode {
  const v = (flag ?? '').trim().toLowerCase();
  return v === 'true' || v === '1' ? 'on' : v === 'shadow' ? 'shadow' : 'off';
}
/** Keep reasons where today's rule could delete the customer's own words, so the whole mail is stored instead. */
const KEEP_WHOLE = new Set(['keep:forward', 'keep:empty-or-inline', 'keep:text-after-quote']);
/**
 * The text to store. Off and shadow: always today's text. On: the confirmed cut; the whole mail when the new rule
 * saw customer text at risk; today's text for everything it could not judge (no marker, unconfirmed, malformed, too big)
 * and for a quote of the company's own mail in a conversation estim cannot find (keep:mailbox-context is only a signal).
 */
export function receivedReplyText(mode: QuoteTrimMode, legacy: string, candidate: ReplyTrimResult): string {
  if (mode !== 'on') return legacy;
  if (!candidate.rule.startsWith('keep:') || KEEP_WHOLE.has(candidate.rule)) return candidate.text || legacy;
  return legacy;
}
/** Subjects mail programs give a forwarded mail. */
export function isForwardSubject(subject: string | null | undefined): boolean {
  return /^\s*(?:fwd?|vb|vs)\s*:/i.test(subject ?? '');
}
