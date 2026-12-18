import { describe, expect, it, vi } from 'vitest';
import { ongoingItems, proposedVisitTimes, sentVisitTimes } from '@/lib/ongoing';
import { readOngoingClosed, closeOngoingFor } from '@/lib/ongoing.server';
import { personVisitDraft } from '@/lib/visit-person-choice';

const kund = (text: string, id = 'k') => ({ id, from: 'kund', text });
const vi_ = (text: string, id: string) => ({ id, from: 'vv', text });

describe('Pågående (ONGOING_LIST)', () => {
  it('keeps the open asks as points waiting for the customer', () => {
    expect(ongoingItems({ asks: ['Vilken säkring har ni?'], msgs: [] })).toEqual([{ key: null, group: 'kund', text: 'Vilken säkring har ni?' }]);
  });
  it('lists a sent promise to come back, quoted, until a person closes it', () => {
    const msgs = [kund('Vad har ni för märke på laddbox?'), vi_('Hej!\n\nJag återkommer om märket på laddboxen. Offerten är bifogad.', 'm1')];
    const items = ongoingItems({ asks: [], msgs });
    expect(items).toEqual([{ key: 'm1:1', group: 'du', text: 'Du skrev: ”Jag återkommer om märket på laddboxen.”' }]);
    expect(ongoingItems({ asks: [], msgs, closed: ['m1:1'] })).toEqual([]);
  });
  it('does not read a request to the customer or a customer message as a promise', () => {
    const msgs = [kund('Jag återkommer med mått.'), vi_('Återkom gärna med mått. Hör av dig om du undrar något.', 'm1')];
    expect(ongoingItems({ asks: [], msgs })).toEqual([]);
  });
  it('only marks a promise when a later reply touches the subject', () => {
    const msgs = [vi_('Vi återkommer om laddboxen.', 'm1'), kund('Ok'), vi_('Vi använder Zaptec som laddboxen.', 'm2')];
    expect(ongoingItems({ asks: [], msgs })[0]).toMatchObject({ key: 'm1:0', maybeDone: true });
    const other = [vi_('Vi återkommer om laddboxen.', 'm1'), vi_('Offerten gäller i 30 dagar.', 'm2')];
    expect(ongoingItems({ asks: [], msgs: other })[0]).not.toHaveProperty('maybeDone');
  });
  it('follows a proposed site visit: customer, then you, then booked', () => {
    const text = personVisitDraft('Anna', '', ['2099-12-18T16:00'], 'Dennis', '', new Date('2026-12-17T10:00:00'));
    expect(text && proposedVisitTimes(text)).toHaveLength(1);
    const sent = vi_(String(text), 'm1');
    const first = ongoingItems({ asks: [], msgs: [sent] });
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ key: 'm1:visit', group: 'kund' });
    expect(first[0]?.text).toMatch(/^Platsbesök föreslaget: .+kl\. 16:00$/);
    const answered = ongoingItems({ asks: [], msgs: [sent, kund('Det passar bra')] });
    expect(answered[0]).toMatchObject({ key: 'm1:visit', group: 'du' });
    const booked = ongoingItems({ asks: [], msgs: [sent, kund('Det passar bra'), vi_('Då har vi bokat fredag kl. 16:00.', 'm2')] });
    expect(booked).toEqual([{ key: 'm2:0', group: 'bokat', text: 'Då har vi bokat fredag kl. 16:00.' }]);
    expect(ongoingItems({ asks: [], msgs: [sent, kund('Det passar bra')], closed: ['m1:visit'] })).toEqual([]);
  });
  it('reads several proposed times and lets a newer proposal replace an older', () => {
    const now = new Date('2026-12-17T10:00:00');
    const a = vi_(String(personVisitDraft('Anna', '', ['2099-12-18T16:00'], '', '', now)), 'm1');
    const b = vi_(String(personVisitDraft('Anna', '', ['2099-12-21T09:30', '2099-12-22T10:00'], '', '', now)), 'm2');
    const items = ongoingItems({ asks: [], msgs: [a, b] });
    expect(items).toHaveLength(1);
    expect(items[0]?.key).toBe('m2:visit');
    expect(items[0]?.text).toContain(' eller ');
  });
});

describe('a visit proposal already sent', () => {
  it('is found in a sent company message only, the newest one', () => {
    const text = 'Hej!\n\nVi föreslår ett platsbesök för att titta på förutsättningarna på plats.\nPassar fredag 18 december kl. 16:00?';
    expect(sentVisitTimes([{ id: 'k', from: 'kund', text }])).toBeNull();
    expect(sentVisitTimes([{ id: 'm', from: 'vv', text }, { id: 'k', from: 'kund', text: 'Ok' }])).toEqual(['fredag 18 december kl. 16:00']);
    expect(sentVisitTimes([{ id: 'm', from: 'vv', text: 'Hej' }])).toBeNull();
  });
});

describe('Pågående: the stored ticks', () => {
  const fake = (result: unknown) => {
    const calls: string[] = [];
    const b = { select: () => b, order: () => b, range: () => b, eq: (k: string, v: string) => { calls.push(`${k}:${v}`); return b; }, then: (f: (x: unknown) => unknown) => Promise.resolve(result).then(f) };
    const rpc = vi.fn(async () => ({ data: null, error: { code: 'PGRST202' } }));
    return { db: { from: (t: string) => { calls.push(t); return b; }, rpc }, calls, rpc };
  };
  it('reads nothing while the flag is off and scopes the read to the company', async () => {
    const f = fake({ data: [{ message_id: 'm1', item: 'visit' }], error: null });
    expect(await readOngoingClosed(f.db, 'c1', [])).toBeNull();
    expect(f.calls).toEqual([]);
    expect(await readOngoingClosed(f.db, 'c1', ['email'])).toEqual({ closed: ['m1:visit'], canClose: true });
    expect(f.calls).toEqual(['thread_ongoing_closed', 'company_id:c1']);
  });
  it('shows the list without ticks when the table is missing and hides it on another failure', async () => {
    expect(await readOngoingClosed(fake({ data: null, error: { code: '42P01' } }).db, 'c1', ['email'])).toEqual({ closed: [], canClose: false });
    expect(await readOngoingClosed(fake({ data: null, error: { code: '500' } }).db, 'c1', ['email'])).toBeNull();
  });
  it('refuses with the flag off before any call and never reports a missing function as saved', async () => {
    const f = fake({ data: [], error: null });
    await expect(closeOngoingFor(f.db, { messageId: 'm1', item: '0', channel: 'email' }, { ONGOING_LIST: 'off' })).rejects.toThrow();
    expect(f.rpc).not.toHaveBeenCalled();
    expect(await closeOngoingFor(f.db, { messageId: 'm1', item: '0', channel: 'email' }, { ONGOING_LIST: 'email' })).toEqual({ ok: false, reason: 'missing' });
  });
});

describe('the customer asks about a site visit', () => {
  const ask = { id: 'k1', from: 'kund', text: 'Hej! Vi vill byta elcentral.\nKan ni komma förbi och titta först?' };
  it('waits for a person until a proposal is sent, and a reply naming a visit only marks it', () => {
    expect(ongoingItems({ asks: [], msgs: [ask] })).toEqual([{ key: 'k1:2', group: 'du', text: 'Kunden frågade om platsbesök: ”Kan ni komma förbi och titta först?”' }]);
    expect(ongoingItems({ asks: [], msgs: [ask, { id: 'm1', from: 'vv', text: 'Ett platsbesök tar vi när vi vet mer.' }] })[0]?.maybeDone).toBe(true);
    expect(ongoingItems({ asks: [], msgs: [ask], closed: ['k1:2'] })).toEqual([]);
    const proposal = { id: 'm2', from: 'vv', text: 'Vi föreslår ett platsbesök för att titta på förutsättningarna på plats.\nPassar fredag 18 december kl. 16:00?' };
    expect(ongoingItems({ asks: [], msgs: [ask, proposal] }).map(i => i.key)).toEqual(['m2:visit']);
  });
  it('is not read out of a price or the company\'s own words', () => {
    expect(ongoingItems({ asks: [], msgs: [{ id: 'k', from: 'kund', text: 'Kommer priset över 5 000 kr?' }] })).toEqual([]);
    expect(ongoingItems({ asks: [], msgs: [{ id: 'm', from: 'vv', text: 'Ett platsbesök behövs inte.' }] })).toEqual([]);
  });
});
