import { describe, expect, it } from 'vitest';
import { renderQuoteCardEmailHtml, type QuoteEmailCardSnapshot } from '../../supabase/functions/_shared/quote-email-card';
import { htmlToText, mailText, stripQuoted, trimEmailReply, quoteMatchesKnownText, decodeReplyEntities, replyHtmlToText, quoteTrimMode, receivedReplyText, isForwardSubject } from '@/lib/mail-quote';

const MAX = 8000;
const OLD = 'Hej Anna!\nVi kan komma på tisdag.\nMvh Bygg AB';
const quoted = OLD.split('\n').map((l) => `> ${l}`).join('\n');

describe('received mail: what already worked stays the same', () => {
  it('cuts the English attribution, the "På <datum> skrev" line and ">" lines', () => {
    expect(stripQuoted('Ja, tisdag funkar.\n\nOn Mon, 1 Jan 2026 Anna <a@b.se> wrote:\n> Kan ni komma?')).toBe('Ja, tisdag funkar.');
    expect(stripQuoted('Tack!\nPå mån 1 jan 2026 skrev Anna:\nHej')).toBe('Tack!');
    expect(stripQuoted(`Tack!\n${quoted}`)).toBe('Tack!');
  });

  it('cuts at the separators and at a "Från:"/"From:" header', () => {
    expect(stripQuoted(`Tisdag passar bra!\n--- Ursprungligt meddelande ---\n${OLD}`)).toBe('Tisdag passar bra!');
    expect(stripQuoted(`Fine.\n-----Original Message-----\n${OLD}`)).toBe('Fine.');
    expect(mailText('<p>Hej!</p><p>Från: Anna</p><p>gammalt</p>', MAX)).toBe('Hej!');
    expect(stripQuoted(`OK\nFrom: Anna <a@b.se>\nSent: yesterday\n\n${OLD}`)).toBe('OK');
  });

  it('keeps the whole text when cutting would leave nothing', () => {
    const forward = 'Från: Anna Andersson\nSkickat: igår\nÄmne: Offert\n\nVi vill renovera badrummet.';
    expect(stripQuoted(forward)).toBe('');
    expect(mailText(forward, MAX)).toBe(forward);
    expect(mailText('> bara citat', MAX)).toBe('> bara citat');
    expect(mailText('', MAX)).toBe('');
    expect(mailText('x'.repeat(9000), MAX)).toHaveLength(MAX);
  });

  it('turns HTML into plain text without tags or scripts', () => {
    expect(htmlToText('<p>Hej&nbsp;<b>Anna</b></p><script>alert(1)</script><p>Tack</p>')).toBe('Hej Anna\nTack');
  });
});

describe('received mail: "On … wrote:" needs a date or time', () => {
  it.each([
    'On Mon, 1 Jan 2026 Anna <a@b.se> wrote:',
    'On Fri, 11 Dec 2026 at 10:29 Bygg AB <info@bygg.example> wrote:',
    'On 11 Dec 2026, at 10:29, Bygg AB wrote:',
  ])('cuts at: %s', (line) => {
    expect(stripQuoted(`Tuesday works.\n\n${line}\n${quoted}`)).toBe('Tuesday works.');
  });
});

describe('received mail: Swedish attribution lines from mail programs are cut', () => {
  it('Gmail in Swedish, plain text', () => {
    const mail = `Det låter bra, vi tar tisdag.\n\nDen tors 10 dec. 2026 kl 13:39 skrev Bygg AB <info@bygg.example>:\n\n${quoted}`;
    expect(stripQuoted(mail)).toBe('Det låter bra, vi tar tisdag.');
  });

  it('Gmail in Swedish, HTML with the quote in a blockquote', () => {
    const html =
      '<div dir="ltr">Det låter bra, vi tar tisdag.</div><br>' +
      '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">Den tors 10 dec. 2026 kl 13:39 skrev Bygg AB &lt;<a href="mailto:info@bygg.example">info@bygg.example</a>&gt;:<br></div>' +
      '<blockquote class="gmail_quote"><div>Hej Anna!</div><div>Vi kan komma på tisdag.</div></blockquote></div>';
    expect(mailText(html, MAX)).toBe('Det låter bra, vi tar tisdag.');
  });

  it('Gmail in Swedish when the plain-text line was wrapped inside the address', () => {
    const mail = `Ja tack.\n\nDen tors 10 dec. 2026 kl 13:39 skrev Bygg och Renovering i Uppsala AB <\ninfo@bygg.example>:\n\n${quoted}`;
    expect(stripQuoted(mail)).toBe('Ja tack.');
    expect(mailText(mail, MAX)).toBe('Ja tack.');
  });

  it('Gmail in Swedish when the plain-text line was wrapped before the address', () => {
    const mail = `Ja tack.\n\nDen tors 10 dec. 2026 kl 13:39 skrev Bygg och Renovering i Uppsala AB\n<info@bygg.example>:\n\n${quoted}`;
    expect(stripQuoted(mail)).toBe('Ja tack.');
    expect(mailText(mail, MAX)).toBe('Ja tack.');
  });

  it('Apple Mail in Swedish (no "Den", "kl." with a dot)', () => {
    const mail = `Tack, det passar.\n\n10 dec. 2026 kl. 13:39 skrev Bygg AB <info@bygg.example>:\n\n${quoted}`;
    expect(stripQuoted(mail)).toBe('Tack, det passar.');
  });

  it('Thunderbird in Swedish (ISO date, comma before "skrev")', () => {
    const mail = `Tack!\n\nDen 2026-12-10 kl. 13:39, skrev Bygg AB:\n${quoted}`;
    expect(stripQuoted(mail)).toBe('Tack!');
  });

  it('keeps the whole mail when the reply is nothing but the quoted history', () => {
    const mail = `Den tors 10 dec. 2026 kl 13:39 skrev Bygg AB:\n\n${quoted}`;
    expect(stripQuoted(mail)).toBe('');
    expect(mailText(mail, MAX)).toBe(mail);
  });
});

describe('received mail: sentences a customer writes are kept', () => {
  it.each([
    'On Monday I wrote: please call me before you come.',
    'On our last visit you wrote: the price includes paint.',
    'På mötet skrev ni att priset var 5 000 kr.',
    'På måndag skrev jag till er, men fick inget svar.',
    'Den 10 dec skrev jag till er om offerten.',
    'Vi skrev på avtalet 10 dec. 2026 kl 13:39.',
    'Den tors 10 dec. 2026 kl 13:39 skrev jag ett mejl till er utan att få svar.',
    'I går kl 13:39 skrev ni: vi kommer på tisdag.',
  ])('%s', (sentence) => {
    const mail = `Hej!\n${sentence}\nKan ni återkomma?\nMvh Anna`;
    expect(stripQuoted(mail)).toBe(mail);
    expect(mailText(mail, MAX)).toBe(mail);
  });

  it('does not join a customer sentence with the next line into an attribution', () => {
    const mail = 'Den tors 10 dec. 2026 kl 13:39 skrev jag till er.\nSvara gärna i dag:\n070-000 00 00';
    expect(stripQuoted(mail)).toBe(mail);
  });
});

// Synthetic client shapes, not proof of unobserved real clients. No network, secrets or database.
describe('reply-trimming engine (reached only behind EMAIL_QUOTE_TRIM)', () => {
  const history = 'Hej Test!\nMålning väggar 12 kvm\n100 kr\nMålning tak\n100 kr';
  const attr = 'Den fre 11 dec. 2026 kl 10:29 skrev Bygg AB &lt;info@bygg.example&gt;:';
  const gmail = (reply: string, old = history, tail = '') =>
    `<div>${reply}</div><div class="gmail_quote"><div class="gmail_attr">${attr}</div><blockquote>${old.replaceAll('\n', '<br>')}</blockquote></div>${tail}`;
  const run = (body: string) => trimEmailReply({ body, threadMatched: true, comparisonTexts: [history] });

  it('keeps manually pasted price lines before the Gmail boundary (RF-G5 shape)', () => {
    const reply = 'RF-G5 Den här delen undrar jag över.<br>Målning väggar 12 kvm<br>100 kr';
    const result = run(gmail(reply));
    expect(result.text).toBe('RF-G5 Den här delen undrar jag över.\nMålning väggar 12 kvm\n100 kr');
    expect(result.rule).toBe('html-marker');
    expect(result.removedChars).toBeGreaterThan(0);
  });

  it('keeps a single added word inside the quoted history', () => {
    const body = gmail('Tack!', history.replace('100 kr', 'Ja 100 kr'));
    expect(run(body).text).toBe(replyHtmlToText(body));
    expect(run(body).rule).toBe('keep:unconfirmed-quote');
  });

  it('compares in order, not by membership in a known-word list', () => {
    expect(quoteMatchesKnownText('B A', ['A B'])).toBe(false);
    expect(quoteMatchesKnownText('A C', ['A B C'])).toBe(true);
    expect(quoteMatchesKnownText('A Ja C', ['A B C'])).toBe(false);
    expect(quoteMatchesKnownText('A B', [])).toBe(false);
  });

  it('keeps forwards even when Gmail markers are present', () => {
    const body = gmail('---------- Forwarded message ---------<br>Skickar vidare');
    expect(run(body).rule).toBe('keep:forward');
    expect(trimEmailReply({ body: gmail('Tack'), isForward: true }).rule).toBe('keep:forward');
  });

  it('keeps new text after the quote, including bottom-posted text', () => {
    expect(run(gmail('Tack!', history, '<div>Men torsdag är bättre.</div>')).rule).toBe('keep:text-after-quote');
    expect(run(`Tack!\n> ${history.replaceAll('\n', '\n> ')}\nMen torsdag är bättre.`).rule).toBe('keep:text-after-quote');
  });

  it('permits only a recognised trailing device signature', () => {
    expect(run(gmail('Tack!', history, '<div>Skickat från min iPhone</div>')).text).toBe('Tack!');
    expect(run(gmail('Tack!', history, '<div>Hälsningar Anna</div>')).rule).toBe('keep:text-after-quote');
  });

  it('keeps empty, device-signature-only and inline-instruction replies', () => {
    for (const reply of ['', 'Skickat från min iPhone', 'Se svar nedan.']) {
      expect(run(gmail(reply)).rule).toBe('keep:empty-or-inline');
    }
  });

  it.each(['På 3 dec skrev ni att priset var 5 000 kr.', 'Från: min synvinkel är priset bra.', 'On Monday we wrote:'])('keeps a customer sentence: %s', body => {
    expect(run(body).text).toBe(body);
    expect(run(body).rule).toBe('keep:no-marker');
  });

  it('requires three distinct header labels, an address and a date', () => {
    const prefix = 'Tack!\nFrån: info@bygg.example\nSkickat: 11 december 2026';
    expect(run(`${prefix}\n${history}`).rule).toBe('keep:no-marker');
    expect(run(`${prefix}\nTill: test@example.com\n${history}`).text).toBe('Tack!');
  });

  it('decodes named, decimal and hexadecimal entities without interpreting encoded markup', () => {
    expect(decodeReplyEntities('Fr&#229;n &Aring; &ouml; &#x1F600; &#xD800;')).toBe('Från Å ö 😀 &#xD800;');
    expect(replyHtmlToText('<div>&lt;kundtext&gt;</div>')).toBe('<kundtext>');
    const body = `<div>Tack!</div><div>Fr&#229;n: info@bygg.example</div><div>Skickat: 11 dec 2026</div><div>Till: test@example.com</div><div>${history.replaceAll('\n', '<br>')}</div>`;
    expect(run(body).text).toBe('Tack!');
  });

  it('keeps an unknown conversation quoting the company mailbox', () => {
    const result = trimEmailReply({ body: gmail('Tack!'), mailbox: 'info@bygg.example', threadMatched: false, comparisonTexts: [history] });
    expect(result.quoteAuthorIsMailbox).toBe(true);
    expect(result.replyToUnknownMail).toBe(true);
    expect(result.rule).toBe('keep:mailbox-context');
    const plain = `Tack!\nDen fre 11 dec. 2026 kl 10:29 skrev Bygg AB <info@bygg.example>:\n${history}`;
    expect(trimEmailReply({ body: plain, mailbox: 'info@bygg.example', comparisonTexts: [history] }).rule).toBe('keep:mailbox-context');
  });

  it('keeps unknown history instead of guessing, also when plain part is supplied', () => {
    expect(trimEmailReply({ body: gmail('Tack!'), bodyPlain: 'Tack!', threadMatched: true }).rule).toBe('keep:unconfirmed-quote');
  });

  it('handles an Outlook header followed by confirmed quoted text', () => {
    const body = `<div>Tack!</div><hr><div id="divRplyFwdMsg">From: info@bygg.example<br>Sent: 11 December 2026<br>To: test@example.com<br>Subject: Quote</div><div>${history.replaceAll('\n', '<br>')}</div>`;
    expect(run(body).text).toBe('Tack!');
  });

  it.each(['yahoo_quoted', 'protonmail_quote'])('handles a synthetic %s wrapper', cls => {
    expect(run(`<div>Tack!</div><div class="${cls}">${history.replaceAll('\n', '<br>')}</div>`).text).toBe('Tack!');
  });

  it('handles a synthetic Apple/Thunderbird cite block conservatively', () => {
    expect(run(`<div>Tack!</div><blockquote type="cite">${history.replaceAll('\n', '<br>')}</blockquote>`).text).toBe('Tack!');
  });

  it('handles strict English and wrapped attribution lines', () => {
    expect(run(`Thanks!\nOn Fri, 11 Dec 2026 at 10:29 Bygg AB wrote:\n${history}`).text).toBe('Thanks!');
    expect(run(`Tack!\nDen fre 11 dec. 2026 kl 10:29 skrev Bygg AB\ninfo@bygg.example:\n${history}`).text).toBe('Tack!');
  });

  it('keeps malformed HTML and excessive nesting', () => {
    expect(run('<div>Tack!</div><div class="gmail_quote"><p>gammalt</div>').rule).toBe('keep:malformed-html');
    expect(run('<div>'.repeat(129) + 'Tack' + '</div>'.repeat(129)).rule).toBe('keep:malformed-html');
  });

  it('does not treat script content as a quote marker', () => {
    const body = `<div>Tack!</div><script><div class="gmail_quote">${history}</div></script>`;
    expect(run(body).text).toBe('Tack!');
    expect(run(body).rule).toBe('keep:no-marker');
  });

  it('applies the 8000-character limit after deciding the cut', () => {
    const result = run(gmail('x'.repeat(8100)));
    expect(result.rule).toBe('html-marker');
    expect(result.text).toBe('x'.repeat(8000));
    expect(trimEmailReply({ body: 'abc', max: -1 }).text).toBe('');
  });
});

describe('EMAIL_QUOTE_TRIM: which text is stored', () => {
  const result = (rule: string, text: string) => ({ text, rule, removedChars: 0, quoteAuthorIsMailbox: false, replyToUnknownMail: false });

  it.each([
    [undefined, 'off'], [null, 'off'], ['', 'off'], ['false', 'off'], ['0', 'off'], ['on', 'off'], ['yes', 'off'],
    ['shadow', 'shadow'], [' Shadow ', 'shadow'], ['true', 'on'], ['TRUE', 'on'], ['1', 'on'],
  ] as const)('flag %s is mode %s', (flag, mode) => {
    expect(quoteTrimMode(flag)).toBe(mode);
  });

  it("off and shadow always store today's text", () => {
    for (const mode of ['off', 'shadow'] as const) {
      expect(receivedReplyText(mode, 'i dag', result('html-marker', 'nytt'))).toBe('i dag');
      expect(receivedReplyText(mode, 'i dag', result('keep:forward', 'hela mejlet'))).toBe('i dag');
    }
  });

  it('on stores a confirmed cut', () => {
    expect(receivedReplyText('on', 'i dag', result('html-marker', 'nytt'))).toBe('nytt');
    expect(receivedReplyText('on', 'i dag', result('text-structure', 'nytt'))).toBe('nytt');
  });

  it.each(['keep:forward', 'keep:empty-or-inline', 'keep:text-after-quote'])(
    'on stores the whole mail for %s', (rule) => {
      expect(receivedReplyText('on', 'i dag', result(rule, 'hela mejlet'))).toBe('hela mejlet');
    });

  it.each(['keep:no-marker', 'keep:unconfirmed-quote', 'keep:mailbox-context', 'keep:malformed-html', 'keep:input-limit', 'keep:something-new'])(
    "on stores today's text for %s", (rule) => {
      expect(receivedReplyText('on', 'i dag', result(rule, 'hela mejlet'))).toBe('i dag');
    });

  it("on never stores an empty text", () => {
    expect(receivedReplyText('on', 'i dag', result('html-marker', ''))).toBe('i dag');
  });

  it('recognises forwarded subjects only at the start', () => {
    for (const s of ['Fwd: Offert', 'FW: Offert', 'VB: Offert', ' vs: Offert']) expect(isForwardSubject(s)).toBe(true);
    for (const s of ['Re: Offert', 'Sv: Fwd: Offert', 'Offert', '', null, undefined]) expect(isForwardSubject(s)).toBe(false);
  });
});


// The shapes below follow the stored text of the test reply RF-G5 (made-up company, customer and prices).
describe('reply trimming against the quote card estim sent', () => {
  const snapshot: QuoteEmailCardSnapshot = {
    quote_nr: '1001', quote_version: 2, prisform: 'ungefar', owners: 1, add_on: false,
    issued_at: '2026-12-11T09:28:57.663Z', expires_at: '2027-01-10T09:28:57.663Z', job: 'Målning sovrum',
    company: { name: 'Bygg AB', email: 'info@bygg.example' },
    customer: { name: 'Test Testsson' },
    lines: [
      { t: 'Målning väggar 12 kvm', typ: 'arbete', q: 1, u: 'h', p: 100, rot: true },
      { t: 'Målning tak', typ: 'arbete', q: 1, u: 'h', p: 100, rot: true },
    ],
    totals: { exkl: 200, moms: 50, inkl: 250, arb: 200, mat: 0, av: 75, betala: 175 },
  };
  const replyText = 'Hej Test! Här kommer en offert på målning av sovrummet. Mvh Bygg AB';
  const sent = renderQuoteCardEmailHtml({ replyText, snapshot, portalUrl: 'https://app.example/offert/abc' });
  // What estim rebuilds on arrival: the same card with a placeholder link, and the card without the button.
  const references = [
    replyHtmlToText(renderQuoteCardEmailHtml({ replyText, snapshot })),
    replyHtmlToText(renderQuoteCardEmailHtml({ replyText, snapshot, portalUrl: 'https://example.invalid/offert/0' })),
  ];
  const attribution = 'Den fre 11 dec. 2026 kl 10:29 skrev <info@bygg.example>:';
  const quotedCard = htmlToText(sent);
  const run = (body: string) => trimEmailReply({ body, threadMatched: true, comparisonTexts: references, mailbox: 'info@bygg.example' });

  it('cuts a quoted card and keeps price rows the customer pasted above it', () => {
    const reply = 'RF-G5 Den här delen undrar jag över.\nMålning väggar 12 kvm\n1 h × 100 kr · Arbete\n100 kr';
    for (const gap of ['\n\n', '\n']) {
      const result = run(`${reply}${gap}${attribution}\n\n${quotedCard}`);
      expect(result.rule).toBe('text-structure');
      expect(result.text).toBe(reply);
    }
  });

  it('cuts the same card inside a Gmail quote block', () => {
    const body = `<div dir="ltr">Okej, det låter bra</div><br><div class="gmail_quote"><div class="gmail_attr">Den fre 11 dec. 2026 kl 10:29 skrev &lt;info@bygg.example&gt;:<br></div><blockquote class="gmail_quote">${sent.replace(/<!doctype[^>]*>/i, '')}</blockquote></div>`;
    const result = run(body);
    expect(result.text).toBe('Okej, det låter bra');
    expect(result.rule).toBe('html-marker');
  });

  it('keeps everything when the customer wrote one word inside the quoted card', () => {
    const answered = quotedCard.replace('Målning tak', 'Målning tak NEJ');
    expect(answered).not.toBe(quotedCard);
    expect(run(`Se nedan.\n\n${attribution}\n\n${answered}`).rule).toBe('keep:unconfirmed-quote');
  });

  it('keeps everything when the card cannot be rebuilt (no references)', () => {
    const result = trimEmailReply({ body: `Tack!\n\n${attribution}\n\n${quotedCard}`, threadMatched: true, comparisonTexts: [] });
    expect(result.rule).toBe('keep:unconfirmed-quote');
    expect(result.removedChars).toBe(0);
  });
});
