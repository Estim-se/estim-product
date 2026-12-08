// INBOX_NOTIFY (off by default): the scheduled worker mails companies about customer messages in Inkorgen that have no
// notice yet, for every channel. Off means the worker route answers {"enabled":false} and reads no data.
export const inboxNotifyEnabled = (env: Record<string, string | undefined> = process.env) =>
  (env['INBOX_NOTIFY'] ?? '').trim().toLowerCase() === 'true';
