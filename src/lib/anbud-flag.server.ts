// Anbud (tenders) is behind the server flag ANBUD_ENABLED, off by default. Off hides every Anbud entry in the app
// and makes every tender server function and the public tender-job route refuse; tables and storage stay untouched.
export function anbudEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env['ANBUD_ENABLED'] === '1';
}

export function requireAnbudEnabled(env: Record<string, string | undefined> = process.env): void {
  if (!anbudEnabled(env)) throw new Error('Anbud är inte aktiverat.');
}
