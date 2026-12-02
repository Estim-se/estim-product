import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Icon } from '../icon';
import type { StatusTone } from '@/lib/ui-status';

export type BtnVariant = 'primary' | 'light' | 'tonal' | 'dark' | 'link';

/** Filled button, never outline-only; at least 44px high. */
export function Btn({ variant = 'tonal', icon, className, type = 'button', children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: BtnVariant; icon?: string;
}) {
  const iconOnly = !children;
  return <button type={type} className={`v2-btn v2-btn-${variant}${iconOnly ? ' v2-btn-icon' : ''}${className ? ` ${className}` : ''}`} {...rest}>
    {icon && <Icon name={icon} />}{children}
  </button>;
}

export function Pill({ icon, tone, grey, children }: { icon?: string; tone?: StatusTone; grey?: boolean; children: ReactNode }) {
  const toneClass = tone && tone !== 'neutral' ? ` v2-pill-${tone}` : grey ? ' v2-pill-grey' : '';
  return <span className={`v2-pill${toneClass}`}>{icon && <Icon name={icon} />}{children}</span>;
}

export function initials(name: string) {
  return name.trim().split(/\s+/).map(word => word[0] ?? '').slice(0, 2).join('').toUpperCase() || '?';
}

/** A stable soft pastel per name, so the same person keeps the same colour. */
export function avatarTone(name: string) {
  let sum = 0;
  for (const char of name) sum = (sum + char.charCodeAt(0)) % 997;
  return sum % 5;
}

export function Avatar({ name }: { name: string }) {
  return <span className="v2-avatar" data-tone={avatarTone(name)} aria-hidden="true">{initials(name)}</span>;
}

export function ApprovalPanel({ text, onSend, onEdit, sending }: {
  text: ReactNode; onSend: () => void; onEdit: () => void; sending?: boolean;
}) {
  return <div className="v2-approval">
    <p className="v2-approval-text">{text}</p>
    <div className="v2-approval-actions">
      <Btn variant="dark" onClick={onEdit}>Ändra</Btn>
      <Btn variant="light" onClick={onSend} disabled={sending}>Skicka</Btn>
    </div>
  </div>;
}

export function Progress({ done, total, label }: { done: number; total: number; label: string }) {
  const safeTotal = Math.max(0, Math.floor(total));
  const safeDone = Math.min(safeTotal, Math.max(0, Math.floor(done)));
  return <div className="v2-progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={safeTotal} aria-valuenow={safeDone}>
    {Array.from({ length: safeTotal }, (_, index) => <span key={index} className="v2-progress-seg" data-done={index < safeDone} />)}
  </div>;
}

export function EmptyState({ title, text, action }: { title: string; text?: string; action?: ReactNode }) {
  return <div className="v2-empty"><h3>{title}</h3>{text && <p>{text}</p>}{action}</div>;
}
