// JOB_BANK (plan items 22 and 19, parts email and whatsapp, off by default): the craftsman is asked "Gör ni detta?"
// about work without a price that the bank does not say yes to, before the customer gets detail questions.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { FEATURE_FLAGS } from '../../supabase/functions/_shared/feature-flag';
import { NOT_NOW_DAYS, bankVerdict, entryCounts, entryCovers, jobAskNames, jobAskWarnings, jobBankState, readJobBank, splitByBank, withoutJobAsk } from '../../supabase/functions/_shared/job-bank';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { jobAnswers, jobAskVisible, jobBankStatus } from '@/lib/job-bank';
import { JobBankSettings } from '@/components/estim/job-bank-settings';
import { WorkspaceContext } from '@/components/estim/workspace-context';

const fx = vi.hoisted(() => ({ resolve: vi.fn(), save: vi.fn(async (_: unknown) => ({ ok: true })), list: vi.fn(), remove: vi.fn(async (_: unknown) => ({ ok: true })) }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', realStore: { resolvePriceGap: fx.resolve }, data: {} }) }));
vi.mock('@/lib/job-bank.functions', () => ({ saveJobBank: (input: unknown) => fx.save(input), listJobBank: () => fx.list(), deleteJobBank: (input: unknown) => fx.remove(input) }));
vi.mock('@tanstack/react-start', async orig => ({ ...(await orig<object>()), useServerFn: (fn: unknown) => fn }));
import { JobBankBox } from '@/components/estim/job-bank-box';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const bank = [{ name: 'Laddbox', does: true }, { name: 'Laddbox 22 kW', does: false }, { name: 'Solceller', does: false }];

describe('job bank rules', () => {
  it('is a test-mode flag per channel', () => {
    expect(FEATURE_FLAGS.JOB_BANK.parts).toEqual(['email', 'whatsapp']);
  });

  it('an entry covers an item when all its words are in the item; numbers must be the same', () => {
    expect(entryCovers('Laddbox', 'Installation av laddbox 11 kW')).toBe(true);
    expect(entryCovers('Laddbox', 'Installation av laddboxar')).toBe(true);
    expect(entryCovers('Laddbox 22 kW', 'Installation av laddbox 11 kW')).toBe(false);
    expect(entryCovers('Golvvärme', 'Byte av elcentral')).toBe(false);
    expect(entryCovers('av och', 'Byte av elcentral')).toBe(false);
  });

  it('the most specific entry decides: 11 kW is done, 22 kW is not, and unknown work is unknown', () => {
    expect(bankVerdict('Installation av laddbox 11 kW', bank)).toBe('gor');
    expect(bankVerdict('Installation av laddbox 22 kW', bank)).toBe('gor_inte');
    expect(bankVerdict('Montering av solceller på tak', bank)).toBe('gor_inte');
    expect(bankVerdict('Golvvärme i badrum', bank)).toBe('okant');
    expect(bankVerdict('Laddbox', [{ name: 'Laddbox', does: true }, { name: 'laddbox', does: false }])).toBe('gor_inte');
  });

  it('asks only about work the bank does not know; a no is declined without asking and a yes goes on as usual', () => {
    const split = splitByBank(['Installation av laddbox 11 kW', 'Installation av laddbox 22 kW', 'Golvvärme i badrum', 'golvvärme i badrum'], bank);
    expect(split).toEqual({ ask: ['Golvvärme i badrum'], no: ['Installation av laddbox 22 kW'] });
    expect(splitByBank(['Golvvärme'], [])).toEqual({ ask: ['Golvvärme'], no: [] });
  });

  it('every answer is saved in the bank, "Inte just nu" as a no that ends; "Inte just nu" and "Nej, aldrig" decline here', () => {
    expect(jobAnswers([
      { item: 'Golvvärme i badrum', name: ' Golvvärme ', choice: 'ja' },
      { item: 'Solceller på tak', name: 'Solceller', choice: 'aldrig' },
      { item: 'Byte av stolpe', name: 'Byte av stolpe', choice: 'inte_nu' },
    ])).toEqual({ bank: [{ name: 'Golvvärme', does: true }, { name: 'Solceller', does: false }, { name: 'Byte av stolpe', does: false, notNow: true }],
      declined: ['Solceller på tak', 'Byte av stolpe'] });
  });

  it('"Inte just nu" keeps the question away for 30 days in every case, also for another wording, and then asks again', () => {
    const now = new Date('2026-12-16T12:00:00Z');
    const notNow = [{ name: 'Byte av stolpe', does: false, askAgainAt: '2027-01-15T12:00:00Z' }];
    expect(NOT_NOW_DAYS).toBe(30);
    expect(splitByBank(['Byte av stolpe', 'Stolpe, byte av befintlig'], notNow, now)).toEqual({ ask: [], no: ['Byte av stolpe', 'Stolpe, byte av befintlig'] });
    expect(splitByBank(['Byte av stolpe'], notNow, new Date('2027-01-15T12:00:01Z'))).toEqual({ ask: ['Byte av stolpe'], no: [] });
    expect(entryCounts({ name: 'X', does: false, askAgainAt: 'inte en tid' }, now)).toBe(false);
    expect(entryCounts({ name: 'X', does: false, askAgainAt: null }, now)).toBe(true);
    // A yes never ends, and a passed "not now" does not hide a yes for the same work.
    expect(bankVerdict('Byte av stolpe', [{ name: 'Stolpe', does: true }, { name: 'Byte av stolpe', does: false, askAgainAt: '2026-12-01T00:00:00Z' }], now)).toBe('gor');
  });

  it('keeps the questions as draft warnings and reads them back', () => {
    const warn = [...jobAskWarnings(['Laddbox 22 kW', 'Golvvärme']), 'Kontrollera adressen'];
    expect(warn[0]).toBe('Gör ni detta: Laddbox 22 kW');
    expect(jobAskNames(warn)).toEqual(['Laddbox 22 kW', 'Golvvärme']);
    expect(withoutJobAsk(warn)).toEqual(['Kontrollera adressen']);
    expect(jobBankState({ job_bank_ask: ['A', 3, ''], job_bank_no: 'x' })).toEqual({ ask: ['A'], no: [] });
  });

  it('a bank that cannot be read is null, so nothing is asked', async () => {
    const db = (result: unknown) => ({ from: () => ({ select: () => ({ eq: async () => result }) }) });
    expect(await readJobBank(db({ data: null, error: { code: '42P01' } }), 'c1')).toBeNull();
    expect(await readJobBank(db({ data: [{ name: 'Laddbox', does: true }, { name: 3, does: true }], error: null }), 'c1')).toEqual([{ name: 'Laddbox', does: true, askAgainAt: null }]);
    expect(await readJobBank({ from: () => { throw new Error('x'); } }, 'c1')).toBeNull();
  });

  it('the box shows only for a covered channel and the empty, untouched draft', () => {
    const ws = (parts: string[]) => ({ data: { features: { on: [], parts: { JOB_BANK: parts }, testCompany: true, testCompanies: true } } });
    const draft = { text: '', edited: false, warn: ['Gör ni detta: Golvvärme'] };
    expect(jobAskVisible(ws(['email']), 'email', draft)).toEqual(['Golvvärme']);
    expect(jobAskVisible(ws(['email']), 'wa', draft)).toEqual([]);
    expect(jobAskVisible(ws([]), 'email', draft)).toEqual([]);
    expect(jobAskVisible(ws(['email']), 'email', { ...draft, text: 'Hej' })).toEqual([]);
    expect(jobAskVisible(ws(['email']), 'email', { ...draft, edited: true })).toEqual([]);
  });
});

describe('the box "Gör ni det här jobbet?"', () => {
  const names = ['Solceller på tak', 'Golvvärme i badrum', 'Byte av stolpe'];

  it('needs an answer per item, saves yes and never in the bank and declines not-now and never in this conversation', async () => {
    fx.resolve.mockImplementation(async (_id: string, save: () => Promise<void>) => { await save(); });
    const view = render(<JobBankBox threadId="t1" names={names} busy={false} />);
    const submit = view.getByRole('button', { name: 'Spara och fortsätt' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(view.getAllByLabelText('Nej, aldrig')[0]!);
    fireEvent.click(view.getAllByLabelText('Ja, det gör vi')[1]!);
    fireEvent.change(view.getAllByLabelText('Sparas som')[1]!, { target: { value: 'Golvvärme' } });
    expect(submit.disabled).toBe(true);
    fireEvent.click(view.getAllByLabelText('Inte just nu')[2]!);
    expect(view.getAllByLabelText('Sparas som')).toHaveLength(3);
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith({ data: { answers: [{ name: 'Solceller på tak', does: false }, { name: 'Golvvärme', does: true }, { name: 'Byte av stolpe', does: false, notNow: true }], source: 'svar' } }));
    expect(fx.resolve).toHaveBeenCalledWith('t1', expect.any(Function), { items: ['Solceller på tak', 'Byte av stolpe'], all: false });
  });

  it('declines nothing when every answer is yes, and says so when the save fails', async () => {
    fx.resolve.mockImplementation(async (_id: string, save: () => Promise<void>) => { await save(); });
    fx.save.mockResolvedValueOnce({ ok: false, reason: 'missing' } as never);
    const view = render(<JobBankBox threadId="t1" names={['Golvvärme i badrum']} busy={false} />);
    fireEvent.click(view.getByLabelText('Ja, det gör vi'));
    fireEvent.click(view.getByRole('button', { name: 'Spara och fortsätt' }));
    await waitFor(() => expect(view.getByRole('alert').textContent).toBe('Jobbanken är inte aktiverad i databasen ännu.'));
    expect(fx.resolve).toHaveBeenCalledWith('t1', expect.any(Function), undefined);
  });
});

describe('job bank in Inställningar', () => {
  const rows = [
    { id: '1', name: 'Laddbox', does: true, ask_again_at: null, source: 'svar', updated_at: '' },
    { id: '2', name: 'Solceller', does: false, ask_again_at: '2999-01-01T00:00:00Z', source: 'svar', updated_at: '' },
    { id: '3', name: 'Takarbete', does: false, ask_again_at: null, source: 'svar', updated_at: '' },
  ];
  const show = () => {
    fx.list.mockResolvedValue({ ok: true, rows });
    const workspace = { mode: 'real', data: { features: { parts: { JOB_BANK: ['email'] } } } } as never;
    return render(<QueryClientProvider client={new QueryClient()}><WorkspaceContext.Provider value={workspace}><JobBankSettings /></WorkspaceContext.Provider></QueryClientProvider>);
  };

  it('a row is Ja, Inte just nu (it has an end time) or Nej aldrig', () => {
    expect(rows.map(r => jobBankStatus(r))).toEqual(['ja', 'inte_nu', 'aldrig']);
    expect(jobBankStatus({ does: false, ask_again_at: '2000-01-01T00:00:00Z' })).toBe('inte_nu');
  });

  it('shows one answer at a time and counts each', async () => {
    const view = show();
    await waitFor(() => expect(view.getByText('Laddbox')).toBeTruthy());
    expect(view.getByRole('button', { name: 'Alla (3)' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(view.getByRole('button', { name: 'Inte just nu (1)' }));
    expect(view.queryByText('Laddbox')).toBeNull();
    expect(view.queryByText('Takarbete')).toBeNull();
    expect(view.getByLabelText('Svar för Solceller')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Gör vi inte (1)' }));
    expect(view.getByLabelText('Svar för Takarbete')).toBeTruthy();
    expect(view.queryByLabelText('Svar för Solceller')).toBeNull();
  });

  it('changes a job to any of the three answers', async () => {
    const view = show();
    await waitFor(() => expect(view.getByText('Takarbete')).toBeTruthy());
    fireEvent.change(view.getByLabelText('Svar för Takarbete'), { target: { value: 'ja' } });
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith({ data: { answers: [{ name: 'Takarbete', does: true }], source: 'manuell' } }));
    fireEvent.change(view.getByLabelText('Svar för Laddbox'), { target: { value: 'inte_nu' } });
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith({ data: { answers: [{ name: 'Laddbox', does: false, notNow: true }], source: 'manuell' } }));
    fireEvent.change(view.getByLabelText('Svar för Solceller'), { target: { value: 'aldrig' } });
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith({ data: { answers: [{ name: 'Solceller', does: false }], source: 'manuell' } }));
  });
});
