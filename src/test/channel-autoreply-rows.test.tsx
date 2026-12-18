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
    expect(onChange).toHaveBeenCalledWith({ channel: 'email', mode: 'always', leadMinutes: null, waitMinutes: 120, quietFrom: null, quietTo: null });
  });
  it('on: waiting for a manual reply first switches to the timed mode', () => {
    const onChange = vi.fn();
    render(<ChannelAutoReplyRows setting={email('always')} isOwner onChange={onChange} />);
    expect(screen.getByText('AI:n svarar direkt.')).toBeDefined();
    fireEvent.click(screen.getByRole('switch', { name: 'Vänta in ett manuellt svar först' }));
    expect(onChange).toHaveBeenCalledWith({ channel: 'email', mode: 'deadline', leadMinutes: null, waitMinutes: 120, quietFrom: null, quietTo: null });
  });
  it('timed mode shows hours and minutes under Vänta and saves changed values', () => {
    const onChange = vi.fn();
    render(<ChannelAutoReplyRows setting={email('deadline', 90)} isOwner onChange={onChange} />);
    const hours = screen.getByLabelText('Timmar utan svar') as HTMLInputElement;
    const mins = screen.getByLabelText('Minuter utan svar') as HTMLInputElement;
    expect(hours.value).toBe('1');
    expect(mins.value).toBe('30');
    expect(screen.getByText('Vänta')).toBeDefined();
    expect(screen.queryByText('Om ingen har svarat inom')).toBeNull();
    // Hours and minutes stay wrapped together inside one nowrap group.
    const group = hours.closest('.whitespace-nowrap');
    expect(group).not.toBeNull();
    expect(group?.contains(mins)).toBe(true);
    expect(group?.textContent).toContain('timmar');
    expect(group?.textContent).toContain('minuter');
    fireEvent.change(hours, { target: { value: '3' } });
    expect(onChange).toHaveBeenCalledWith({ channel: 'email', mode: 'deadline', leadMinutes: null, waitMinutes: 210, quietFrom: null, quietTo: null });
    fireEvent.change(mins, { target: { value: '45' } });
    expect(onChange).toHaveBeenLastCalledWith({ channel: 'email', mode: 'deadline', leadMinutes: null, waitMinutes: 105, quietFrom: null, quietTo: null });
  });
  it('turning the main switch off from the timed mode turns auto-reply off', () => {
    const onChange = vi.fn();
    render(<ChannelAutoReplyRows setting={email('deadline')} isOwner onChange={onChange} />);
    fireEvent.click(screen.getByRole('switch', { name: 'AI svarar själv på mejl' }));
    expect(onChange).toHaveBeenCalledWith({ channel: 'email', mode: 'off', leadMinutes: null, waitMinutes: 120, quietFrom: null, quietTo: null });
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
  it('the wait explanation names no fixed time, since it is read before the time is chosen', async () => {
    render(<ChannelAutoReplyRows setting={email('always', 150)} isOwner onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mer om vänta in ett manuellt svar först' }));
    const text = (await screen.findByText(/den tid du väljer/)).textContent ?? '';
    expect(text).not.toMatch(/\d/);
  });
  it('a member sees the choices but cannot change them', () => {
    const onChange = vi.fn();
    render(<ChannelAutoReplyRows setting={email('always')} isOwner={false} onChange={onChange} />);
    expect(screen.getByText('Bara ägaren kan ändra de här inställningarna.')).toBeDefined();
    for (const control of screen.getAllByRole('switch')) { expect((control as HTMLButtonElement).disabled).toBe(true); fireEvent.click(control); }
    expect(onChange).not.toHaveBeenCalled();
  });
  it('quiet hours: switching on uses 21:00 to 07:00', () => {
    const onChange = vi.fn();
    render(<ChannelAutoReplyRows setting={email('always')} isOwner onChange={onChange} />);
    expect(screen.getByText('Svar skickas dygnet runt.')).toBeDefined();
    fireEvent.click(screen.getByRole('switch', { name: 'Inga autosvar mellan vissa tider' }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ quietFrom: 1260, quietTo: 420 }));
  });
  it('quiet hours: uses Tysta mellan with 24h Swedish clocks wrapped with och', () => {
    const onChange = vi.fn();
    render(<ChannelAutoReplyRows setting={{ ...email('always'), quietFrom: 1260, quietTo: 420 }} isOwner onChange={onChange} />);
    expect(screen.getByText('Tysta mellan')).toBeDefined();
    const from = screen.getByLabelText('Inga autosvar från') as HTMLInputElement;
    const to = screen.getByLabelText('Inga autosvar till') as HTMLInputElement;
    expect(from.type).toBe('text');
    expect(to.type).toBe('text');
    expect(from.value).toBe('21:00');
    expect(to.value).toBe('07:00');
    const group = from.closest('.whitespace-nowrap');
    expect(group).not.toBeNull();
    expect(group?.contains(to)).toBe(true);
    expect(group?.textContent).toContain('och');
    fireEvent.change(from, { target: { value: '25:00' } });
    expect(screen.getByRole('alert').textContent).toContain('24-timmarsformat');
    expect(onChange).not.toHaveBeenCalled();
  });
  it('quiet hours: a period outside 30 minutes to 12 hours is shown as an error and not saved', () => {
    const onChange = vi.fn();
    render(<ChannelAutoReplyRows setting={{ ...email('always'), quietFrom: 1260, quietTo: 420 }} isOwner onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Inga autosvar till'), { target: { value: '21:10' } });
    expect(screen.getByRole('alert').textContent).toContain('30 minuter och 12 timmar');
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Inga autosvar till'), { target: { value: '06:00' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ quietFrom: 1260, quietTo: 360 }));
  });
});

describe('WhatsApp auto-reply rows', () => {
  const wa = (o: Partial<ChannelAutoReplySetting> = {}): ChannelAutoReplySetting => ({ channel: 'whatsapp', mode: 'deadline', leadMinutes: null, waitMinutes: 120, ...o });
  it('waits like email, in hours and minutes', () => {
    const onChange = vi.fn();
    render(<ChannelAutoReplyRows setting={wa()} isOwner onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Timmar utan svar'), { target: { value: '10' } });
    expect(onChange).toHaveBeenCalledWith({ channel: 'whatsapp', mode: 'deadline', leadMinutes: null, waitMinutes: 600, quietFrom: null, quietTo: null });
  });
  it('more than 22 hours becomes 22 hours, with the reason', () => {
    const onChange = vi.fn();
    render(<ChannelAutoReplyRows setting={wa()} isOwner onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Timmar utan svar'), { target: { value: '25' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ waitMinutes: 1320 }));
    expect(screen.getByRole('status').textContent).toContain('24 timmar');
  });
});
