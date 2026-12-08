import { afterEach, describe, expect, it } from 'vitest';
import { conversationIdFrom, rememberConversationLink, takeConversationLink } from '@/components/estim/conversation-link';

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
