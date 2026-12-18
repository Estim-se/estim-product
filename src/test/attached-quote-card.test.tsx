// LOOK_FIXES part estimate_label: the attached quote's card (the inbox's reply box and Hem share it) calls an
// estimate "Prisuppskattning #…". Only the shown text changes; the attachment name it was given stays as it is.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { Quote } from '@/lib/quote';

const fx = vi.hoisted(() => ({ parts: {} as Record<string, string[]> }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', data: { features: { on: [], parts: fx.parts, testCompany: true, testCompanies: true } } }) }));
import { AttachedQuoteCard, attachedQuoteTitle } from '@/components/estim/v2/attached-quote-card';

afterEach(() => { cleanup(); fx.parts = {}; });

const quote = (prisform: Quote['prisform']) => ({ nr: '1002', lines: [], owners: 1, addOn: false, prisform }) as unknown as Quote;

describe('the attached quote\'s name in the draft', () => {
  it('says Prisuppskattning for an estimate and Offert for a final quote', () => {
    expect(attachedQuoteTitle('Offert #1002', 'ungefar', true)).toBe('Prisuppskattning #1002');
    expect(attachedQuoteTitle('Offert #1002', 'fast', true)).toBe('Offert #1002');
    expect(attachedQuoteTitle('Offerten.pdf', 'ungefar', true)).toBe('Offerten.pdf');
  });

  it('is unchanged while the part is off', () => {
    expect(attachedQuoteTitle('Offert #1002', 'ungefar', false)).toBe('Offert #1002');
  });

  it('shows on the card, with the part on', () => {
    fx.parts = { LOOK_FIXES: ['estimate_label'] };
    render(<AttachedQuoteCard label="Offert #1002" quote={quote('ungefar')} onOpen={() => {}} onRemove={() => {}} />);
    expect(screen.getByText('Prisuppskattning #1002')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ta bort Prisuppskattning #1002' })).toBeTruthy();
    cleanup();
    fx.parts = {};
    render(<AttachedQuoteCard label="Offert #1002" quote={quote('ungefar')} onOpen={() => {}} />);
    expect(screen.getByText('Offert #1002')).toBeTruthy();
  });
});
