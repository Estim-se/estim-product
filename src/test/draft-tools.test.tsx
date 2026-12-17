import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'demo' }) }));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { drafts: {} } }) }));
vi.mock(import('@tanstack/react-start'), async (importOriginal) => ({ ...(await importOriginal()), useServerFn: ((fn: unknown) => fn) as never }));
import { DraftToolRow, WarningChecklist, useWarningChecks, type DraftTool } from '@/components/estim/draft-tools';
afterEach(cleanup);
const entries: DraftTool[] = [
  { id: 'questions', label: 'Frågor', icon: null, content: <p>Frågeinnehåll</p>, progress: { answered: 2, total: 2 } },
  { id: 'visit', label: 'Platsbesök', icon: null, attentionKey: 'scope-1', content: <input aria-label="Vald tid" /> },
  { id: 'warnings', label: 'Kontrollera', icon: null, count: 2, content: <p>Kontrollera dokumentet</p> },
  { id: 'person', label: 'Sparad text', icon: null, content: <p>Sparad text</p> },
];
function Checks({ text = 'original', warnings = ['Kontrollera måttet', 'Kontrollera tiden'] }: { text?: string; warnings?: string[] }) {
  const key = JSON.stringify([text, warnings]);
  const checks = useWarningChecks(key, warnings);
  return <DraftToolRow warningKey={key} entries={[{ id: 'warnings', label: 'Kontrollera', icon: null, count: checks.remaining, done: checks.remaining === 0,
    content: <WarningChecklist warnings={warnings} checked={checks.checked} toggle={checks.toggle} /> }]} />;
}
describe('warning checks', () => {
  it('counts remaining, folds on the final check and allows reopening and undoing', () => {
    render(<Checks />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Kontrollera måttet' }));
    expect(screen.getByRole('button', { name: 'Kontrollera 1' })).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Kontrollera tiden' }));
    const button = screen.getByRole('button', { name: 'Kontrollera Klart' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(screen.getByRole('checkbox', { name: 'Kontrollera tiden' })).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Kontrollera tiden' }));
    expect(screen.getByRole('button', { name: 'Kontrollera 1' }).getAttribute('aria-expanded')).toBe('true');
  });
  it('invalidates checks on new text or new warnings without changing the supplied warnings', () => {
    const warnings = ['Kontrollera måttet', 'Kontrollera tiden'];
    const view = render(<Checks warnings={warnings} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Kontrollera måttet' }));
    view.rerender(<Checks text="new draft" warnings={warnings} />);
    expect(screen.getByRole('button', { name: 'Kontrollera 2' })).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Kontrollera måttet' }));
    view.rerender(<Checks text="new draft" warnings={['Ny kontrollpunkt']} />);
    expect((screen.getByRole('checkbox', { name: 'Ny kontrollpunkt' }) as HTMLInputElement).checked).toBe(false);
    expect(warnings).toEqual(['Kontrollera måttet', 'Kontrollera tiden']);
  });
  it('does not restore old checks when the draft or warnings return to their earlier value', () => {
    const view = render(<Checks />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Kontrollera måttet' }));
    view.rerender(<Checks text="changed" />);
    view.rerender(<Checks />);
    expect(screen.getByRole('button', { name: 'Kontrollera 2' })).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Kontrollera måttet' }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Kontrollera måttet' }));
    view.rerender(<Checks warnings={['Ny kontrollpunkt']} />);
    view.rerender(<Checks />);
    expect(screen.getByRole('button', { name: 'Kontrollera 2' })).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Kontrollera måttet' }) as HTMLInputElement).checked).toBe(false);
  });
});
describe('compact draft support', () => {
  it('shows answered questions out of the total instead of a checkmark', () => {
    const view = render(<DraftToolRow entries={entries} />);
    expect(screen.getByRole('button', { name: 'Frågor 2 av 2 besvarade' }).textContent).toBe('Frågor2/2');
    view.rerender(<DraftToolRow entries={entries.map(e => e.id === 'questions' ? { ...e, progress: { answered: 1, total: 2 } } : e)} />);
    expect(screen.getByRole('button', { name: 'Frågor 1 av 2 besvarade' }).textContent).toBe('Frågor1/2');
    expect(screen.queryByText('✓')).toBeNull();
  });
  it('keeps the visit marked when opening, closing and changing scope until a choice removes the entry', () => {
    const view = render(<DraftToolRow entries={entries} />);
    expect(screen.getByRole('img', { name: 'Val behövs' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Platsbesök/ }));
    expect(screen.getByRole('img', { name: 'Val behövs' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stäng platsbesök' }));
    expect(screen.getByRole('img', { name: 'Val behövs' })).toBeTruthy();
    view.rerender(<DraftToolRow entries={entries.map(e => e.id === 'visit' ? { ...e, attentionKey: 'scope-2' } : e)} />);
    expect(screen.getByRole('img', { name: 'Val behövs' })).toBeTruthy();
    view.rerender(<DraftToolRow entries={entries.filter(e => e.id !== 'visit')} />);
    expect(screen.queryByRole('img', { name: 'Val behövs' })).toBeNull();
  });
  it('keeps a handled visit in the row with a check instead of the choice mark', () => {
    render(<DraftToolRow entries={entries.map(e => e.id === 'visit' ? { id: e.id, label: e.label, icon: null, done: true, content: e.content } : e)} />);
    expect(screen.getByRole('button', { name: 'Platsbesök Klart' })).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'Val behövs' })).toBeNull();
  });
  it('opens a choice that holds the draft back before the warnings, and lets it be closed', () => {
    const withCase: DraftTool[] = [{ id: 'case', label: 'Nytt jobb', icon: null, attentionKey: 'c2', content: <p>Välj för jobbet</p> }, ...entries];
    render(<DraftToolRow entries={withCase} warningKey="first" openFirst="case" />);
    expect(screen.getByRole('button', { name: /Nytt jobb/ }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: /Kontrollera 2/ }).getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Stäng nytt jobb' }));
    expect(screen.getByText('Välj för jobbet').closest('[hidden]')).not.toBeNull();
    expect(screen.getAllByRole('img', { name: 'Val behövs' })).toHaveLength(2);
  });
  it('opens only one panel and preserves input when switching panels', () => {
    render(<DraftToolRow entries={entries} />);
    fireEvent.click(screen.getByRole('button', { name: /Platsbesök/ }));
    fireEvent.change(screen.getByLabelText('Vald tid'), { target: { value: '13:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sparad text' }));
    expect(screen.getByLabelText('Vald tid').closest('[hidden]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Platsbesök/ }));
    expect((screen.getByLabelText('Vald tid') as HTMLInputElement).value).toBe('13:30');
    expect(screen.getByRole('button', { name: 'Sparad text' }).getAttribute('aria-expanded')).toBe('false');
  });
  it('folds warnings without removing them and reopens changed warnings', () => {
    const view = render(<DraftToolRow entries={entries} warningKey="first" />);
    expect(screen.getByRole('button', { name: /Kontrollera 2/ }).getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Stäng kontrollera' }));
    expect(screen.getByText('Kontrollera dokumentet').closest('[hidden]')).not.toBeNull();
    expect(screen.getByRole('button', { name: /Kontrollera 2/ }).getAttribute('aria-expanded')).toBe('false');
    view.rerender(<DraftToolRow entries={entries} warningKey="changed" />);
    expect(screen.getByRole('button', { name: /Kontrollera 2/ }).getAttribute('aria-expanded')).toBe('true');
  });
  it('allows closing via the same button and shows no unavailable controls', () => {
    render(<DraftToolRow entries={entries.slice(0, 1)} />);
    expect(screen.queryByRole('button', { name: 'Platsbesök' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Frågor/ }));
    fireEvent.click(screen.getByRole('button', { name: /Frågor/ }));
    expect(screen.getByText('Frågeinnehåll').closest('[hidden]')).not.toBeNull();
  });
});
