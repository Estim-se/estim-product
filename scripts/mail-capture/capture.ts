// Saves one TEST reply as a fixture for the reply-trimming work (docs/inbox/reply-formats.md). Opt-in, run by hand
// only: it needs network access and the provider key, so it is outside the default test globs and never runs in CI.
//
//   bun scripts/mail-capture/capture.ts <RF-code> <acc_id> <email_id> [out-folder]
//
// What it does: one read (GET) of the named mail from Unipile, with UNIPILE_API_KEY and UNIPILE_API_URL from the
// environment. It never sends, changes or deletes anything and never touches the database.
// Safeguards:
// - only a mail whose own text contains the given RF code is saved (a test reply carries its code); anything else is
//   refused and nothing about it is printed or written;
// - only `body` (HTML) and `body_plain` are kept: no headers, sender, recipients, subject or attachments;
// - mail addresses and every link (quote portal links carry a token) are replaced before the file is written;
// - the terminal shows lengths and which known quote markers were found, never mail text.
// Names in the mail text (attribution lines, signatures) are NOT removed: use test mailboxes with made-up text only.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const MARKERS = [
  'gmail_quote', 'gmail_attr', 'gmail_signature', 'divRplyFwdMsg', 'appendonsend',
  'mail-editor-reference-message-container', 'moz-cite-prefix', 'yahoo_quoted', 'protonmail_quote',
  'type="cite"', 'border-top:solid #E1E1E1', 'OutlookMessageHeader', 'WordSection1',
] as const;

/** Replaces mail addresses and links; the structure (tags, classes, ids, line breaks) is left as received. */
export function scrub(text: string): string {
  return text
    .replace(/\0/g, '')
    .replace(/\b(?:https?:\/\/|www\.)[^\s"'<>)]+/gi, 'https://example.com/link')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'person@example.com');
}

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

async function main(): Promise<void> {
  const [code, account, email, out = 'src/test/fixtures/reply-formats'] = process.argv.slice(2);
  if (!code || !/^RF-[A-Z]\d{1,2}$/.test(code)) return fail('First argument: the RF code of the test reply, e.g. RF-G1.');
  if (!account || !/^acc_[A-Za-z0-9_-]{1,200}$/.test(account)) return fail('Second argument: the Unipile account id (acc_…).');
  if (!email || email.length > 300) return fail('Third argument: the mail id at the provider.');
  const key = process.env['UNIPILE_API_KEY'];
  const base = process.env['UNIPILE_API_URL']?.trim().replace(/\/$/, '');
  if (!key || !base) return fail('UNIPILE_API_KEY and UNIPILE_API_URL must be set in the environment.');

  const res = await fetch(`${base}/${encodeURIComponent(account)}/emails/${encodeURIComponent(email)}`, {
    headers: { Accept: 'application/json', 'X-API-KEY': key },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return fail(`The provider answered ${res.status}.`); // never print the body
  const data: unknown = await res.json();
  const field = (name: string): string => {
    const value = typeof data === 'object' && data !== null ? (data as Record<string, unknown>)[name] : undefined;
    return typeof value === 'string' ? value : '';
  };
  const html = field('body');
  const plain = field('body_plain');
  if (!html.includes(code) && !plain.includes(code)) return fail(`This mail does not contain ${code}: not a test reply, nothing saved.`);

  mkdirSync(out, { recursive: true });
  const file = join(out, `${code}.json`);
  writeFileSync(file, `${JSON.stringify({ code, html: scrub(html), plain: scrub(plain) }, null, 2)}\n`);
  const found = MARKERS.filter((marker) => html.includes(marker));
  console.log(JSON.stringify({
    saved: file,
    htmlChars: html.length,
    plainChars: plain.length,
    plainQuotedLines: plain.split('\n').filter((line) => /^\s*>/.test(line)).length,
    markers: found,
  }));
}

if (import.meta.main) await main();
