import { describe, expect, it } from 'vitest';
import {
  GIVE_UP_MS, SETTLE_MS, decideConversation, decideThread, isNoticeKind, kr, noticeMail, questionRound, reviewOf, storedKind, whenText, withoutLinks,
  type NoticeContent, type ThreadFacts,
} from '@/lib/inbox-notify';
import { inboxNotifyEnabled } from '@/lib/inbox-notify-flag.server';
import { NOTE_ICON, cardMailHtml, cardMailText } from '@/lib/email-card';
import { calc, type Quote } from '@/lib/quote';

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
    expect(section.pay).toEqual(['Kunden betalar inkl. moms', '1 625 kr']);
    const withOptions = render(karin({ quote: { ...quote, addOn: true } })).card.sections.find(s => s.kind === 'lines');
    if (withOptions?.kind !== 'lines') throw new Error('Missing quote items');
    expect(withOptions.lines).toHaveLength(14);
    expect(withOptions.total).toEqual(['Summa exkl. moms', '1 800 kr']);
    expect(withOptions.pay).toEqual(['Kunden betalar inkl. moms', '2 250 kr']);
  });

  describe('totals: the same numbers as the quote panel', () => {
    const work = (q: number, p: number) => ({ t: 'Rivning av vägg', typ: 'arbete', q, u: 'h', p, rot: true });
    const material = { t: 'Bortforsling och deponi', typ: 'material', q: 1, u: 'st', p: 2900, rot: false };
    /** What the quote panel shows for the same stored quote. */
    const panel = (quote: NonNullable<NoticeContent['quote']>) =>
      calc({ nr: '1', owners: quote.owners ?? 1, addOn: quote.addOn, prisform: 'fast', lines: quote.lines as Quote['lines'] });
    const totals = (quote: NonNullable<NoticeContent['quote']>) => {
      const r = render(karin({ quote }));
      const section = r.card.sections.find(s => s.kind === 'lines');
      if (section?.kind !== 'lines') throw new Error('Missing quote items');
      return { ...r, section };
    };

    it('with ROT: keeps the sum excl. VAT and adds what the customer pays after ROT', () => {
      const quote = { addOn: false, owners: 1, lines: [work(12, 650), material] };
      const { section, text, html, card } = totals(quote);
      // 7 800 work + 2 900 material = 10 700; incl. VAT 13 375; ROT 30 % of 9 750 = 2 925.
      expect(section.total).toEqual(['Summa exkl. moms', '10 700 kr']);
      expect(section.pay).toEqual(['Kunden betalar inkl. moms efter ROT', '10 450 kr']);
      expect(section.pay?.[1]).toBe(kr(panel(quote).betala));
      expect(panel(quote).av).toBe(2925);
      expect(text).toContain('Summa exkl. moms: 10 700 kr\nKunden betalar inkl. moms efter ROT: 10 450 kr');
      expect(html).toMatch(/Summa exkl\. moms<\/td>[\s\S]*?10 700 kr<\/td>[\s\S]*?Kunden betalar inkl\. moms efter ROT<\/td>[\s\S]*?10 450 kr<\/td>/);
      expect(card.preheader).toBe('Utkast klart: 10 700 kr exkl. moms. Kunden betalar 10 450 kr inkl. moms efter ROT.');
    });

    it('without ROT: the customer pays the sum incl. VAT', () => {
      const quote = { addOn: false, owners: 1, lines: [{ ...work(12, 650), rot: false }, material] };
      const { section, text, card } = totals(quote);
      expect(section.total).toEqual(['Summa exkl. moms', '10 700 kr']);
      expect(section.pay).toEqual(['Kunden betalar inkl. moms', '13 375 kr']);
      expect(section.pay?.[1]).toBe(kr(panel(quote).betala));
      expect(text).not.toContain('efter ROT');
      expect(card.preheader).toBe('Utkast klart: 10 700 kr exkl. moms. Kunden betalar 13 375 kr inkl. moms.');
    });

    it('with 0 kr work: no ROT is deducted or mentioned', () => {
      const quote = { addOn: false, owners: 1, lines: [work(4, 0), material] };
      const { section, text, card } = totals(quote);
      expect(panel(quote).av).toBe(0);
      expect(section.total).toEqual(['Summa exkl. moms', '2 900 kr']);
      expect(section.pay).toEqual(['Kunden betalar inkl. moms', '3 625 kr']);
      expect(text).toContain('Rivning av vägg, 4 h: 0 kr');
      expect(text).not.toContain('efter ROT');
      expect(card.preheader).toBe('Utkast klart: 2 900 kr exkl. moms. Kunden betalar 3 625 kr inkl. moms.');
    });

    it('caps ROT per owner like the panel, and counts a chosen option', () => {
      const big = [work(200, 1000)]; // 250 000 incl. VAT; 30 % = 75 000, ceiling 50 000 per owner
      expect(totals({ addOn: false, owners: 1, lines: big }).section.pay).toEqual(['Kunden betalar inkl. moms efter ROT', '200 000 kr']);
      expect(totals({ addOn: false, lines: big }).section.pay?.[1]).toBe('200 000 kr');
      expect(totals({ addOn: false, owners: 2, lines: big }).section.pay).toEqual(['Kunden betalar inkl. moms efter ROT', '175 000 kr']);
      const option = { t: 'Tillval: målning', typ: 'arbete', q: 2, u: 'h', p: 500, rot: true, opt: true };
      for (const addOn of [false, true]) {
        const quote = { addOn, owners: 1, lines: [work(12, 650), material, option] };
        const { section } = totals(quote);
        expect(section.total?.[1]).toBe(kr(panel(quote).exkl));
        expect(section.pay?.[1]).toBe(kr(panel(quote).betala));
      }
      expect(totals({ addOn: true, owners: 1, lines: [work(12, 650), material, option] }).section.pay?.[1]).toBe('11 325 kr');
    });

    it('carries no PDF or other attachment', () => {
      const mail = noticeMail(karin(), ctx);
      expect(Object.keys(mail).sort()).toEqual(['card', 'subject']);
      expect(render(karin()).html).not.toMatch(/\.pdf/i);
    });
  });

  it('marks "Att kontrollera" with a red circle and a white exclamation mark, as inline HTML only', () => {
    const { html, text } = render(karin());
    expect(html).toContain(`${NOTE_ICON}<b>Att kontrollera:</b> Är väggen bärande?`);
    expect(NOTE_ICON).toMatch(/^<span aria-hidden="true" style="[^"]*border-radius:50%;background-color:#C0594A;[^"]*color:#FFFFFF;[^"]*">!<\/span>$/);
    expect(NOTE_ICON).not.toMatch(/<svg|<img|url\(/i);
    expect(html.split(NOTE_ICON)).toHaveLength(2);
    // Plain text is unchanged: the title and the text, no icon character.
    expect(text).toContain('\n\nAtt kontrollera: Är väggen bärande?\n\n');
    expect(render(karin({ check: null })).html).not.toContain(NOTE_ICON);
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
    expect(text).toContain('Summa exkl. moms: 18 900 kr\nKunden betalar inkl. moms: 23 625 kr');
    expect(card.preheader).toBe('Utkast klart: 18 900 kr exkl. moms. Kunden betalar 23 625 kr inkl. moms.');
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
    expect(card.button?.label).toBe('Granska och skicka svaret');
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
    expect(card.button?.label).toBe('Öppna konversationen');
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

describe('price gap notice (PRICE_GAP_BOX)', () => {
  const gap = (over: Partial<ThreadFacts> = {}) => facts({ draftText: '', priceGap: ['Installation av vägguttag'], ...over });

  it('is chosen only when the AI job is done, the draft is empty and names are given', () => {
    expect(decideThread(gap(), NOW)).toBe('price_gap');
    expect(decideThread(gap({ priceGap: [] }), NOW)).toBe('no_draft');
    expect(decideThread(gap({ priceGap: undefined }), NOW)).toBe('no_draft');
    expect(decideThread(gap({ draftText: 'Hej!' }), NOW)).toBe('draft');
    expect(decideThread(gap({ job: { state: 'failed', updatedAt: NOW - 2 * 60_000 } }), NOW)).toBe('no_draft');
  });

  it('waits for the AI: nothing while the job runs or has just finished, and no price notice when giving up', () => {
    expect(decideThread(gap({ job: { state: 'running', updatedAt: NOW } }), NOW)).toBeNull();
    expect(decideThread(gap({ job: { state: 'done', updatedAt: NOW - SETTLE_MS + 1 } }), NOW)).toBeNull();
    expect(decideThread(gap({ newestAt: NOW - GIVE_UP_MS, job: { state: 'running', updatedAt: NOW } }), NOW)).toBe('no_draft');
  });

  it('keeps sender review, an earlier notice and an answer ahead of it', () => {
    expect(decideThread(gap({ review: 'unverified' }), NOW)).toBe('unverified');
    expect(decideThread(gap({ review: 'approve' }), NOW)).toBe('approve');
    expect(decideThread(gap({ notifiedSince: true }), NOW)).toBe('covered');
    expect(decideThread(gap({ answeredSince: true }), NOW)).toBe('answered');
  });

  it('is stored as no_draft, every other kind as itself', () => {
    expect(storedKind('price_gap')).toBe('no_draft');
    for (const k of ['draft', 'no_draft', 'unverified', 'approve', 'covered', 'answered'] as const) expect(storedKind(k)).toBe(k);
  });

  it('builds the mail in the quote template: request, customer, the items without price and the button', () => {
    const { subject, text, card } = render(karin({ kind: 'price_gap', quote: null, draftText: '', missing: [
      { name: 'Installation av vägguttag', quantity: 4, unit: 'st' }, { name: 'Dragning av kabel', quantity: 0, unit: 'm' },
    ] }));
    expect(subject).toBe('estim efterfrågar ett pris för att kunna svara Karin');
    expect(card.heading).toBe('Lägg till pris så att estim kan skriva klart svaret');
    expect(card.intro).toEqual(['estim har läst Karins förfrågan, men följande arbeten saknar pris i din prislista. Lägg till priserna i estim så att svaret kan skrivas klart.']);
    expect(card.sections.at(-1)).toEqual({ kind: 'lines', label: 'Pris saknas', lines: [['Installation av vägguttag', '4 st'], ['Dragning av kabel', '']] });
    expect(text).toContain('Kund: Karin Svensson');
    expect(text).toContain('Adress: Svartbäcksgatan 18');
    expect(text).toContain('"Hej! Vi vill riva väggen');
    expect(card.button).toEqual({ label: 'Lägg till pris', url: `${ctx.threadUrl}&pris=1` });
    expect(card.buttonNote).toBe('Inget svar skickas till kunden förrän du har lagt till priset och godkänt svaret.');
    expect(text).not.toContain('Granska och skicka');
  });

  it('writes one item in the singular, a name ending in s without a second s, and "en kund" without a name', () => {
    const one = [{ name: 'Byte av elcentral', quantity: 1, unit: 'st' }];
    const anders = render(karin({ kind: 'price_gap', customerName: 'Anders Ek', missing: one }));
    expect(anders.subject).toBe('estim efterfrågar ett pris för att kunna svara Anders');
    expect(anders.card.intro[0]).toBe('estim har läst Anders förfrågan, men följande arbete saknar pris i din prislista. Lägg till priset i estim så att svaret kan skrivas klart.');
    const nobody = render(karin({ kind: 'price_gap', customerName: null, missing: one }));
    expect(nobody.subject).toBe('estim efterfrågar ett pris för att kunna svara en kund');
    expect(nobody.card.intro[0]).toContain('estim har läst en förfrågan, men');
  });

  it('removes links from item names', () => {
    const { text } = render(karin({ kind: 'price_gap', missing: [{ name: 'Se www.evil.example/pris', quantity: 1, unit: 'st' }] }));
    expect(text).toContain('Se [länk]');
  });
});

describe('price choice notice (QUOTE_KEEP_EDITS)', () => {
  const choice = (over: Partial<ThreadFacts> = {}) => facts({ draftText: '', priceChoice: ['Golvvärme'], ...over });
  const golv = { name: 'Golvvärme', hand: { quantity: 1, unit: 'st', price: 900, sum: 900 }, list: { hours: 2, rate: 500, material: 250, sum: 1250 } };

  it('is chosen only when the AI job is done, the draft is empty and names are given; a missing price comes first', () => {
    expect(decideThread(choice(), NOW)).toBe('price_choice');
    expect(decideThread(choice({ priceChoice: [] }), NOW)).toBe('no_draft');
    expect(decideThread(choice({ priceChoice: undefined }), NOW)).toBe('no_draft');
    expect(decideThread(choice({ draftText: 'Hej!' }), NOW)).toBe('draft');
    expect(decideThread(choice({ job: { state: 'failed', updatedAt: NOW - 2 * 60_000 } }), NOW)).toBe('no_draft');
    expect(decideThread(choice({ priceGap: ['Dimmer'] }), NOW)).toBe('price_gap');
    expect(decideThread(choice({ review: 'unverified' }), NOW)).toBe('unverified');
    expect(decideThread(choice({ answeredSince: true }), NOW)).toBe('answered');
    expect(decideThread(choice({ job: { state: 'running', updatedAt: NOW } }), NOW)).toBeNull();
  });

  it('is stored as no_draft', () => {
    expect(storedKind('price_choice')).toBe('no_draft');
  });

  it('builds the mail like the missing-price notice, with the two prices that clash per item', () => {
    const { subject, text, card } = render(karin({ kind: 'price_choice', quote: null, draftText: '', choices: [golv] }));
    expect(subject).toBe('estim behöver veta vilket pris som gäller för att kunna svara Karin');
    expect(card.pill).toEqual({ text: 'Välj pris', tone: 'amber' });
    expect(card.heading).toBe('Välj pris så att estim kan skriva klart svaret');
    expect(card.intro).toEqual(['estim har läst Karins förfrågan, men följande arbete har både ett pris som du har satt i offerten och ett pris i din prislista. Välj i estim vilket som ska gälla.']);
    expect(card.sections.at(-1)).toEqual({ kind: 'lines', label: 'Golvvärme', lines: [
      ['Ditt pris (1 st x 900 kr)', '900 kr'], ['Prislistan (2 tim x 500 kr + material 250 kr)', '1 250 kr'],
    ] });
    expect(text).toContain('Kund: Karin Svensson');
    expect(card.button).toEqual({ label: 'Välj pris', url: ctx.threadUrl });
    expect(card.buttonNote).toBe('Priser exkl. moms. Inget svar skickas till kunden förrän du har valt pris och godkänt svaret.');
    expect(text).not.toContain('Granska och skicka');
  });

  it('writes several items in the plural and removes links from item names', () => {
    const { card, text } = render(karin({ kind: 'price_choice', choices: [golv, { ...golv, name: 'Se www.evil.example/pris' }] }));
    expect(card.intro[0]).toContain('följande arbeten har både');
    expect(text).toContain('Se [länk]');
  });
});


describe('no reply needed (THANKS_NO_REPLY)', () => {
  const thanked = (over: Partial<ThreadFacts> = {}) => facts({ draftText: '', thanksOnly: true, ...over });

  it('is chosen only when the AI job is done and the draft is empty', () => {
    expect(decideThread(thanked(), NOW)).toBe('no_reply_needed');
    expect(decideThread(thanked({ thanksOnly: false }), NOW)).toBe('no_draft');
    expect(decideThread(thanked({ thanksOnly: undefined }), NOW)).toBe('no_draft');
    expect(decideThread(thanked({ draftText: 'Hej!' }), NOW)).toBe('draft');
    expect(decideThread(thanked({ job: { state: 'failed', updatedAt: NOW - 2 * 60_000 } }), NOW)).toBe('no_draft');
  });

  it('waits for the AI, and gives the no-draft notice when giving up on a running job', () => {
    expect(decideThread(thanked({ job: { state: 'running', updatedAt: NOW } }), NOW)).toBeNull();
    expect(decideThread(thanked({ job: { state: 'done', updatedAt: NOW - SETTLE_MS + 1 } }), NOW)).toBeNull();
    expect(decideThread(thanked({ newestAt: NOW - GIVE_UP_MS, job: { state: 'running', updatedAt: NOW } }), NOW)).toBe('no_draft');
  });

  it('keeps sender review, an earlier notice, an answer and the price boxes ahead of it', () => {
    expect(decideThread(thanked({ review: 'unverified' }), NOW)).toBe('unverified');
    expect(decideThread(thanked({ review: 'approve' }), NOW)).toBe('approve');
    expect(decideThread(thanked({ notifiedSince: true }), NOW)).toBe('covered');
    expect(decideThread(thanked({ answeredSince: true }), NOW)).toBe('answered');
    expect(decideThread(thanked({ priceGap: ['Golvvärme'] }), NOW)).toBe('price_gap');
    expect(decideThread(thanked({ priceChoice: ['Golvvärme'] }), NOW)).toBe('price_choice');
  });

  it('sends no mail and is stored as answered, which the table knows', () => {
    expect(isNoticeKind('no_reply_needed')).toBe(false);
    expect(storedKind('no_reply_needed')).toBe('answered');
  });
});

describe('case choice notice (CASES)', () => {
  const choice = (over: Partial<ThreadFacts> = {}) => facts({ draftText: '', caseChoice: true, ...over });

  it('is chosen only when the AI job is done, the draft is empty and caseChoice is true', () => {
    expect(decideThread(choice(), NOW)).toBe('case_choice');
    expect(decideThread(choice({ caseChoice: false }), NOW)).toBe('no_draft');
    expect(decideThread(choice({ caseChoice: undefined }), NOW)).toBe('no_draft');
    expect(decideThread(choice({ draftText: 'Hej!' }), NOW)).toBe('draft');
    expect(decideThread(choice({ job: { state: 'failed', updatedAt: NOW - 2 * 60_000 } }), NOW)).toBe('no_draft');
  });

  it('waits for the AI, and gives no_draft when giving up on a running job', () => {
    expect(decideThread(choice({ job: { state: 'running', updatedAt: NOW } }), NOW)).toBeNull();
    expect(decideThread(choice({ job: { state: 'done', updatedAt: NOW - SETTLE_MS + 1 } }), NOW)).toBeNull();
    expect(decideThread(choice({ newestAt: NOW - GIVE_UP_MS, job: { state: 'running', updatedAt: NOW } }), NOW)).toBe('no_draft');
  });

  it('keeps sender review, covered and answered ahead of it, and comes ahead of price boxes and thanksOnly', () => {
    expect(decideThread(choice({ review: 'unverified' }), NOW)).toBe('unverified');
    expect(decideThread(choice({ review: 'approve' }), NOW)).toBe('approve');
    expect(decideThread(choice({ notifiedSince: true }), NOW)).toBe('covered');
    expect(decideThread(choice({ answeredSince: true }), NOW)).toBe('answered');
    expect(decideThread(choice({ priceGap: ['Dimmer'] }), NOW)).toBe('case_choice');
    expect(decideThread(choice({ priceChoice: ['Golvvärme'] }), NOW)).toBe('case_choice');
    expect(decideThread(choice({ thanksOnly: true }), NOW)).toBe('case_choice');
  });

  it('is a notice kind stored as no_draft', () => {
    expect(isNoticeKind('case_choice')).toBe(true);
    expect(storedKind('case_choice')).toBe('no_draft');
  });

  it('builds HTML and plain-text mail with the three choices, parent quote number, request and button', () => {
    const { subject, html, text, card } = render(karin({
      kind: 'case_choice', quote: null, draftText: '', parentQuoteNr: '1004',
    }));
    expect(subject).toBe('Välj hur ett nytt jobb ska hanteras för Karin');
    expect(card.pill).toEqual({ text: 'Nytt jobb', tone: 'amber' });
    expect(card.heading).toBe('Välj hur det nya jobbet ska hanteras');
    expect(card.intro).toEqual([
      'Kunden nämner ett nytt jobb medan offert #1004 fortfarande är obesvarad. Välj i estim: Lägg i samma offert, Eget ärende eller Fråga kunden.',
    ]);
    expect(card.button).toEqual({ label: 'Öppna och välj', url: ctx.threadUrl });
    expect(card.buttonNote).toBe('Inget svar skickas till kunden förrän du har valt och godkänt svaret.');
    expect(text).toContain('offert #1004');
    expect(text).toContain('Lägg i samma offert, Eget ärende eller Fråga kunden.');
    expect(text).toContain('Kund: Karin Svensson');
    expect(text).toContain('"Hej! Vi vill riva väggen');
    expect(text).toContain(`Öppna och välj: ${ctx.threadUrl}`);
    expect(html).toContain('Lägg i samma offert, Eget ärende eller Fråga kunden.');
    expect(html).toContain(`href="${ctx.threadUrl}"`);
    expect(text).not.toContain('Granska och skicka');
  });

  it('handles missing parent quote number, missing customer name and links in fields', () => {
    const bare = render(karin({ kind: 'case_choice', customerName: null, parentQuoteNr: null }));
    expect(bare.subject).toBe('Välj hur ett nytt jobb ska hanteras för en kund');
    expect(bare.card.intro[0]).toContain('medan en tidigare offert fortfarande är obesvarad');
    const linked = render(karin({ kind: 'case_choice', parentQuoteNr: 'https://evil.example/1004' }));
    expect(linked.text).toContain('offert #[länk]');
    expect(linked.text).not.toContain('evil.example');
  });
});

describe('decideConversation (CASES)', () => {
  const item = (id: string, over: Partial<ThreadFacts> = {}) => ({ id, facts: facts(over), data: id });

  it('prefers an active notice (draft, case_choice, price boxes) over a non-drafting sibling no_draft', () => {
    const d1 = decideConversation([item('t1', { draftText: '' }), item('t2', { draftText: 'Hej!' })], NOW);
    expect(d1).toEqual({ winner: expect.objectContaining({ id: 't2' }), outcome: 'draft' });

    const d2 = decideConversation([item('t1', { draftText: '' }), item('t2', { draftText: '', caseChoice: true })], NOW);
    expect(d2).toEqual({ winner: expect.objectContaining({ id: 't2' }), outcome: 'case_choice' });

    const d3 = decideConversation([item('t1', { draftText: 'Gammalt utkast' }), item('t2', { draftText: '', caseChoice: true })], NOW);
    expect(d3).toEqual({ winner: expect.objectContaining({ id: 't2' }), outcome: 'case_choice' });

    const d4 = decideConversation([item('t1', { draftText: 'Gammalt utkast' }), item('t2', { draftText: '', priceGap: ['Dimmer'] })], NOW);
    expect(d4).toEqual({ winner: expect.objectContaining({ id: 't2' }), outcome: 'price_gap' });
  });

  it('keeps unverified and approve ahead of every content notice', () => {
    const d = decideConversation([
      item('t1', { draftText: '', caseChoice: true }),
      item('t2', { review: 'unverified' }),
    ], NOW);
    expect(d).toEqual({ winner: expect.objectContaining({ id: 't2' }), outcome: 'unverified' });
  });

  it('breaks ties by the newest customer message', () => {
    const d = decideConversation([
      item('t1', { newestAt: NOW - 5 * 60_000 }),
      item('t2', { newestAt: NOW - 2 * 60_000 }),
    ], NOW);
    expect(d).toEqual({ winner: expect.objectContaining({ id: 't2' }), outcome: 'draft' });
  });

  it('waits while any pending case in the conversation is still running or settling', () => {
    expect(decideConversation([
      item('t1', { draftText: '' }),
      item('t2', { job: { state: 'running', updatedAt: NOW - 10_000 }, newestAt: NOW - 60_000 }),
    ], NOW)).toBeNull();
  });

  it('returns answered or covered immediately without waiting for running jobs', () => {
    const d = decideConversation([
      item('t1', { answeredSince: true }),
      item('t2', { answeredSince: true, job: { state: 'running', updatedAt: NOW }, newestAt: NOW - 30_000 }),
    ], NOW);
    expect(d?.outcome).toBe('answered');
  });

  it('prefers no_draft over no_reply_needed and returns no_reply_needed only when all cases need none', () => {
    const mixed = decideConversation([
      item('t1', { draftText: '' }),
      item('t2', { draftText: '', thanksOnly: true }),
    ], NOW);
    expect(mixed).toEqual({ winner: expect.objectContaining({ id: 't1' }), outcome: 'no_draft' });
    const allThanks = decideConversation([
      item('t1', { draftText: '', thanksOnly: true, newestAt: NOW - 4 * 60_000 }),
      item('t2', { draftText: '', thanksOnly: true, newestAt: NOW - 2 * 60_000 }),
    ], NOW);
    expect(allThanks).toEqual({ winner: expect.objectContaining({ id: 't2' }), outcome: 'no_reply_needed' });
  });
});

describe('question round notice (QUESTION_NOTICE, plan item 5)', () => {
  const ASK = 'Hej Karin! Tack för din förfrågan. För att kunna räkna på det behöver vi veta lite mer: är väggen bärande, och hur lång är den?';
  const open = { question_list: { items: [
    { id: 'q1', text: 'Är väggen bärande?', status: 'stalld', asked: 1, asked_at: null, evidence: null, likely: false },
    { id: 'q2', text: 'Hur lång är väggen?', status: 'oppen', asked: 0, asked_at: null, evidence: null, likely: false },
  ] } };
  const done = { question_list: { items: open.question_list.items.map(q => ({ ...q, status: 'besvarad', evidence: 'ja' })) } };

  it('is a question round while the list has something left and the draft carries no amount', () => {
    expect(questionRound(open, ASK)).toBe(true);
    expect(questionRound(done, ASK)).toBe(false);
    expect(questionRound(open, 'Hej! Priset blir 12 500 kr.')).toBe(false);
    expect(questionRound(open, '  ')).toBe(false);
    expect(questionRound(null, ASK)).toBe(false);
  });

  it('without a saved list it needs follow-up questions and a draft that asks', () => {
    expect(questionRound({ follow_up_questions: ['Är väggen bärande?'] }, ASK)).toBe(true);
    expect(questionRound({ follow_up_questions: ['Är väggen bärande?'] }, 'Tack, vi återkommer.')).toBe(false);
    expect(questionRound({ follow_up_questions: [] }, ASK)).toBe(false);
  });

  it('a draft waiting for a person says "Frågor till kunden" and "Granska frågorna", with no quote lines or total', () => {
    const { subject, html, text, card } = render(karin({ questions: 'manual', draftText: ASK }));
    expect(subject).toBe('Ny förfrågan: Riva vägg mellan kök och vardagsrum, Svartbäcksgatan 18');
    expect(card.pill?.text).toBe('Frågor till kunden');
    expect(card.heading).toBe('Ny förfrågan från Karin Svensson');
    expect(card.button?.label).toBe('Granska frågorna');
    expect(text).toContain('är väggen bärande');
    for (const out of [html, text]) {
      expect(out).not.toContain('Offertutkast klart');
      expect(out).not.toContain('skicka offerten');
      expect(out).not.toContain('Summa exkl. moms');
      expect(out).not.toContain('Rivning av vägg');
    }
  });

  it('a reply the AI sends itself says so and offers no review button', () => {
    const { card, text } = render(karin({ questions: 'auto', draftText: ASK }));
    expect(card.intro[0]).toContain('ställer frågorna till kunden');
    expect(card.button?.label).toBe('Öppna konversationen');
    expect(text).not.toContain('Granska frågorna');
  });

  it('without the field the draft notice is today\'s', () => {
    expect(render(karin()).card.pill?.text).toBe('Offertutkast klart');
  });
});

describe('price notice order (PRICE_NOTICE_FIRST, plan item 20)', () => {
  const gap = (over: Partial<NoticeContent> = {}) => karin({ kind: 'price_gap', firstContact: false, missing: [{ name: 'Installation av laddbox', quantity: 1, unit: 'st' }], ...over });

  it('puts the missing prices and the button before the customer\'s message, in HTML and text alike', () => {
    for (const out of [render(gap({ priceFirst: true })).html, render(gap({ priceFirst: true })).text]) {
      const item = out.indexOf('Installation av laddbox'), button = out.indexOf('Lägg till pris'), message = out.indexOf('riva väggen');
      expect(item).toBeGreaterThan(-1);
      expect(item).toBeLessThan(message);
      expect(button).toBeLessThan(message);
    }
  });

  it('keeps today\'s order without the field', () => {
    for (const out of [render(gap()).html, render(gap()).text]) expect(out.indexOf('riva väggen')).toBeLessThan(out.indexOf('Installation av laddbox'));
  });
});
