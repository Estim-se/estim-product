/** Messages must be in conversation order (oldest first), as supplied by the shared loaders. */
export function canUseAiDraft(messages: readonly { from: string }[]): boolean {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (!message || message.from === 'sys' || message.from === 'system') continue;
    return message.from === 'kund';
  }
  return false;
}

export const AI_DRAFT_REFUSAL = 'AI kan bara skriva ett svar när kunden har skrivit det senaste meddelandet.';