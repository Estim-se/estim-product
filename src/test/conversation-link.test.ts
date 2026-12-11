import { afterEach, describe, expect, it } from 'vitest';
import { conversationIdFrom, rememberConversationLink, takeConversationLink } from '@/components/estim/conversation-link';

import { requestPriceGapFocus, takePriceGapFocus } from '@/components/estim/price-gap-focus';

const ID = '0b5f8a52-3c1d-4e8f-9a6b-1d2e3f4a5b6c';

describe('conversation links', () => {
  afterEach(() => sessionStorage.clear());

  it('accepts only a conversation id', () => {
    expect(conversationIdFrom(ID.toUpperCase())).toBe(ID);
    expect(conversationIdFrom('javascript:alert(1)')).toBeUndefined();
    expect(conversationIdFrom(`${ID}/../x`)).toBeUndefined();
    expect(conversationIdFrom(42)).toBeUndefined();
  });

  it('remembers a link opened while signed out once, for 30 minutes', () => {
    rememberConversationLink(ID, 1_000);
    expect(takeConversationLink(1_000 + 29 * 60_000)).toBe(ID);
    expect(takeConversationLink(1_000 + 29 * 60_000)).toBeNull();
    rememberConversationLink(ID, 1_000);
    expect(takeConversationLink(1_000 + 31 * 60_000)).toBeNull();
  });
});


describe('price-notice focus', () => {
  afterEach(() => sessionStorage.clear());
  it('keeps the target across sign-in and consumes it only for the requested conversation', () => {
    requestPriceGapFocus(ID, 1_000);
    rememberConversationLink(ID, 1_000);
    expect(takePriceGapFocus('another-company-thread', 2_000)).toBe(false);
    expect(takeConversationLink(2_000)).toBe(ID);
    expect(takePriceGapFocus(ID, 2_000)).toBe(true);
    expect(takePriceGapFocus(ID, 2_000)).toBe(false);
  });
  it('does not focus on ordinary conversation links', () => {
    rememberConversationLink(ID, 1_000);
    expect(takePriceGapFocus(ID, 2_000)).toBe(false);
  });
  it('expires after 30 minutes and rejects a future timestamp', () => {
    requestPriceGapFocus(ID, 1_000);
    expect(takePriceGapFocus(ID, 1_000 + 30 * 60_000)).toBe(false);
    requestPriceGapFocus(ID, 2_000);
    expect(takePriceGapFocus(ID, 1_000)).toBe(false);
  });
});
