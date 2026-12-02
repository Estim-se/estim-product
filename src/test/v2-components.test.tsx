import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Page, Section, Tile, Btn, Pill, Avatar, ApprovalPanel, Progress, EmptyState, Sheet, initials, avatarTone } from '@/components/estim/v2';

describe('v2 building blocks', () => {
  it('Page renders the title as the page heading with actions', () => {
    render(<Page title="Hej Kim!" subtitle="3 väntar på ditt ja" actions={<Btn variant="primary">Ny förfrågan</Btn>}><p>innehåll</p></Page>);
    expect(screen.getByRole('heading', { level: 1, name: 'Hej Kim!' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ny förfrågan' })).toBeInTheDocument();
  });

  it('Section names its region with the count before the label', () => {
    render(<Section id="waiting" label="väntar på ditt ja" count={3} action={<Btn variant="link">Visa alla</Btn>}><Tile>rad</Tile></Section>);
    const region = screen.getByRole('region', { name: '3 väntar på ditt ja' });
    expect(region).toBeInTheDocument();
    expect(region.querySelector('.v2-count')?.textContent).toBe('3');
  });

  it('every Btn variant is a filled 44px button, never outline-only', () => {
    for (const variant of ['primary', 'light', 'tonal', 'dark', 'link'] as const) {
      const { unmount } = render(<Btn variant={variant}>Knapp</Btn>);
      const button = screen.getByRole('button', { name: 'Knapp' });
      expect(button).toHaveClass('v2-btn', `v2-btn-${variant}`);
      expect(button.className).not.toMatch(/outline/);
      expect(button).toHaveAttribute('type', 'button');
      unmount();
    }
    const css = readFileSync(resolve(__dirname, '../styles/v2.css'), 'utf8');
    expect(css).toMatch(/\.ui-v2 \.v2-btn \{[^}]*min-height: 44px/);
  });

  it('icon-only Btn keeps its accessible name', () => {
    render(<Btn icon="plus" aria-label="Ny förfrågan" />);
    expect(screen.getByRole('button', { name: 'Ny förfrågan' })).toHaveClass('v2-btn-icon');
  });

  it('ApprovalPanel says Skicka and Ändra', () => {
    const onSend = vi.fn(); const onEdit = vi.fn();
    render(<ApprovalPanel text="Svar till Linda Ek" onSend={onSend} onEdit={onEdit} />);
    fireEvent.click(screen.getByRole('button', { name: 'Skicka' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ändra' }));
    expect(onSend).toHaveBeenCalledOnce();
    expect(onEdit).toHaveBeenCalledOnce();
  });

  it('Progress reports done steps and clamps them', () => {
    render(<Progress done={7} total={5} label="Granskade steg" />);
    const bar = screen.getByRole('progressbar', { name: 'Granskade steg' });
    expect(bar).toHaveAttribute('aria-valuenow', '5');
    expect(bar.querySelectorAll('[data-done="true"]')).toHaveLength(5);
  });

  it('Pill, Avatar and EmptyState render their text', () => {
    render(<><Pill icon="mail">E-post</Pill><Avatar name="Anna Berg" /><EmptyState title="Inget väntar" /></>);
    expect(screen.getByText('E-post')).toBeInTheDocument();
    expect(screen.getByText('AB')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Inget väntar' })).toBeInTheDocument();
  });

  it('initials and avatar tone are stable', () => {
    expect(initials('anna berg')).toBe('AB');
    expect(initials('  ')).toBe('?');
    expect(avatarTone('Anna Berg')).toBe(avatarTone('Anna Berg'));
  });

  it('Sheet is a named dialog that closes on Escape and the close button', () => {
    const onOpenChange = vi.fn();
    render(<Sheet open onOpenChange={onOpenChange} title="Granska"><p>innehåll</p></Sheet>);
    const dialog = screen.getByRole('dialog', { name: 'Granska' });
    expect(dialog).toHaveClass('ui-v2');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Stäng' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
