// PRICE_BEFORE_NEW_JOB (parts email and whatsapp, off by default): the price comes before the new-job choice.
import { describe, expect, it } from 'vitest';
import { declinesWholeJob, priceBeforeJobOn, priceWaitsFirst } from '@/lib/price-before-job';
import { craftsmanSteps, ongoingItems } from '@/lib/ongoing';
import { priceBeforeChoice } from '../../supabase/functions/_shared/case-reply';
import { FEATURE_FLAGS } from '../../supabase/functions/_shared/feature-flag';

const ws = (parts: Record<string, string[]>, priceGapChannels: string[] = ['email']) =>
  ({ mode: 'real', data: { priceGapChannels, features: { on: [], parts, testCompany: true, testCompanies: true } } }) as never;
const kund = [{ from: 'kund', text: 'Kan ni fälla ett träd?' }];
const gapDraft = { text: '', warn: ['Pris saknas: Trädfällning'] };

describe('the flag', () => {
  it('is listed per channel and is off until ticked', () => {
    expect(FEATURE_FLAGS.PRICE_BEFORE_NEW_JOB.parts).toEqual(['email', 'whatsapp']);
    expect(priceBeforeJobOn(ws({}), 'email')).toBe(false);
    expect(priceBeforeJobOn(ws({ PRICE_BEFORE_NEW_JOB: ['email'] }), 'email')).toBe(true);
    expect(priceBeforeJobOn(ws({ PRICE_BEFORE_NEW_JOB: ['email'] }), 'wa')).toBe(false);
  });
});

describe('the price waits first', () => {
  it('only with the flag, while the price box is shown and the customer wrote last', () => {
    const on = ws({ PRICE_BEFORE_NEW_JOB: ['email'] });
    expect(priceWaitsFirst(on, { ch: 'email', msgs: kund }, gapDraft)).toBe(true);
    expect(priceWaitsFirst(ws({}), { ch: 'email', msgs: kund }, gapDraft)).toBe(false);
    // A written draft, or a company message last, shows no price box.
    expect(priceWaitsFirst(on, { ch: 'email', msgs: kund }, { text: 'Hej!', warn: [] })).toBe(false);
    expect(priceWaitsFirst(on, { ch: 'email', msgs: [...kund, { from: 'vv', text: 'Hej' }] }, gapDraft)).toBe(false);
    expect(priceWaitsFirst(on, { ch: 'email', msgs: kund }, undefined)).toBe(false);
  });

  it('on the server the choice gives way only while a price or "Gör ni detta?" is open', () => {
    expect(priceBeforeChoice({ choiceWait: true, missing: 1, jobAsk: 0 })).toBe(true);
    expect(priceBeforeChoice({ choiceWait: true, missing: 0, jobAsk: 2 })).toBe(true);
    expect(priceBeforeChoice({ choiceWait: true, missing: 0, jobAsk: 0 })).toBe(false);
    expect(priceBeforeChoice({ choiceWait: false, missing: 3, jobAsk: 1 })).toBe(false);
  });
});

describe('a declined job needs no choice', () => {
  const job = { items: [{ moment_name: 'Trädfällning' }, { moment_name: 'Bortforsling  av ris' }] };
  it('counts "Tacka nej till hela förfrågan" and a no to every item, never a no to some', () => {
    expect(declinesWholeJob(null, [], true)).toBe(true);
    expect(declinesWholeJob(job, ['trädfällning', 'Bortforsling av ris'], false)).toBe(true);
    expect(declinesWholeJob(job, ['Trädfällning'], false)).toBe(false);
    expect(declinesWholeJob(job, [], false)).toBe(false);
  });
  it('does not guess when the job cannot be read', () => {
    expect(declinesWholeJob(null, ['Trädfällning'], false)).toBe(false);
    expect(declinesWholeJob({ items: [] }, ['Trädfällning'], false)).toBe(false);
    expect(declinesWholeJob({ items: [{}] }, ['Trädfällning'], false)).toBe(false);
  });
});

describe('Pågående', () => {
  it('lists the craftsman\'s own step under "Väntar på dig" and not the open questions under "Väntar på kunden"', () => {
    const steps = craftsmanSteps({ jobAsk: [], missing: ['Trädfällning'], newJobs: ['Trädfällning'] });
    expect(steps).toEqual(['Ange pris eller tacka nej: Trädfällning', 'Välj hur det nya jobbet ska hanteras: Trädfällning']);
    const items = ongoingItems({ asks: ['Kan ni fälla ett träd?'], msgs: kund, steps });
    expect(items.map(i => [i.group, i.text])).toEqual([['du', steps[0]], ['du', steps[1]]]);
  });
  it('without such a step the open questions wait for the customer, as before', () => {
    expect(ongoingItems({ asks: ['Hur högt är trädet?'], msgs: kund }).map(i => [i.group, i.text])).toEqual([['kund', 'Hur högt är trädet?']]);
    expect(craftsmanSteps({ jobAsk: ['Trädfällning'], missing: [], newJobs: [] })).toEqual(['Svara om ni gör detta: Trädfällning']);
  });
});
