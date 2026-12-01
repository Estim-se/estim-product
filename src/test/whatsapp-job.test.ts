// WhatsApp job consistency (supabase/functions/_shared/whatsapp-job.ts): the active job, a stable catalog mapping and
// safe customer addresses. Synthetic data only.
import { describe, expect, it } from 'vitest';
import { scopeToActiveJob, stabiliseMoments, addressUpdate, type JobItem } from '../../supabase/functions/_shared/whatsapp-job';

const catalog = [
  { id: 'plain', name: 'Byte av uttag', unit: 'st' },
  { id: 'grounded', name: 'Byte till jordat uttag', unit: 'st' },
  { id: 'spot-in', name: 'Spotlight infälld', unit: 'st' },
  { id: 'spot-out', name: 'Spotlight utanpåliggande', unit: 'st' },
  { id: 'dimmer', name: 'Dimmer', unit: 'st' },
];
const item = (moment_id: string, quantity: number, extra: Partial<JobItem> = {}): JobItem =>
  ({ moment_id, moment_name: catalog.find(c => c.id === moment_id)!.name, quantity, unit: 'st', note: null, ...extra });

describe('the active job: items from an earlier job never leak into a new request', () => {
  const messages = [
    { from: 'kund', text: 'Hej, jag vill byta 4 uttag och sätta en dimmer i vardagsrummet.' },
    { from: 'vv', text: 'Ca 3 000–3 600 kr. Återkommer med tid.' },
    { from: 'kund', text: 'Jag har en ny förfrågan: 6 infällda spotlights i hallen.' },
  ];
  it('a new request keeps only what the latest messages ask for', () => {
    const r = scopeToActiveJob([item('spot-in', 6, { evidence: '6 infällda spotlights i hallen' }), item('dimmer', 1, { evidence: 'sätta en dimmer i vardagsrummet' })], messages, 'ny_forfragan');
    expect(r.items.map(i => i.moment_id)).toEqual(['spot-in']);
    expect(r.dropped).toEqual(['Dimmer']);
  });
  it('a genuine follow-up or change keeps the whole job as it is', () => {
    const items = [item('plain', 4, { evidence: 'byta 4 uttag' }), item('dimmer', 1, { evidence: null })];
    expect(scopeToActiveJob(items, messages, 'andring')).toEqual({ items, dropped: [], unverified: [] });
    expect(scopeToActiveJob(items, messages, 'foljdfraga').items).toHaveLength(2);
  });
  it('a new job fails closed: an item without the customer\'s words is not priced but reported', () => {
    const items = [item('plain', 4, { evidence: 'byta 4 uttag' }), item('dimmer', 1, { evidence: null })];
    expect(scopeToActiveJob(items, messages, 'ny_forfragan')).toEqual({ items: [], dropped: ['Byte av uttag'], unverified: ['Dimmer'] });
  });
  it('a first request prices only what the customer wrote; inferred or paraphrased work is reported, not priced', () => {
    const first = [{ from: 'kund', text: 'Hej! Jag vill byta 4 uttag i köket.' }];
    const items = [item('plain', 4, { evidence: 'byta 4 uttag i köket' }), item('dimmer', 1, { evidence: null }), item('spot-in', 2, { evidence: 'ny belysning i köket' })];
    expect(scopeToActiveJob(items, first, 'ny_forfragan')).toEqual({ items: [items[0]], dropped: [], unverified: ['Dimmer', 'Spotlight infälld'] });
  });
});

describe('the catalog mapping stays stable unless the customer changes the work', () => {
  const ordinary = 'Hej, jag vill byta 4 uttag i köket.';
  it('an ordinary outlet replacement is never silently upgraded to grounded outlets', () => {
    const r = stabiliseMoments([item('grounded', 4)], catalog, [], ordinary, ordinary);
    expect(r.items[0]).toMatchObject({ moment_id: 'plain', moment_name: 'Byte av uttag', quantity: 4 });
    expect(r.changes[0]).toContain('kunden nämnde inte jordat');
  });
  it('grounded outlets the customer asked for are kept', () => {
    const text = 'Vi vill byta till jordade uttag, 4 st.';
    expect(stabiliseMoments([item('grounded', 4)], catalog, [], text, text).items[0]?.moment_id).toBe('grounded');
  });
  it('a quantity change keeps the earlier mapping; the new quantity applies', () => {
    const all = `${ordinary}\nKan vi ta 6 i stället?`;
    const r = stabiliseMoments([item('grounded', 6)], catalog, [item('plain', 4)], all, 'Kan vi ta 6 i stället?', 'andring');
    expect(r.items[0]).toMatchObject({ moment_id: 'plain', quantity: 6 });
  });
  it('an explicit change of the work is respected, with or without a qualifier word', () => {
    const upgrade = `${ordinary}\nGör dem jordade i stället.`;
    expect(stabiliseMoments([item('grounded', 4)], catalog, [item('plain', 4)], upgrade, 'Gör dem jordade i stället.', 'andring').items[0]?.moment_id).toBe('grounded');
    const back = 'Jag vill ha jordade uttag, 4 st.\nNej, vanliga uttag räcker.';
    expect(stabiliseMoments([item('plain', 4, { mapping_changed: true })], catalog, [item('grounded', 4)], back, 'Nej, vanliga uttag räcker.', 'andring').items[0]?.moment_id).toBe('plain');
  });
  it('additions and removals pass through; an unrelated variant is never guessed', () => {
    const r = stabiliseMoments([item('plain', 4), item('spot-in', 6)], catalog, [item('plain', 4), item('dimmer', 1)], 'byta 4 uttag och 6 spotlights', 'och 6 spotlights, dimmern stryker vi', 'andring');
    expect(r.items.map(i => i.moment_id)).toEqual(['plain', 'spot-in']);
    expect(r.changes).toEqual([]);
  });
  it('a new request never inherits the earlier mapping', () => {
    const text = 'Ny förfrågan: jordade uttag i garaget, 2 st.';
    expect(stabiliseMoments([item('grounded', 2)], catalog, [item('plain', 4)], `${ordinary}\n${text}`, text, 'ny_forfragan').items[0]?.moment_id).toBe('grounded');
  });
});

describe('customer address: saved only into an empty field, never overwritten, kept apart from the job site', () => {
  const messages = [{ from: 'kund', text: 'Jag bor på Storgatan 12, 111 22 Stockholm. Jobbet gäller sommarstugan på Sjövägen 3.' }];
  const own = { value: 'Storgatan 12, Stockholm', evidence: 'Jag bor på Storgatan 12' };
  const site = { value: 'Sjövägen 3', evidence: 'sommarstugan på Sjövägen 3' };
  it('an explicit own address fills an empty field; the job site stays separate', () => {
    expect(addressUpdate(own, site, null, messages)).toEqual({ own: 'Storgatan 12, Stockholm', save: 'Storgatan 12, Stockholm', conflict: null, site: 'Sjövägen 3' });
  });
  it('a different stored address is never overwritten: it is reported instead', () => {
    expect(addressUpdate(own, site, 'Kvarngatan 2, Kista', messages)).toMatchObject({ save: null, conflict: 'Storgatan 12, Stockholm' });
    expect(addressUpdate(own, site, 'Storgatan 12', messages)).toMatchObject({ save: null, conflict: null });
  });
  it('an address not in the customer\'s own words, without a street number, or from the firm is never saved', () => {
    expect(addressUpdate({ value: 'Storgatan 12', evidence: 'Storgatan 12' }, null, null, [{ from: 'ai', text: 'Är adressen Storgatan 12?' }])).toMatchObject({ own: null, save: null });
    expect(addressUpdate({ value: 'Storgatan', evidence: 'Jag bor på Storgatan' }, null, null, [{ from: 'kund', text: 'Jag bor på Storgatan' }])).toMatchObject({ save: null });
    expect(addressUpdate({ value: 'Ringvägen 5', evidence: 'Jag bor på Storgatan 12' }, null, null, messages)).toMatchObject({ save: null });
  });
});
