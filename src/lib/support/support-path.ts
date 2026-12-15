/** The Admin Support Mode route (src/routes/kundvy.$companyId.tsx) and everything under it. Browser-safe. */
export function isSupportPath(pathname: string): boolean {
  return pathname === '/kundvy' || pathname.startsWith('/kundvy/');
}
