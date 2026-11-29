import { describe, expect, it, vi } from 'vitest';
import { mailboxOnRemoval, removalConfirmText, removalMailContent } from '@/lib/member-removal';
import { afterRemoval, disconnectAsOwner, removalMailHtml, type RemovalFacts } from '@/lib/member-removal.server';

const ANNA = '00000000-0000-4000-8000-00000000000a';
const env = { RESEND_NOTIFY_ENABLED: 'true', RESEND_API_KEY: 'key', RESEND_FROM: 'estim <noreply@estim.se>', SUPABASE_URL: 'https://db.test', SUPABASE_PUBLISHABLE_KEY: 'public' };
const facts = (mailbox: RemovalFacts['mailbox']): RemovalFacts => ({ person: { id: ANNA, email: 'anna@firma.se' }, companyName: 'Bygg AB', mailbox, samtal: { numbers: 0, providerAccounts: 0 } });

describe('mailboxOnRemoval', () => {
  it('follows the person only when they connected it, and knows their own address case-insensitively', () => {
    expect(mailboxOnRemoval({ email: 'Anna@Firma.se', connected_by: ANNA }, { id: ANNA, email: 'anna@firma.se' })).toEqual({ address: 'anna@firma.se', ownAddress: true });
    expect(mailboxOnRemoval({ email: 'info@firma.se', connected_by: ANNA }, { id: ANNA, email: 'anna@firma.se' })).toEqual({ address: 'info@firma.se', ownAddress: false });
    expect(mailboxOnRemoval({ email: 'anna@firma.se', connected_by: 'someone-else' }, { id: ANNA, email: 'anna@firma.se' })).toBeNull();
    expect(mailboxOnRemoval({ email: 'anna@firma.se', connected_by: null }, { id: ANNA, email: 'anna@firma.se' })).toBeNull();
    expect(mailboxOnRemoval(null, { id: ANNA, email: 'anna@firma.se' })).toBeNull();
  });
});

describe('removalConfirmText', () => {
  it('keeps today\'s text while the flag is off', () => {
    expect(removalConfirmText('Anna', { enabled: false })).toBe('Ta bort Anna från företaget?');
  });
  it('says the own address is disconnected, warns about another address and names Samtal numbers', () => {
    const samtal = { numbers: 1, providerAccounts: 2 };
    expect(removalConfirmText('Anna', { enabled: true, mailbox: { address: 'anna@firma.se', ownAddress: true }, samtal })).toBe('Ta bort Anna från företaget?\n\nE-posten anna@firma.se kopplas också från.\n\nPersonens Samtal-nummer (1) och leverantörskonton (2) tas också bort.');
    expect(removalConfirmText('Anna', { enabled: true, mailbox: { address: 'info@firma.se', ownAddress: false }, samtal: { numbers: 0, providerAccounts: 0 } })).toBe('Ta bort Anna från företaget?\n\nAnna kopplade företagets e-post info@firma.se. Vill du koppla från den gör du det under Kanaler.');
    expect(removalConfirmText('Anna', { enabled: true, mailbox: null, samtal: { numbers: 0, providerAccounts: 0 } })).toBe('Ta bort Anna från företaget?');
  });
});

describe('information mail', () => {
  it('has no link and escapes every value', () => {
    const content = removalMailContent({ companyName: '<Bygg>', address: 'info@firma.se', disconnected: false });
    const html = removalMailHtml(content.paragraphs);
    expect(html).toContain('&lt;Bygg&gt;');
    expect(html).not.toMatch(/<a\s|href=/i);
    expect(content.paragraphs.join(' ')).toContain('Google- eller Microsoft-konto');
  });
});

describe('afterRemoval', () => {
  const deps = () => ({ disconnect: vi.fn().mockResolvedValue(true), send: vi.fn().mockResolvedValue('id') });

  it('disconnects the person\'s own address as the owner and mails them that it is disconnected', async () => {
    const d = deps();
    expect(await afterRemoval({ facts: facts({ address: 'anna@firma.se', ownAddress: true }), callerOwnsCompany: true, bearer: 'owner-jwt' }, env, d)).toEqual({});
    expect(d.disconnect).toHaveBeenCalledWith('owner-jwt', env);
    expect(d.send.mock.calls[0]![0]).toMatchObject({ to: 'anna@firma.se', subject: 'Din e-post är bortkopplad från estim' });
  });

  it('never calls the disconnect for someone who is not an owner in this company, and says so', async () => {
    const d = deps();
    const result = await afterRemoval({ facts: facts({ address: 'anna@firma.se', ownAddress: true }), callerOwnsCompany: false, bearer: 'admin-jwt' }, env, d);
    expect(d.disconnect).not.toHaveBeenCalled();
    expect(result.notice).toBe('E-posten anna@firma.se kunde inte kopplas från. En ägare kan koppla från den under Kanaler.');
    expect(d.send.mock.calls[0]![0]).toMatchObject({ subject: 'Om e-posten du kopplade till estim' });
  });

  it('keeps another address, never disconnects it, and tells the person how to revoke access', async () => {
    const d = deps();
    expect(await afterRemoval({ facts: facts({ address: 'info@firma.se', ownAddress: false }), callerOwnsCompany: true, bearer: 'owner-jwt' }, env, d)).toEqual({});
    expect(d.disconnect).not.toHaveBeenCalled();
    expect(d.send.mock.calls[0]![0]).toMatchObject({ subject: 'Om e-posten du kopplade till estim' });
  });

  it('does nothing when the person never connected the mailbox', async () => {
    const d = deps();
    expect(await afterRemoval({ facts: facts(null), callerOwnsCompany: true, bearer: 'owner-jwt' }, env, d)).toEqual({});
    expect(d.disconnect).not.toHaveBeenCalled();
    expect(d.send).not.toHaveBeenCalled();
  });

  it('reports a failed disconnect and survives a failed or disabled mail', async () => {
    const d = { disconnect: vi.fn().mockResolvedValue(false), send: vi.fn().mockRejectedValue(new Error('resend_500')) };
    expect((await afterRemoval({ facts: facts({ address: 'anna@firma.se', ownAddress: true }), callerOwnsCompany: true, bearer: 'owner-jwt' }, env, d)).notice).toContain('kunde inte kopplas från');
    const quiet = deps();
    await afterRemoval({ facts: facts({ address: 'info@firma.se', ownAddress: false }), callerOwnsCompany: true, bearer: 'owner-jwt' }, { ...env, RESEND_NOTIFY_ENABLED: 'false' }, quiet);
    expect(quiet.send).not.toHaveBeenCalled();
  });
});

describe('disconnectAsOwner', () => {
  it('calls nylas-connect as the owner and trusts only ok: true', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    expect(await disconnectAsOwner('owner-jwt', env, fetcher)).toBe(true);
    const [url, init] = fetcher.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe('https://db.test/functions/v1/nylas-connect');
    expect(JSON.parse(String(init.body))).toEqual({ action: 'disconnect' });
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer owner-jwt');
    for (const response of [new Response(JSON.stringify({ error: 'x' }), { status: 502 }), new Response('{}', { status: 200 }), new Response('nope', { status: 200 })]) {
      expect(await disconnectAsOwner('owner-jwt', env, vi.fn().mockResolvedValue(response))).toBe(false);
    }
    expect(await disconnectAsOwner('owner-jwt', env, vi.fn().mockRejectedValue(new Error('network')))).toBe(false);
  });
});
