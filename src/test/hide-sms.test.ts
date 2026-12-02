import { describe, expect, it } from 'vitest';
import { hideSmsThreads } from '@/lib/hide-sms';
describe('hideSmsThreads', () => {
  it('hides SMS threads and threads with an SMS draft, keeps others', () => {
    const t = [{ id: 'a', ch: 'sms' }, { id: 'b', ch: 'samtal' }, { id: 'c', ch: 'wa' }, { id: 'd', ch: 'email' }];
    expect(hideSmsThreads(t, { b: { ch: 'sms' }, c: { ch: 'wa' } }).map(x => x.id)).toEqual(['c', 'd']);
  });
});
