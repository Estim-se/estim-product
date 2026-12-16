/** The Admin Support Mode entry route (src/routes/kundvy.$companyId.tsx) and everything under it. Browser-safe. */
export function isSupportPath(pathname: string): boolean {
  return pathname === '/kundvy' || pathname.startsWith('/kundvy/');
}

/**
 * The customer's pages a support visit may show: Hem, Inkorg, Offerter, Inställningar and Kanaler, plus the support
 * tools and the entry route. Every other page (Administration, Anbud, Samtal, onboarding, sign-in) acts for the
 * signed-in person's own company, so it is not shown while a customer company is open.
 */
const OPEN = ['/inkorg', '/offerter', '/installningar', '/kanaler', '/supportverktyg'] as const;
export function supportPageOpen(pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return path === '/' || isSupportPath(path) || OPEN.some(open => path === open || path.startsWith(`${open}/`));
}
