// Browser-safe view of the server flag ANBUD_ENABLED: loadWorkspace reports it, and every Anbud entry in the app
// (navigation, Hem, onboarding, the /anbud route) is shown only when the server said it is on.
export function anbudVisible(workspace: { data?: { anbudEnabled?: boolean } | null } | null | undefined): boolean {
  return workspace?.data?.anbudEnabled === true;
}
