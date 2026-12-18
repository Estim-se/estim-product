import { featurePartVisible } from './feature-flag';
import { threadChannel } from '../../supabase/functions/_shared/feature-flag';
import { visitSlotText } from './proceed-card';

export type VisitRecommendation = { scope: string; canReject: boolean };
export type VisitRecommendations = Record<string, VisitRecommendation>;
export function visitChoiceOn(workspace: Parameters<typeof featurePartVisible>[0], channel: unknown): boolean {
  const part = threadChannel(channel);
  return Boolean(part && featurePartVisible(workspace, 'VISIT_PERSON_CHOICE', part));
}
/** Read the saved draft, not a disclosure's visit-scoped React state. */
export function visitProposalInDraft(text = ''): boolean {
  return /Vi föreslår ett platsbesök för att (?:gå igenom [^\n]+|titta på förutsättningarna på plats)\./.test(text)
    && /Passar (?:någon av de här tiderna|[^\n]+kl\. \d{2}:\d{2})\?/.test(text);
}

/** Replace only a pending response about timing; keep unrelated promises and quote text. */
function withoutPendingTime(text: string): string {
  return text.replace(/(?:^|(?<=[.!?\n]))[ \t]*(?:Gällande|Angående|Vad gäller|Om(?=[^.!?\n]*\bpassar\b))\b[^.!?\n]*[.!?]/gi, sentence =>
    /\b(?:måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag|vecka|förmiddag|eftermiddag|tid)\b/i.test(sentence)
      && /(?<!\p{L})återkommer(?!\p{L})/iu.test(sentence)
      && !/\b(?:bokat|bokad|bokade|bekräftat|bekräftad|bekräftade)\b/i.test(sentence)
      && !/återkommer\s+(?:(?:jag|vi)\s+)?med\s+(?:dokument|offert|pris|faktura|underlag|ritning)/i.test(sentence) ? '' : sentence
  ).replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n').trim();
}
/** The draft without a visit proposal this box added, so changed times replace it instead of standing beside it. */
export function withoutVisitProposal(text: string): string {
  return text.replace(/[ \t]*Vi föreslår ett platsbesök för att (?:gå igenom [^\n]+|titta på förutsättningarna på plats)\.\n+Passar (?:någon av de här tiderna\?(?:\n- [^\n]+)+|[^\n]+kl\. \d{2}:\d{2}\?)/g, '')
    .replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n').trim();
}
/** Validate every selected slot, including the current minute, before changing a draft. */
export function visitSlotsValid(slots: readonly string[], now: Date = new Date()): boolean {
  return slots.length > 0 && slots.every(s => {
    if (!/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d$/.test(s) || !visitSlotText(s)) return false;
    return new Date(s).getTime() > now.getTime();
  });
}

export function personVisitDraft(name: string, _job: string, slots: readonly string[], signature: string, existing = '', now: Date = new Date()): string | null {
  if (!visitSlotsValid(slots, now)) return null;
  const times = [...new Set(slots.map(visitSlotText).filter((s): s is string => Boolean(s)))];
  const proposal = `Vi föreslår ett platsbesök för att titta på förutsättningarna på plats.\n${times.length === 1 ? `Passar ${times[0]}?` : `Passar någon av de här tiderna?\n${times.map(t => `- ${t}`).join('\n')}`}`;
  if (existing.trim()) {
    existing = withoutVisitProposal(withoutPendingTime(existing));
    // Keep quote explanations and sign-off; the chosen time replaces its pending acknowledgement.
    const closing = /(?:^|\n)(?:Med vänlig(?:a)? hälsning(?:ar)?|Vänliga hälsningar|Mvh|Hälsningar)\b/i.exec(existing);
    const signatureAt = signature.trim() && existing.trimEnd().endsWith(signature.trim()) ? existing.lastIndexOf(signature.trim()) : -1;
    const at = closing?.index ?? (signatureAt >= 0 ? signatureAt : existing.length);
    return `${existing.slice(0, at).trimEnd()}\n\n${proposal}${at < existing.length ? `\n\n${existing.slice(at).trimStart()}` : ''}`;
  }
  return `${name.trim() ? `Hej ${name.trim()}!` : 'Hej!'}\n\n${proposal}${signature.trim() ? `\n\nMed vänlig hälsning\n${signature.trim()}` : ''}`;
}
