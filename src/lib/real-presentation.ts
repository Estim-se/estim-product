import type { Thread } from '@/data/inbox';

export function companyInitials(name: string) {
  return name.trim().split(/\s+/).map(word => word[0] ?? '').slice(0, 2).join('').toUpperCase();
}

// "Skickat" only when a provider confirmed delivery (WhatsApp or the connected mailbox); otherwise the reply is only saved.
export function realSentStatus(thread: Thread): string[] {
  if (thread.waSent) return ['Svar skickat', 'chip-line'];
  if (!thread.emailSent) return ['Sparat som skickat', 'chip-line'];
  const sent = thread.msgs.filter(message => message.from !== 'kund' && message.from !== 'sys').at(-1);
  return [sent?.quote ? 'Offert skickad' : 'Svar skickat', 'chip-line'];
}

export function realDelivery(thread: Thread): [string, string] {
  if (thread.waSent) return ['Svar skickat', 'Svaret har skickats via WhatsApp.'];
  if (thread.emailSent) return ['Svar skickat', 'Svaret har skickats via e-post.'];
  return ['Sparat som skickat', 'Svaret är sparat. Ingen leverans har gjorts.'];
}

// Opens the device's dialer; no telephony runs through estim.
export function telHref(phone: string): string | null {
  const digits = phone.replace(/[^\d+]/g, '');
  return /\d{5,}/.test(digits) ? `tel:${digits}` : null;
}

export function auditEvent(item: { event: string; actor_name: string; approved_name: string }) {
  return item.event === 'Svar godkänt' ? item.event : `${item.event}${item.actor_name ? ' av ' + item.actor_name : ''}`;
}

export function auditTimeline(item: { event: string; actor_name: string; approved_name: string }) {
  return item.event === 'Svar godkänt' && item.approved_name
    ? `${item.event} · Godkänd av ${item.approved_name}` : auditEvent(item);
}