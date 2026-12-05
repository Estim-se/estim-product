import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChannelAutoReplyRows } from '@/components/estim/channel-autoreply-settings';
import type { ChannelAutoReplySetting } from '@/lib/channel-autoreply';

afterEach(cleanup);
const email = (mode: ChannelAutoReplySetting['mode'], waitMinutes: number | null = 120): ChannelAutoReplySetting => ({ channel: 'email', mode, leadMinutes: null, waitMinutes });

describe('Mejl auto-reply rows', () => {
  it('off shows one switch; turning it on replies directly', () => {
    const onChange = vi.fn();
    render(<ChannelAutoReplyRows setting={email('off')} isOwner onChange={onChange} />);
    expect(screen.getAllByRole('switch')).toHaveLength(1);
    const main = screen.getByRole('switch', { name: 'AI svarar själv på mejl' });
    expect(main.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(main);
    expect(onChange).toHaveBeenCalledWith({ channel: 'email', mode: 'always', leadMinutes: null, waitMinutes: 120 });
  });
  it('on: waiting for a manual reply first switches to the timed mode', () => {
    const onChange = vi.fn();
    render(<ChannelAutoReplyRows setting={email('always')} isOwner onChange={onChange} />);
    expect(screen.getByText('AI:n svarar direkt.')).toBeDefined();
    fireEvent.click(screen.getByRole('switch', { name: 'Vänta in ett manuellt svar först' }));
    expect(onChange).toHaveBeenCalledWith({ channel: 'email', mode: 'deadline', leadMinutes: null, waitMinutes: 120 });
  });
  it('timed mode shows the minutes and saves a changed value', () => {
    const onChange = vi.fn();
    render(<ChannelAutoReplyRows setting={email('deadline', 90)} isOwner onChange={onChange} />);
    const input = screen.getByLabelText('Minuter utan svar') as HTMLInputElement;
    expect(input.value).toBe('90');
    fireEvent.change(input, { target: { value: '180' } });
    expect(onChange).toHaveBeenCalledWith({ channel: 'email', mode: 'deadline', leadMinutes: null, waitMinutes: 180 });
  });
  it('turning the main switch off from the timed mode turns auto-reply off', () => {
    const onChange = vi.fn();
    render(<ChannelAutoReplyRows setting={email('deadline')} isOwner onChange={onChange} />);
    fireEvent.click(screen.getByRole('switch', { name: 'AI svarar själv på mejl' }));
    expect(onChange).toHaveBeenCalledWith({ channel: 'email', mode: 'off', leadMinutes: null, waitMinutes: 120 });
  });
  it('the info button opens its explanation on click', async () => {
    render(<ChannelAutoReplyRows setting={email('off')} isOwner onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mer om ai svarar själv på mejl' }));
    expect(await screen.findByText(/skickas aldrig automatiskt/)).toBeDefined();
  });
  it('each info button follows its label text, before the switch', () => {
    render(<ChannelAutoReplyRows setting={email('always')} isOwner onChange={vi.fn()} />);
    for (const [label, info] of ([['AI svarar själv på mejl', 'Mer om ai svarar själv på mejl'], ['Vänta in ett manuellt svar först', 'Mer om vänta in ett manuellt svar först']] as const)) {
      const button = screen.getByRole('button', { name: info });
      expect(button.previousElementSibling?.textContent).toBe(label);
      expect(button.compareDocumentPosition(screen.getByRole('switch', { name: label })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(button.closest('.grow')).not.toBeNull();
    }
  });
  it('a member sees the choices but cannot change them', () => {
    const onChange = vi.fn();
    render(<ChannelAutoReplyRows setting={email('always')} isOwner={false} onChange={onChange} />);
    expect(screen.getByText('Bara ägaren kan ändra de här inställningarna.')).toBeDefined();
    for (const control of screen.getAllByRole('switch')) { expect((control as HTMLButtonElement).disabled).toBe(true); fireEvent.click(control); }
    expect(onChange).not.toHaveBeenCalled();
  });
});
