// Inbox notifications for every channel (flag INBOX_NOTIFY): pure rules for when a thread with new customer messages
// is ready for a notice, which notice it gets, and the mail text. The text never contains customer text, names,
// subjects or links from the message: only the company name, the channel and counts.

/** Channels whose customer messages show in Inkorgen and get notices. SMS is hidden; Samtal has its own flow. */
export const NOTIFY_CHANNELS = ['email', 'wa', 'form'] as const;
export type NotifyChannel = (typeof NOTIFY_CHANNELS)[number];

/** Messages older than this when first seen are never notified (no flood of old notices when the flag turns on). */
export const WINDOW_MS = 60 * 60_000;
/** A finished AI job waits this long first, so the email pipeline's own notice is recorded before we look. */
export const SETTLE_MS = 60_000;
/** After this long a thread is notified whatever its AI job is doing. */
export const GIVE_UP_MS = 10 * 60_000;

export type NoticeKind = 'draft' | 'no_draft' | 'review';
/** What the worker records for a thread: a notice to send, or a reason to send none. */
export type ThreadOutcome = NoticeKind | 'covered' | 'answered';

export interface ThreadFacts {
  /** created_at (ms) of the oldest and newest customer message without a notice. */
  oldestAt: number;
  newestAt: number;
  /** The AI job bound to the newest message, if any. */
  job: { state: string; updatedAt: number } | null;
  draftText: string;
  /** The sender could not be verified, or the thread waits for sender approval (pending_sender). */
  needsReview: boolean;
  /** The email pipeline already sent "Notis skickad" for this thread at or after oldestAt. */
  notifiedSince: boolean;
  /** Someone (a person or the auto-reply) already answered after newestAt. */
  answeredSince: boolean;
}

/** The outcome for a thread, or null while it should wait for its AI job. */
export function decideThread(f: ThreadFacts, now: number): ThreadOutcome | null {
  if (f.notifiedSince) return 'covered';
  if (f.answeredSince) return 'answered';
  const finished = f.job !== null && (f.job.state === 'done' || f.job.state === 'failed');
  const ready = (finished && now - f.job!.updatedAt >= SETTLE_MS) || now - f.newestAt >= GIVE_UP_MS;
  if (!ready) return null;
  if (f.needsReview) return 'review';
  if (f.job?.state === 'done' && f.draftText.trim()) return 'draft';
  return 'no_draft';
}

export function isNoticeKind(o: ThreadOutcome): o is NoticeKind {
  return o === 'draft' || o === 'no_draft' || o === 'review';
}

export interface NoticeItem { kind: NoticeKind; channel: string }

export interface NoticeCopy {
  subject: string;
  preheader: string;
  heading: string;
  /** Plain text; **double asterisks** mark bold parts for the branded layout. */
  paragraphs: string[];
  button: { label: string; url: string };
  footer: string;
}

const VIA: Record<string, string> = { email: 'e-post', wa: 'WhatsApp', form: 'webbformulär' };

/** Company names come from our own database, but * would break the bold markers and line breaks the layout. */
function cleanFirm(name: string | null | undefined): string {
  const firm = (name ?? '').replace(/[*\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return firm || 'ditt företag';
}

function via(channel: string): string {
  const name = VIA[channel];
  return name ? ` via ${name}` : '';
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The mail for one company and run: one item gets its own wording, several get a summary with counts. */
export function noticeCopy(items: readonly NoticeItem[], companyName: string | null | undefined, appUrl: string): NoticeCopy {
  const firm = cleanFirm(companyName);
  const inbox = `${appUrl.replace(/\/+$/, '')}/inkorg`;
  const footer = `Du får det här mejlet eftersom du är användare i ${firm} i estim.`;
  if (items.length === 1) {
    const { kind, channel } = items[0]!;
    if (kind === 'draft') {
      return {
        subject: 'Nytt svarsutkast väntar på dig',
        preheader: 'Ett nytt svarsutkast är klart att granska i estim.',
        heading: 'Nytt svarsutkast väntar på dig',
        paragraphs: [`Ett nytt meddelande har kommit in${via(channel)} och ett svarsutkast är klart i estim för **${firm}**.`, 'Inget har skickats till kunden.'],
        button: { label: 'Öppna och godkänn', url: inbox },
        footer,
      };
    }
    if (kind === 'no_draft') {
      return {
        subject: 'Nytt meddelande – inget utkast kunde skapas',
        preheader: 'Ett nytt meddelande väntar i Inkorgen.',
        heading: 'Nytt meddelande i Inkorgen',
        paragraphs: [
          `Ett nytt meddelande har kommit in${via(channel)} för **${firm}**, men estim kunde inte ta fram ett svarsutkast automatiskt.`,
          'Gå in i Inkorgen och läs meddelandet. Där kan du försöka igen eller svara själv.',
        ],
        button: { label: 'Öppna Inkorgen', url: inbox },
        footer,
      };
    }
    return {
      subject: 'Nytt meddelande att granska i estim',
      preheader: 'Ett nytt meddelande behöver kontrolleras innan du svarar.',
      heading: 'Nytt meddelande att granska',
      paragraphs: [
        `Ett nytt meddelande har kommit in${via(channel)} för **${firm}**, men avsändaren kunde inte verifieras.`,
        'Öppna det i estim och kontrollera innan du svarar.',
      ],
      button: { label: 'Öppna och kontrollera', url: inbox },
      footer,
    };
  }
  const by = (k: NoticeKind) => items.filter(i => i.kind === k).length;
  const parts = [
    by('draft') ? count(by('draft'), 'utkast att godkänna', 'utkast att godkänna') : '',
    by('no_draft') ? count(by('no_draft'), 'utan utkast', 'utan utkast') : '',
    by('review') ? count(by('review'), 'att granska', 'att granska') : '',
  ].filter(Boolean);
  const total = items.length;
  return {
    subject: `${total} nya meddelanden i estim`,
    preheader: `${total} nya meddelanden väntar i Inkorgen.`,
    heading: `${total} nya meddelanden i Inkorgen`,
    paragraphs: [`Det har kommit in ${total} nya meddelanden för **${firm}**.`, parts.join(' · '), 'Inget har skickats till kunden.'],
    button: { label: 'Öppna Inkorgen', url: inbox },
    footer,
  };
}

/** Plain-text version of the same mail. */
export function noticeText(copy: NoticeCopy): string {
  return [...copy.paragraphs.map(p => p.replace(/\*\*/g, '')), `${copy.button.label}: ${copy.button.url}`].join('\n\n');
}
