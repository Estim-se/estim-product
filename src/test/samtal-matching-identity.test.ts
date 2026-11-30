// estim Samtal: who the customer is and which assignment a call belongs to, for customer calls (Kundsamtal) and Ring
// estim voice notes alike. A clearly new customer is created when a name and a reliable contact (address or phone)
// are known; common Swedish address variants find the existing customer; ambiguous identities, conflicting names and
// uncertain assignments still go to a person. Pure functions; synthetic, fictional data only.
import { describe, expect, it } from 'vitest';
import { addressRelation, decideAssignment, decideCustomer, parseAddress, type Assignment, type Customer, type Facts } from '@/lib/samtal/a9/matching';

const A = '0000000a-0000-4000-8000-000000000000';
const id = (n: number) => `ab000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const maja: Customer = { id: id(1), company_id: A, name: 'Maja Holm', phone: '+46703330001', address: 'Storgatan 12', place: 'Lund' };
const nils: Customer = { id: id(2), company_id: A, name: 'Nils Berg', phone: '+46703330002', address: 'Kyrkvägen 4B, lgh 1102', place: null };
const kund = (p: Partial<Facts>): Facts => ({ kind: 'telefonsamtal', name: null, phone: null, callerPhone: null, address: null, place: null, text: '', quoteRequested: true, ...p });
const ring = (p: Partial<Facts>): Facts => ({ ...kund(p), kind: 'rostanteckning' });
const EMPLOYEE = '+46709990000';

describe('Swedish address variants', () => {
  it('street, house number and letter, flat and floor details and the town are read apart', () => {
    expect(parseAddress('Storgatan 5 B')).toEqual({ street: 'storgatan 5b', number: '5b', town: '' });
    expect(parseAddress('Storg. 5b, lgh 1102')).toMatchObject({ street: 'storgatan 5b' });
    expect(parseAddress('Kyrkv. 4 2 tr')).toEqual({ street: 'kyrkvägen 4', number: '4', town: '' });
    expect(parseAddress('Tallvägen 32 Borås')).toEqual({ street: 'tallvägen 32', number: '32', town: 'borås' });
    expect(parseAddress('Tallvägen 32, Borås')).toEqual({ street: 'tallvägen 32', number: '32', town: 'borås' });
    expect(parseAddress('Gårdsvägen')).toEqual({ street: 'gårdsvägen', number: null, town: '' });
    expect(parseAddress('Kyrkvägen 4B, lgh 1102')).toEqual({ street: 'kyrkvägen 4b', number: '4b', town: '' });
    expect(parseAddress('Storgatan 12, 222 22 Lund')).toEqual({ street: 'storgatan 12', number: '12', town: 'lund' });
  });
  it('variants of the same address are the same; another number, letter, street or town is not', () => {
    expect(addressRelation('Storg. 12', null, 'Storgatan 12', 'Lund')).toBe('same');
    expect(addressRelation('Kyrkvägen 4 b', null, 'Kyrkvägen 4B, lgh 1102', null)).toBe('same');
    expect(addressRelation('Kyrkvägen 4', null, 'Kyrkvägen 4B', null)).toBe('same');
    expect(addressRelation('Storgatan', null, 'Storgatan 12', null)).toBe('same');
    expect(addressRelation('Kyrkvägen 4A', null, 'Kyrkvägen 4B', null)).toBe('conflict');
    expect(addressRelation('Storgatan 14', null, 'Storgatan 12', null)).toBe('conflict');
    expect(addressRelation('Storgatan 12', 'Malmö', 'Storgatan 12', 'Lund')).toBe('conflict');
    expect(addressRelation('Storgatan 12', null, null, null)).toBe('unknown');
  });
});

describe('customers on customer calls and voice notes', () => {
  it('Kundsamtal: name and the caller\'s own number create a new customer without an address', () => {
    expect(decideCustomer(A, kund({ name: 'Ida Lind', callerPhone: '+46704440001' }), [maja])).toMatchObject({ state: 'new', reason: 'no_existing_match_phone' });
  });
  it('both kinds: name and address create a new customer without any phone; name and a spoken phone without an address too', () => {
    expect(decideCustomer(A, kund({ name: 'Ida Lind', address: 'Ängsvägen 3' }), [maja]).state).toBe('new');
    expect(decideCustomer(A, ring({ name: 'Ida Lind', address: 'Ängsvägen 3', callerPhone: EMPLOYEE }), [maja]).state).toBe('new');
    expect(decideCustomer(A, ring({ name: 'Ida Lind', phone: '070-444 00 02', callerPhone: EMPLOYEE }), [maja]).state).toBe('new');
  });
  it('Ring estim: the employee\'s number never identifies or creates a customer', () => {
    expect(decideCustomer(A, ring({ name: 'Ida Lind', callerPhone: EMPLOYEE }), [maja])).toMatchObject({ state: 'insufficient' });
    expect(decideCustomer(A, ring({ name: null, callerPhone: maja.phone }), [maja]).state).toBe('insufficient');
  });
  it('a name alone (no address, phone or own number) is never enough to create a customer', () => {
    expect(decideCustomer(A, kund({ name: 'Ida Lind' }), [maja]).state).toBe('insufficient');
  });
  it('existing customers are found by name and any common variant of their address, without a phone', () => {
    expect(decideCustomer(A, kund({ name: 'Maja Holm', address: 'Storg. 12' }), [maja, nils])).toMatchObject({ state: 'matched', customer_id: maja.id });
    expect(decideCustomer(A, ring({ name: 'Nils Berg', address: 'Kyrkvägen 4 b', callerPhone: EMPLOYEE }), [maja, nils])).toMatchObject({ state: 'matched', customer_id: nils.id });
  });
  it('safeguards stay: another house number, a conflicting name on a known number, a shared name without other identity', () => {
    expect(decideCustomer(A, kund({ name: 'Maja Holm', address: 'Storgatan 14' }), [maja]).state).toBe('ambiguous');
    expect(decideCustomer(A, kund({ name: 'Per Holm', callerPhone: maja.phone }), [maja])).toMatchObject({ state: 'ambiguous', reason: 'identity_conflict', alternatives: [maja.id] });
    expect(decideCustomer(A, kund({ name: 'Maja Holm', callerPhone: '+46704440003' }), [maja]).state).toBe('ambiguous');
    expect(decideCustomer(A, kund({ name: 'Maja Holm', address: 'Storgatan 12' }), [maja, { ...maja, id: id(3), phone: null }]).state).toBe('ambiguous');
  });
});

describe('assignments', () => {
  const kitchen: Assignment = { id: id(10), company_id: A, customer_id: maja.id, job: 'Nya uttag i köket', address: 'Storgatan 12, Lund', status: 'svar', channel: 'samtal', quotes: [], history: [] };
  const garage: Assignment = { ...kitchen, id: id(11), job: 'Laddbox i garaget', address: 'Sommarstugevägen 3, Höör' };
  const segs = (lines: string[]) => lines.map((text, i) => ({ start: i * 6, end: i * 6 + 6, text }));
  const pick = (intent: string, a: Assignment | null, text: string, start = 0, end = 6) => ({ intent, assignment_id: a?.id ?? null, quote_id: null, source: { start, end, text } });

  it('a verbatim citation counts even when its time span is a little off; a paraphrase does not', () => {
    const s = segs(['Hej det är Maja.', 'Jag ringer om uttagen i köket, de kan vänta en vecka.']);
    expect(decideAssignment(A, maja.id, kund({ name: 'Maja Holm' }), [kitchen], pick('follow_up', kitchen, 'uttagen i köket, de kan vänta en vecka', 0, 6), s).state).toBe('linked');
    expect(decideAssignment(A, maja.id, kund({ name: 'Maja Holm' }), [kitchen], pick('follow_up', kitchen, 'uttagen kan vänta', 6, 12), s).reason).toBe('unsupported_evidence');
  });
  it('the same kind of work at another address is a new assignment; at the same place a person decides', () => {
    const s = segs(['Vi vill också ha nya uttag i köket i sommarstugan på Sommarstugevägen 3.']);
    expect(decideAssignment(A, maja.id, kund({ name: 'Maja Holm', address: 'Sommarstugevägen 3' }), [kitchen], pick('new_assignment', null, s[0]!.text), s).state).toBe('new');
    const here = segs(['Vi vill också ha nya uttag i köket.']);
    expect(decideAssignment(A, maja.id, kund({ name: 'Maja Holm', address: 'Storgatan 12' }), [kitchen], pick('new_assignment', null, here[0]!.text), here).reason).toBe('existing_assignment_named');
  });
  it('with several open assignments an abbreviated address in the citation tells the right one apart', () => {
    const s = segs(['Det gäller Sommarstugev. 3, när kan ni komma?']);
    expect(decideAssignment(A, maja.id, kund({ name: 'Maja Holm' }), [kitchen, garage], pick('follow_up', garage, s[0]!.text), s)).toMatchObject({ state: 'linked', assignment_id: garage.id });
    const vague = segs(['När kan ni komma?']);
    expect(decideAssignment(A, maja.id, kund({ name: 'Maja Holm' }), [kitchen, garage], pick('follow_up', garage, vague[0]!.text), vague).reason).toBe('assignment_not_unique');
  });
});
