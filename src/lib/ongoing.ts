// ONGOING_LIST (parts email/whatsapp, off by default): what a conversation is waiting for, shown where "Öppna frågor"
// is. Derived in code from the conversation's own messages (no model, no AI job, nothing sent); only a person's tick is
// stored (docs/channels/ongoing-closed.sql). Sent messages only: a draft never adds a point.
import { featurePartVisible } from './feature-flag';
import { threadChannel } from '../../supabase/functions/_shared/feature-flag';

export type OngoingGroup = 'kund' | 'du' | 'bokat';
export type OngoingItem = {
  /** `<message id>:<item>` for a point a person can close; open asks have none. */
  key: string | null;
  group: OngoingGroup;
  text: string;
  /** A later reply of the company touches the same subject; the person decides. */
  maybeDone?: boolean;
};
/** Per message id the items a person closed, and whether the save exists (the SQL is applied). */
export type OngoingClosed = { closed: string[]; canClose: boolean };
export type OngoingMessage = { id?: string; from: string; text: string; sentAt?: string };

export const ONGOING_TEXT = {
  title: 'Pågående',
  groups: { kund: 'Väntar på kunden', du: 'Väntar på dig', bokat: 'Bokat' } as Record<OngoingGroup, string>,
  maybeDone: 'Kan vara besvarat',
  close: (text: string) => `Markera som klar: ${text}`,
} as const;

export function ongoingOn(workspace: Parameters<typeof featurePartVisible>[0], channel: unknown): boolean {
  const part = threadChannel(channel);
  return Boolean(part && featurePartVisible(workspace, 'ONGOING_LIST', part));
}

const company = (m: OngoingMessage) => m.from === 'vv' || m.from === 'ai';
const customer = (m: OngoingMessage) => m.from === 'kund';
const sentences = (text: string) => text.split(/(?<=[.!?])(?<!(?<!\p{L})(?:kl|ca|nr|tel|ex|a)\.)\s+|\n+/u).map(s => s.trim()).filter(Boolean);
// "Vi återkommer", "ber att få återkomma", "hör av oss": the company's own promise. "Återkom gärna" and "hör av dig"
// ask the customer and are not promises.
const PROMISE = /(?<!\p{L})(?:återkommer|återkomma|hör av (?:oss|mig)|hör jag av mig|hör vi av oss)(?!\p{L})/iu;
const BOOKED = /(?<!\p{L})(?:bokat|bokad|bokar in|inbokat|inbokad|bekräftar|bekräftat|bekräftad)(?!\p{L})/iu;
const WHEN = /(?<!\p{L})(?:måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag|imorgon|i morgon)(?!\p{L})|kl\.? ?\d{1,2}[.:]\d{2}/iu;
const VISIT = /Vi föreslår ett platsbesök[^\n]*\n+Passar (?:någon av de här tiderna\?((?:\n- [^\n]+)+)|([^\n]+kl\. \d{2}:\d{2})\?)/;
// The customer asks about a site visit in their own words. Nothing proposes one for them: a person picks the time.
const VISIT_ASK = /(?<!\p{L})(?:platsbesök\p{L}*|hembesök\p{L}*|titta på plats|(?:komma|kommer|kom) (?:förbi|ut|hit)(?: och (?:titta|kolla|se))?)(?!\p{L})/iu;
const STOP = new Set(['återkommer', 'återkomma', 'gällande', 'angående', 'besked', 'gärna', 'snart', 'möjligt', 'eventuella', 'eventuellt', 'frågor', 'information', 'kring', 'under', 'efter', 'innan', 'eller', 'också', 'sedan', 'detta', 'denna', 'dessa', 'gäller', 'kommer', 'skulle', 'kunna', 'tyvärr', 'tack', 'hälsning', 'vänlig', 'vänliga', 'hälsningar']);
const topicWords = (s: string) => [...new Set((s.toLowerCase().match(/\p{L}{5,}/gu) ?? []).filter(w => !STOP.has(w)))];
const clip = (s: string) => (s.length > 160 ? `${s.slice(0, 157).trimEnd()}…` : s);

/** The times of a visit proposal the box wrote into a sent message, or null. */
export function proposedVisitTimes(text: string): string[] | null {
  const hit = VISIT.exec(text);
  if (!hit) return null;
  return hit[1] ? hit[1].split('\n').map(l => l.replace(/^- /, '').trim()).filter(Boolean) : [String(hit[2]).trim()];
}

/** The times of the newest visit proposal the company has sent in these messages, or null when none was sent. */
export function sentVisitTimes(msgs: readonly OngoingMessage[]): string[] | null {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    const times = m && company(m) ? proposedVisitTimes(m.text) : null;
    if (times) return times;
  }
  return null;
}

/** The craftsman's own next steps, in the words the boxes above the draft use. */
export function craftsmanSteps(input: { jobAsk: readonly string[]; missing: readonly string[]; newJobs: readonly string[] }): string[] {
  return [
    ...input.jobAsk.map(name => `Svara om ni gör detta: ${name}`),
    ...input.missing.map(name => `Ange pris eller tacka nej: ${name}`),
    ...input.newJobs.map(name => `Välj hur det nya jobbet ska hanteras: ${name}`),
  ];
}

/**
 * What the conversation waits for. `asks` are the open questions shown today; `msgs` the conversation's sent messages
 * in time order; `closed` the keys a person ticked. Order: waiting for you, waiting for the customer, booked.
 */
export function ongoingItems(input: { asks: readonly string[]; msgs: readonly OngoingMessage[]; closed?: readonly string[]; steps?: readonly string[] }): OngoingItem[] {
  const closed = new Set(input.closed ?? []);
  const msgs = input.msgs;
  const mine: OngoingItem[] = [], theirs: OngoingItem[] = [], booked: OngoingItem[] = [];
  // A step only the craftsman can take (a price, "Gör ni detta?", where a new job belongs) waits for them, first in
  // the list. Until it is taken nothing has been asked of the customer, so the open questions are not shown as waiting
  // for the customer.
  const steps = input.steps ?? [];
  for (const step of steps) mine.push({ key: null, group: 'du', text: step });
  if (!steps.length) for (const ask of input.asks) theirs.push({ key: null, group: 'kund', text: ask });

  // Site visit: the newest sent proposal counts; an older one was replaced by it.
  let visitAt = -1;
  for (let i = msgs.length - 1; i >= 0 && visitAt < 0; i--) { const m = msgs[i]; if (m && company(m) && proposedVisitTimes(m.text)) visitAt = i; }
  const bookingAt = new Set<string>();
  if (visitAt >= 0) {
    const proposal = msgs[visitAt];
    const times = proposal ? proposedVisitTimes(proposal.text) ?? [] : [];
    const later = msgs.slice(visitAt + 1);
    let confirmed: { key: string; text: string } | null = null;
    later.forEach((m, at) => {
      if (confirmed || !company(m)) return;
      sentences(m.text).forEach((s, n) => {
        if (!confirmed && BOOKED.test(s) && WHEN.test(s)) confirmed = { key: `${m.id ?? `i${visitAt + 1 + at}`}:${n}`, text: s };
      });
    });
    const found = confirmed as { key: string; text: string } | null;
    const key = `${proposal?.id ?? `i${visitAt}`}:visit`;
    if (found) {
      bookingAt.add(found.key);
      if (!closed.has(found.key) && !closed.has(key)) booked.push({ key: found.key, group: 'bokat', text: clip(found.text) });
    } else if (!closed.has(key)) {
      const text = `Platsbesök föreslaget: ${times.join(' eller ')}`;
      if (later.some(customer)) mine.push({ key, group: 'du', text: `${text}. Kunden har skrivit sedan dess.` });
      else theirs.push({ key, group: 'kund', text });
    }
  }

  // The customer asked about a site visit and no proposal was sent: it waits for a person, also while the
  // question round holds the Platsbesök button back. A later reply naming a visit only marks it.
  msgs.forEach((m, at) => {
    // Once a proposal is sent, the proposal's own point covers what the customer writes about it.
    if (!customer(m) || visitAt >= 0) return;
    const n = sentences(m.text).findIndex(s => VISIT_ASK.test(s));
    const key = `${m.id ?? `i${at}`}:${n}`;
    if (n < 0 || closed.has(key)) return;
    const maybeDone = msgs.slice(at + 1).some(x => company(x) && VISIT_ASK.test(x.text));
    mine.push({ key, group: 'du', text: `Kunden frågade om platsbesök: ”${clip(sentences(m.text)[n] ?? '')}”`, ...(maybeDone ? { maybeDone: true } : {}) });
  });

  // Promises to come back, from sent replies. A later reply on the same subject only marks it; a person closes it.
  msgs.forEach((m, at) => {
    if (!company(m)) return;
    sentences(m.text).forEach((s, n) => {
      const key = `${m.id ?? `i${at}`}:${n}`;
      if (!PROMISE.test(s) || bookingAt.has(key) || closed.has(key)) return;
      const words = topicWords(s);
      const maybeDone = words.length > 0 && msgs.slice(at + 1).some(x => company(x) && sentences(x.text).some(y => !PROMISE.test(y) && topicWords(y).some(w => words.includes(w))));
      mine.push({ key, group: 'du', text: `Du skrev: ”${clip(s)}”`, ...(maybeDone ? { maybeDone: true } : {}) });
    });
  });
  return [...mine, ...theirs, ...booked];
}
