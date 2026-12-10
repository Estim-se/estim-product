import { describe, expect, it } from 'vitest';
import { connectedMailboxAddress } from '@/lib/connected-mailbox';

describe('connectedMailboxAddress', () => {
  it('gives the address only while the mailbox is connected', () => {
    expect(connectedMailboxAddress({ email: 'info@firma.se', status: 'active' })).toBe('info@firma.se');
    expect(connectedMailboxAddress({ email: 'info@firma.se', status: 'revoked' })).toBe('');
    expect(connectedMailboxAddress({ email: 'info@firma.se', status: 'expired' })).toBe('');
    expect(connectedMailboxAddress(null)).toBe('');
    expect(connectedMailboxAddress(undefined)).toBe('');
  });
});
