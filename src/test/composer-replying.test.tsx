// "Svarar på: …" in the reply box (LOOK_FIXES part replying_in_box, new look, real company): with several jobs in the
// conversation the line stands inside the box, under the AI's summary row and above the text. Off: the box has no such line.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { createRealStore } from '@/lib/real-store';
import { initialThreads } from '@/data/inbox';

const fx = vi.hoisted(() => ({
  store: null as ReturnType<typeof import('@/lib/real-store').createRealStore> | null,
  data: null as Record<string, unknown> | null,
  cases: 2,
}));
vi.mock('@/components/estim/store-provider', () => ({
  useEstim: () => {
    const store = fx.store;
    if (!store) throw new Error('Missing store');
    return { state: useSyncExternalStore(store.subscribe, store.getSnapshot), actions: store.actions };
  },
}));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', data: fx.data, realStore: fx.store, mutate: async () => null }) }));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => true }));
vi.mock('@/components/estim/draft-tools', () => ({ DraftTools: () => null }));
vi.mock('@/components/estim/portal-choice-box', () => ({ PortalChoiceBox: () => null }));
// The conversation's cases are derived elsewhere (case-conversations tests); here only where the line is put.
vi.mock('@/components/estim/case-conversation', async importOriginal => {
  const real = await importOriginal<typeof import('@/components/estim/case-conversation')>();
  return {
    ...real,
    useCaseConversation: (t: { id: string; job: string } | undefined) => t ? {
      cases: Array.from({ length: fx.cases }, (_, i) => ({ ...t, id: `${t.id}-${i}` })),
      drafting: { ...t, job: 'Trädfällning', case: null, q: { nr: '1009' } },
    } : null,
  };
});
import { Composer } from '@/components/estim/composer';

afterEach(() => { cleanup(); fx.store = null; fx.data = null; fx.cases = 2; });

function mount(parts: Record<string, string[]>) {
  const store = createRealStore();
  store.connect(vi.fn(async () => null), async () => {});
  fx.store = store;
  fx.data = { company: { hourly_rate_ex_vat: 600 }, moments: [], drafts: [], features: { on: [], parts, testCompany: true, testCompanies: true } };
  const t = initialThreads()[0];
  if (!t) throw new Error('Missing fixture');
  store.actions.update(s => {
    s.threads = [{ ...t, ch: 'email', q: null, why: 'Kunden frågar om ett nytt jobb.', msgs: [{ from: 'kund', text: 'Kan ni fälla ett träd?', time: '10:00' }] }];
    s.drafts[t.id] = { text: 'Hej!', v: 'std', ch: 'email', att: [], edited: false };
  });
  function Live() {
    const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
    const thread = state.threads[0];
    return thread ? <Composer thread={thread} /> : null;
  }
  render(<Live />);
}

describe('"Svarar på" in the reply box', () => {
  it('stands under the AI\'s summary row and above the text when the part is on', () => {
    mount({ LOOK_FIXES: ['replying_in_box'] });
    const line = document.querySelector('.composer > .case-replying');
    expect(line?.textContent).toBe('Svarar på: Trädfällning #1009');
    expect(line?.previousElementSibling?.classList.contains('cmp-h')).toBe(true);
    expect(line?.nextElementSibling?.classList.contains('cmp-b')).toBe(true);
  });

  it('is not in the box while the part is off', () => {
    mount({ LOOK_FIXES: ['draft_height'] });
    expect(document.querySelector('.composer .case-replying')).toBeNull();
  });

  it('is not shown for a conversation with one job', () => {
    fx.cases = 1;
    mount({ LOOK_FIXES: ['replying_in_box'] });
    expect(document.querySelector('.composer .case-replying')).toBeNull();
  });
});
