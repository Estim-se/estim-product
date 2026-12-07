import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react';
import { SendHelp } from '@/components/estim/wa-window-note';

vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: React.PropsWithChildren) => <a>{children}</a> }));

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('SendHelp deliberate hover', () => {
  it('cancels opening when the mouse only passes over the disabled send control', () => {
    vi.useFakeTimers();
    render(<SendHelp whatsapp reason="Utanför 24 timmar"><button disabled>Godkänn</button></SendHelp>);
    const trigger = screen.getByRole('button', { name: 'Varför Godkänn är avstängd' });
    fireEvent.mouseEnter(trigger);
    act(() => vi.advanceTimersByTime(100));
    fireEvent.mouseLeave(trigger);
    act(() => vi.runAllTimers());
    expect(screen.queryByText('WhatsApps 24-timmarsfönster')).toBeNull();
  });

  it('opens after sustained hover, without needing a click on Godkänn', () => {
    vi.useFakeTimers();
    render(<SendHelp whatsapp reason="Utanför 24 timmar"><button disabled>Godkänn</button></SendHelp>);
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Varför Godkänn är avstängd' }));
    expect(screen.queryByText('WhatsApps 24-timmarsfönster')).toBeNull();
    act(() => vi.advanceTimersByTime(700));
    expect(screen.getByText('WhatsApps 24-timmarsfönster')).toBeTruthy();
  });
});