import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { anbudInviteCard, inviteCard, inviteCardMail, inviteMailCardEnabled } from '@/lib/invite-card-mail';

const base = { companyName: 'Hjo Installation', link: 'https://app.estim.se/inbjudan?token=abc', appUrl: 'https://app.estim.se' };

describe('invitation card mail', () => {
  it('is off unless INVITE_MAIL_CARD=true', () => {
    expect(inviteMailCardEnabled({})).toBe(false);
    expect(inviteMailCardEnabled({ INVITE_MAIL_CARD: '1' })).toBe(false);
    expect(inviteMailCardEnabled({ INVITE_MAIL_CARD: ' True ' })).toBe(true);
  });

  it('invites the owner of a new company from estim (picture 1)', () => {
    const { subject, card } = inviteCard({ ...base, role: 'ägare', newCompany: true, inviterName: 'Hassan Kasujja' });
    expect(subject).toBe('Inbjudan till Hjo Installation i estim');
    expect(card.heading).toBe('Du är inbjuden till estim');
    expect(card.intro[0]).toBe('**Hjo Installation** har lagts upp i estim, och du är inbjuden som ägare. Där samlar ni förfrågningar och offerter på ett ställe.');
    expect(card.sections).toEqual([{ kind: 'rows', rows: [['Företag', 'Hjo Installation'], ['Din roll', 'Ägare'], ['Inbjuden av', 'estim']] }]);
    expect(card.button).toEqual({ label: 'Öppna inbjudan', url: base.link });
    expect(card.buttonNote).toBe('Länken gäller i 7 dagar');
    expect(card.fallbackLink).toBe(true);
    expect(card.footer[0]).toBe('Väntade du dig inte den här inbjudan kan du ignorera mejlet.');
  });

  it('invites everyone else to the company from the inviter (picture 2), owners included', () => {
    for (const role of ['användare', 'ägare'] as const) {
      const { card } = inviteCard({ ...base, role, inviterName: 'Hassan Kasujja' });
      expect(card.heading).toBe('Du är inbjuden till Hjo Installation');
      expect(card.intro[0]).toBe('**Hassan Kasujja** har bjudit in dig till företagets konto i estim. Där samlar ni förfrågningar och offerter på ett ställe.');
      expect(card.sections).toEqual([{ kind: 'rows', rows: [['Företag', 'Hjo Installation'], ['Din roll', role === 'ägare' ? 'Ägare' : 'Användare'], ['Inbjuden av', 'Hassan Kasujja']] }]);
    }
  });

  it('leaves out the inviter when there is no name, and never breaks on odd names', () => {
    const { card } = inviteCard({ ...base, role: 'användare', inviterName: '  ' });
    expect(card.intro[0]).toBe('Du har blivit inbjuden till företagets konto i estim. Där samlar ni förfrågningar och offerter på ett ställe.');
    expect(card.sections).toEqual([{ kind: 'rows', rows: [['Företag', 'Hjo Installation'], ['Din roll', 'Användare']] }]);
    const odd = inviteCard({ ...base, companyName: 'Bygg **AB**\nBcc', role: 'användare', inviterName: 'Eva <script>' });
    expect(odd.subject).toBe('Inbjudan till Bygg AB Bcc i estim');
    const { html } = inviteCardMail({ ...base, companyName: 'Bygg AB', role: 'användare', inviterName: 'Eva <script>' });
    expect(html).not.toContain('<script>');
    expect(html).toContain('Eva &lt;script&gt;');
  });

  it('keeps the tender-only pitch in its own template, which no invitation sends', () => {
    const { card } = anbudInviteCard({ ...base, role: 'användare', inviterName: 'Hassan Kasujja' });
    expect(card.intro[0]).toBe('**Hassan Kasujja** har bjudit in dig till företagets konto i estim. Där räknar ni anbud tillsammans, post för post.');
    expect(JSON.stringify(inviteCard({ ...base, role: 'användare', inviterName: 'Hassan Kasujja' }))).not.toContain('räknar ni anbud');
    expect(readFileSync('src/lib/invite.server.ts', 'utf8')).not.toContain('anbudInviteCard');
  });

  it('renders icon, wordmark, rows, button, link note and fallback link', () => {
    const { html, text } = inviteCardMail({ ...base, role: 'ägare', newCompany: true, inviterName: null });
    expect(html).toContain('https://app.estim.se/email/icon.png');
    expect(html).toContain('https://app.estim.se/email/wordmark.png');
    expect(html).toContain('href="https://app.estim.se/inbjudan?token=abc"');
    expect(html).toContain('Fungerar inte knappen? Kopiera länken till webbläsaren:');
    expect(text).toContain('Inbjuden av: estim');
    expect(text).toContain('Öppna inbjudan: https://app.estim.se/inbjudan?token=abc');
    expect(text).toContain('Länken gäller i 7 dagar');
  });
});
