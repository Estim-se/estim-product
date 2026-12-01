// WhatsApp job consistency (pure, runtime-neutral). interpret-request re-reads the whole conversation on every message;
// these rules keep the active job and its catalog mapping stable between turns:
//   - scopeToActiveJob: on a new request in the same thread, an item grounded only in an earlier job is left out;
//   - stabiliseMoments: an earlier catalog mapping is kept unless the customer's latest message changes the work, and
//     a moment is never silently upgraded to a sibling with extra qualifiers the customer never wrote ("jordat");
//   - addressUpdate: an address the customer explicitly gave as their own is saved only into an empty field; a different
//     stored address is never overwritten. The job site is kept on the interpretation, separate from the customer.
export type JobItem = { moment_id: string | null; moment_name: string; quantity: number; unit: string; note: string | null; evidence?: string | null; [key: string]: unknown };
export type CatalogMoment = { id: string; name: string; unit: string };
export type JobMessage = { from: string; text: string };
export type JobRelation = 'ny_forfragan' | 'andring' | 'foljdfraga';
export type AddressClaim = { value: string | null; evidence: string | null } | null | undefined;

const norm = (s: string) => s.toLocaleLowerCase('sv').replace(/\s+/g, ' ').trim();
const STOP = new Set(['av', 'till', 'med', 'och', 'för', 'per', 'på', 'i', 'en', 'ett', 'st', 'ny', 'nya', 'nytt', 'byte', 'byta', 'montering', 'installation']);
const words = (s: string) => (norm(s).match(/[\p{L}\d]+/gu) ?? []).filter(w => !STOP.has(w) && w.length >= 3);
const stem = (w: string) => w.slice(0, Math.min(5, w.length));
const mentioned = (word: string, text: string) => words(text).some(t => stem(t) === stem(word) || t.startsWith(stem(word)));
// The words of a moment's name that its sibling does not have ("jordat" in "Byte till jordat uttag" vs "Byte av uttag").
const extra = (a: CatalogMoment, b: CatalogMoment) => { const other = new Set(words(b.name).map(stem)); return words(a.name).filter(w => !other.has(stem(w))); };
// Siblings: same unit and at least one shared significant word, i.e. variants of the same kind of work.
const siblings = (m: CatalogMoment, catalog: CatalogMoment[]) => catalog.filter(c => c.id !== m.id && c.unit === m.unit && words(c.name).some(w => words(m.name).map(stem).includes(stem(w))));
// A moment is supported against its sibling when every qualifier it adds was written by the customer.
const supported = (a: CatalogMoment, b: CatalogMoment, customerText: string) => extra(a, b).every(w => mentioned(w, customerText));
export function scopeToActiveJob(items: JobItem[], messages: JobMessage[], relation: JobRelation | string | null | undefined) {
  // A follow-up or a change keeps the job as it is; only a new job is scoped.
  if (relation !== 'ny_forfragan') return { items, dropped: [] as string[], unverified: [] as string[] };
  const lastFirm = messages.map(m => m.from !== 'kund').lastIndexOf(true);
  const customer = messages.map((m, i) => ({ ...m, i })).filter(m => m.from === 'kund');
  const recent = customer.filter(m => m.i > lastFirm);
  const active = recent.length ? recent : customer.slice(-1);
  const older = customer.filter(m => !active.includes(m));
  // Fail closed: a new job prices only items grounded in the active request. An item from an earlier job is left out;
  // an item without the customer's words is not priced but reported for a person to check. Assumptions (quantities,
  // travel) are not work lines and are not affected.
  const kept: JobItem[] = [], dropped: string[] = [], unverified: string[] = [];
  for (const item of items) {
    const e = norm(item.evidence ?? '');
    const inActive = e.length >= 4 && active.some(m => norm(m.text).includes(e));
    const inOlder = e.length >= 4 && older.some(m => norm(m.text).includes(e));
    if (inActive) kept.push(item); else if (inOlder) dropped.push(item.moment_name); else unverified.push(item.moment_name);
  }
  return { items: kept, dropped, unverified };
}

export function stabiliseMoments(items: JobItem[], catalog: CatalogMoment[], previous: JobItem[], customerText: string, latestCustomerText: string, relation?: JobRelation | string | null) {
  const byId = new Map(catalog.map(m => [m.id, m]));
  const changes: string[] = [];
  const taken = new Set(items.map(i => i.moment_id).filter(Boolean));
  const out = items.map(item => {
    const m = item.moment_id ? byId.get(item.moment_id) : undefined;
    if (!m) return item;
    const sibs = siblings(m, catalog);
    // Keep the earlier mapping of this kind of work unless the latest message names what is different.
    // mapping_changed: the model's statement that the latest message explicitly changes the kind of work (e.g. back to
    // ordinary outlets), which no qualifier word can show.
    const earlier = relation === 'ny_forfragan' || item['mapping_changed'] === true ? undefined : previous.map(p => p.moment_id && byId.get(p.moment_id))
      .find((p): p is CatalogMoment => !!p && sibs.includes(p) && !taken.has(p.id) && supported(p, m, customerText));
    if (earlier && !extra(m, earlier).some(w => mentioned(w, latestCustomerText))) {
      changes.push(`Behöll ${earlier.name} i stället för ${m.name}`);
      taken.add(earlier.id);
      return { ...item, moment_id: earlier.id, moment_name: earlier.name };
    }
    // Never upgrade to a variant with qualifiers the customer did not write.
    const plain = sibs.filter(s => !taken.has(s.id) && !supported(m, s, customerText) && supported(s, m, customerText))
      .sort((a, b) => extra(a, m).length - extra(b, m).length)[0];
    if (!plain) return item;
    changes.push(`Valde ${plain.name} i stället för ${m.name}: kunden nämnde inte ${extra(m, plain).join(', ')}`);
    taken.add(plain.id);
    return { ...item, moment_id: plain.id, moment_name: plain.name };
  });
  return { items: out, changes };
}

// An address claim counts only when its evidence is the customer's own words and names the street part of the value.
const street = (value: string) => norm(value.split(',')[0] ?? '');
function grounded(claim: AddressClaim, messages: JobMessage[]): string | null {
  const value = claim?.value?.trim() ?? '', e = norm(claim?.evidence ?? '');
  if (!value || !/\d/.test(street(value)) || e.length < 6 || !e.includes(street(value))) return null;
  return messages.some(m => m.from === 'kund' && norm(m.text).includes(e)) ? value : null;
}
export function addressUpdate(customerAddress: AddressClaim, jobAddress: AddressClaim, stored: string | null | undefined, messages: JobMessage[]) {
  const own = grounded(customerAddress, messages), site = grounded(jobAddress, messages);
  const current = (stored ?? '').trim();
  if (!own) return { own, save: null, conflict: null, site };
  if (!current) return { own, save: own, conflict: null, site };
  return { own, save: null, conflict: street(current) === street(own) ? null : own, site };
}
