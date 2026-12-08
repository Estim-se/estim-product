// Invitee names (flag INVITEE_NAMES): only the boolean reaches the browser, which shows the name fields when it is on.
import { createServerFn } from '@tanstack/react-start';

export const getInviteeNamesFlag = createServerFn({ method: 'POST' }).handler(async () => {
  const { inviteeNamesEnabled } = await import('./invitee-name.server');
  return { enabled: inviteeNamesEnabled() };
});
