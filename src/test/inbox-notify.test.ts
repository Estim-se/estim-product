import { describe, expect, it } from 'vitest';
import {
  GIVE_UP_MS, SETTLE_MS, decideThread, kr, noticeMail, reviewOf, whenText, withoutLinks,
  type NoticeContent, type ThreadFacts,
} from '@/lib/inbox-notify';
import { inboxNotifyEnabled } from '@/lib/inbox-notify-flag.server';
import { cardMailHtml, cardMailText } from '@/lib/email-card';

const NOW = Date.parse('2026-12-08T08:14:00Z'); // 09:14 in Stockholm
const facts = (over: Partial<ThreadFacts> = {}): ThreadFacts => ({
  oldestAt: NOW - 3 * 60_000,
  newestAt: NOW - 3 * 60_000,
  job: { state: 'done', updatedAt: NOW - 2 * 60_000 },
  draftText: 'Hej! Här kommer ett förslag.',
  review: null,
  notifiedSince: false,
  answeredSince: false,
  ...over,
});

const karin = (over: Partial<NoticeContent> = {}): NoticeContent => ({
  kind: 'draft',
  channel: 'form',
  firstContact: true,
  customerName: 'Karin Svensson',
  address: 'Svartbäcksgatan 18',
  job: 'Riva vägg mellan kök och vardagsrum',
  message: { text: 'Hej! Vi vill riva väggen mellan kök och vardagsrum för att få en öppen planlösning. Kan ni lämna en offert?', at: NOW - 2 * 60_000 },
  quote: { addOn: false, lines: [
    { t: 'Etablering och skydd av golv', q: 1, u: 'st', p: 1800 },
    { t: 'Rivning av vägg', q: 12, u: 'h', p: 650 },
    { t: 'Bortforsling och deponi', q: 1, u: 'st', p: 2900 },
    { t: 'Lagning av golv, tak och anslutningar', q: 1, u: 'st', p: 6400 },
    { t: 'Målning (tillval)', q: 1, u: 'st', p: 5000, opt: true },
  ] },
  draftText: 'Hej Karin! Tack för din förfrågan.',
  check: 'Är väggen bärande?',
  ...over,
});
const ctx = { companyName: 'Hjo Installation', role: 'ägare', threadUrl: 'https://app.estim.se/inkorg?konversation=t1', now: NOW };
const render = (c: NoticeContent, role = 'ägare') => {
  const mail = noticeMail(c, { ...ctx, role });
  const card = { ...mail.card, appUrl: 'https://app.estim.se' };
  return { subject: mail.subject, html: cardMailHtml(card), text: cardMailText(card), card };
};

describe('inbox notify flag', () => {
  it('is off unless INBOX_NOTIFY=true', () => {
    expect(inboxNotifyEnabled({})).toBe(false);
    expect(inboxNotifyEnabled({ INBOX_NOTIFY: '1' })).toBe(false);
    expect(inboxNotifyEnabled({ INBOX_NOTIFY: ' True ' })).toBe(true);
  });
});

describe('decideThread', () => {
  it('gives a draft notice when the AI finished with a draft', () => {
    expect(decideThread(facts(), NOW)).toBe('draft');
  });

  it('gives no_draft when the AI failed, or finished without text', () => {
    expect(decideThread(facts({ job: { state: 'failed', updatedAt: NOW - SETTLE_MS } }), NOW)).toBe('no_draft');
    expect(decideThread(facts({ draftText: '  ' }), NOW)).toBe('no_draft');
  });

  it('gives unverified or approve for a sender to check, even with a finished draft', () => {
    expect(decideThread(facts({ review: 'unverified' }), NOW)).toBe('unverified');
    expect(decideThread(facts({ review: 'approve', job: { state: 'failed', updatedAt: NOW - SETTLE_MS } }), NOW)).toBe('approve');
  });

  it('waits while the AI job runs, and right after it finished', () => {
    expect(decideThread(facts({ newestAt: NOW - 3 * 60_000, job: { state: 'running', updatedAt: NOW - 10_000 } }), NOW)).toBeNull();
    expect(decideThread(facts({ job: { state: 'done', updatedAt: NOW - SETTLE_MS + 1 } }), NOW)).toBeNull();
    expect(decideThread(facts({ newestAt: NOW - 60_000, job: null }), NOW)).toBeNull();
  });

  it('gives up waiting after 4 minutes per conversation: a still running or missing job is no_draft', () => {
    expect(GIVE_UP_MS).toBe(4 * 60_000);
    expect(decideThread(facts({ newestAt: NOW - GIVE_UP_MS, job: { state: 'running', updatedAt: NOW } }), NOW)).toBe('no_draft');
    expect(decideThread(facts({ newestAt: NOW - GIVE_UP_MS, job: null }), NOW)).toBe('no_draft');
  });

  it('sends nothing when the email pipeline already notified or someone already answered', () => {
    expect(decideThread(facts({ notifiedSince: true, review: 'unverified' }), NOW)).toBe('covered');
    expect(decideThread(facts({ answeredSince: true, job: { state: 'running', updatedAt: NOW } }), NOW)).toBe('answered');
  });
});

describe('reviewOf', () => {
  it('tells an unverified sender from one to approve', () => {
    expect(reviewOf(null, false)).toBeNull();
    expect(reviewOf(null, true)).toBe('unverified');
    expect(reviewOf({ source: 'unverified' }, false)).toBe('unverified');
    expect(reviewOf({ source: 'form' }, false)).toBe('approve');
    expect(reviewOf({ source: 'no_reply' }, false)).toBe('approve');
  });
});

describe('withoutLinks', () => {
  it('removes web links and bare domains but keeps email addresses and ordinary text', () => {
    expect(withoutLinks('Se https://evil.example/login?x=1 och www.ritningar.se nu')).toBe('Se [länk] och [länk] nu');
    expect(withoutLinks('Ritningar på hjo-ritningar.se/logga-in')).toBe('Ritningar på [länk]');
    expect(withoutLinks('Mejla karin@gmail.com, kl. 10.30')).toBe('Mejla karin@gmail.com, kl. 10.30');
  });
});

describe('whenText and kr', () => {
  it('writes Swedish time and money', () => {
    expect(whenText(NOW - 2 * 60_000, NOW)).toBe('idag 09:12');
    expect(whenText(NOW - 86_400_000, NOW)).toBe('igår 09:14');
    expect(kr(18900)).toBe('18 900 kr');
  });
});

describe('noticeMail', () => {
  it('includes all 13 quote items in order, preserving optional-item filtering and the full total', () => {
    const lines = Array.from({ length: 13 }, (_, i) => ({ t: `Post ${i + 1}`, q: 1, u: 'st', p: 100 }));
    const quote = { addOn: false, lines: [...lines, { t: 'Tillval', q: 1, u: 'st', p: 500, opt: true }] };
    const { card } = render(karin({ quote }));
    const section = card.sections.find(s => s.kind === 'lines');
    expect(section?.kind).toBe('lines');
    if (section?.kind !== 'lines') throw new Error('Missing quote items');
    expect(section.lines).toEqual(lines.map(l => [l.t, '100 kr']));
    expect(section.total).toEqual(['Summa exkl. moms', '1 300 kr']);
    const withOptions = render(karin({ quote: { ...quote, addOn: true } })).card.sections.find(s => s.kind === 'lines');
    if (withOptions?.kind !== 'lines') throw new Error('Missing quote items');
    expect(withOptions.lines).toHaveLength(14);
    expect(withOptions.total).toEqual(['Summa exkl. moms', '1 800 kr']);
  });

  it('builds the draft template: request, customer rows, price lines with total, check note and button', () => {
    const { subject, html, text, card } = render(karin());
    expect(subject).toBe('Ny offertförfrågan: Riva vägg mellan kök och vardagsrum, Svartbäcksgatan 18');
    expect(card.pill).toEqual({ text: 'Offertutkast klart', tone: 'green' });
    expect(card.heading).toBe('Ny offertförfrågan från Karin Svensson');
    expect(text).toContain('"Hej! Vi vill riva väggen');
    expect(text).toContain('Karin Svensson · via webbformulär · idag 09:12');
    expect(text).toContain('Kund: Karin Svensson\nAdress: Svartbäcksgatan 18\nUppdrag: Riva vägg mellan kök och vardagsrum');
    expect(text).toContain('Rivning av vägg, 12 h: 7 800 kr');
    expect(text).toContain('Summa exkl. moms: 18 900 kr');
    expect(text).not.toContain('Målning');
    expect(text).toContain('Att kontrollera: Är väggen bärande?');
    expect(card.button).toEqual({ label: 'Granska och skicka offerten', url: 'https://app.estim.se/inkorg?konversation=t1' });
    expect(card.buttonNote).toBe('Inget skickas till kunden utan ditt godkännande.');
    expect(card.footer[0]).toBe('Du får det här mejlet eftersom du är ägare i Hjo Installation i estim.');
    expect(html).toContain('href="https://app.estim.se/inkorg?konversation=t1"');
  });

  it('says user in the footer for a staff member, and writes a follow-up as a new message', () => {
    const { subject, card } = render(karin({ firstContact: false }), 'användare');
    expect(subject).toBe('Nytt meddelande från Karin Svensson');
    expect(card.heading).toBe('Nytt meddelande från Karin Svensson');
    expect(card.footer[0]).toContain('du är användare i');
  });

  it('shows the draft text when there is no quote', () => {
    const { text, card } = render(karin({ quote: null, check: null }));
    expect(text).toContain('Utkast:\n"Hej Karin! Tack för din förfrågan."');
    expect(card.button.label).toBe('Granska och skicka svaret');
    expect(card.pill).toEqual({ text: 'Svarsutkast klart', tone: 'green' });
  });

  it('shows the estim icon beside the wordmark, both from the app', () => {
    const { html } = render(karin());
    expect(html).toMatch(/<img src="https:\/\/app\.estim\.se\/email\/icon\.png" alt="" width="32" height="32"[^>]*>[\s\S]*<img src="https:\/\/app\.estim\.se\/email\/wordmark\.png" alt="estim"/);
  });

  it('builds the no-draft notice with the request and a button to the conversation', () => {
    const { subject, text, card } = render(karin({ kind: 'no_draft', quote: null }));
    expect(subject).toBe('Ny offertförfrågan: Riva vägg mellan kök och vardagsrum, Svartbäcksgatan 18 – inget utkast');
    expect(card.pill?.text).toBe('Inget utkast');
    expect(text).toContain('estim kunde inte ta fram ett svarsutkast automatiskt');
    expect(text).toContain('"Hej! Vi vill riva väggen');
    expect(card.button.label).toBe('Öppna konversationen');
  });

  it('keeps links in the message under a warning, showing their full address, and escapes HTML', () => {
    const { html, text, card } = render(karin({ message: { text: 'Ritningar <b>här</b>: https://drive.example/d/1?a=1&b=2. Mvh', at: NOW }, customerName: 'Eva <script>' }));
    const warning = 'Meddelandet innehåller en länk. Öppna den bara om du känner igen och litar på avsändaren.';
    expect(card.sections[0]).toEqual({ kind: 'warning', text: warning });
    expect(text).toContain(`OBS: ${warning}`);
    expect(html).toContain('<a href="https://drive.example/d/1?a=1&amp;b=2" style="color:#2B2539;text-decoration:underline;word-break:break-all;">https://drive.example/d/1?a=1&amp;b=2</a>. Mvh');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;b&gt;här&lt;/b&gt;');
  });

  it('shows no warning without a link, and keeps links out of the short customer fields', () => {
    const { card, text } = render(karin({ job: 'Se www.evil.example nu', message: { text: 'Mejla mig på karin@gmail.com', at: NOW } }));
    expect(card.sections.some(s => s.kind === 'warning')).toBe(false);
    expect(text).toContain('Uppdrag: Se [länk] nu');
  });

  it('never cuts a long message in the middle of a link', () => {
    const long = `${'ord '.repeat(97)}https://drive.example/mapp/ritning-123 slut`;
    const { text } = render(karin({ message: { text: long, at: NOW } }));
    expect(text).not.toContain('https://drive');
    expect(text).toContain('ord ord…"');
  });

  it('carries no customer content for an unverified sender or a sender to approve', () => {
    for (const kind of ['unverified', 'approve'] as const) {
      const { subject, html, text } = render(karin({ kind }));
      for (const secret of ['Karin', 'Svartbäcksgatan', 'Riva vägg', 'väggen', '7 800']) {
        expect(`${subject}${html}${text}`).not.toContain(secret);
      }
    }
    expect(render(karin({ kind: 'unverified' })).text).toContain('avsändaren kunde inte verifieras');
    expect(render(karin({ kind: 'approve' })).subject).toBe('Ny avsändare att godkänna i estim');
  });
});
