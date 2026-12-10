// Browser-safe rule for when the company's mailbox may stand in as the company's e-mail address.

/**
 * The address of the company's mailbox, only while it is connected. A disconnected mailbox keeps its row for a later
 * reconnect but is no longer the company's address; the same rule as the sent quote's snapshot on the server
 * (quote-delivery.server.ts), so the preview and the sent quote never show different addresses.
 */
export function connectedMailboxAddress(connection: { email: string; status: string } | null | undefined): string {
  return connection && connection.status === 'active' ? connection.email : '';
}
