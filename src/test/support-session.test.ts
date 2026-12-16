// Admin Support Mode in the customer's own workspace: the request guard (src/lib/support/support-session.ts). While
// a customer company is open, only the support gateway, sign-in housekeeping and that company's signed upload link
// leave the tab; every customer-side server function, the browser database client, Edge Functions and the app's own
// HTTP routes are refused, because they would act for the admin's OWN company. Synthetic; no network.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { supportRequestBlocked, type SupportGuardRules } from '@/lib/support/support-session';

const COMPANY = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';
const ORIGIN = 'https://app.estim.se';
const BACKEND = 'https://abc.supabase.co';
const GATEWAY = '/_serverFn/aaaa';
const rules = (over: Partial<SupportGuardRules> = {}): SupportGuardRules =>
  ({ company: COMPANY, allowedFunctions: new Set([GATEWAY]), origin: ORIGIN, backendOrigin: BACKEND, ...over });

describe('support request guard', () => {
  it('refuses nothing outside support mode', () => {
    for (const url of ['/_serverFn/bbbb', `${BACKEND}/rest/v1/moments`, `${BACKEND}/functions/v1/write-reply`, '/api/public/quote-pdf']) {
      expect(supportRequestBlocked(url, rules({ company: null })), url).toBe(false);
    }
  });

  it('lets the support gateway, sign-in and unrelated hosts through', () => {
    for (const url of [GATEWAY, `${ORIGIN}${GATEWAY}`, `${GATEWAY}?payload=1`, `${BACKEND}/auth/v1/token?grant_type=refresh_token`, `${BACKEND}/auth/v1/user`,
      'https://fonts.googleapis.com/css2?family=Geist', `${ORIGIN}/assets/app.js`]) {
      expect(supportRequestBlocked(url, rules()), url).toBe(false);
    }
  });

  it('refuses every customer-side server function, the database client, Edge Functions, storage and the own HTTP routes', () => {
    for (const url of [
      '/_serverFn/bbbb', `${ORIGIN}/_serverFn/bbbb`, `/_serverFn/aaaa/x`, '/_serverFn/',
      `${BACKEND}/rest/v1/moments?select=*`, `${BACKEND}/rest/v1/rpc/estim_workspace_version`,
      `${BACKEND}/functions/v1/write-reply`, `${BACKEND}/functions/v1/interpret-request`, `${BACKEND}/functions/v1/nylas-connect`,
      `${BACKEND}/storage/v1/object/company-documents/${COMPANY}/a.pdf`, `${BACKEND}/storage/v1/object/sign/company-documents/${COMPANY}/support/a.pdf`,
      `${BACKEND}/storage/v1/object/upload/sign/company-documents/${OTHER}/support/a.pdf`,
      `${BACKEND}/storage/v1/object/upload/sign/company-logos/${COMPANY}/support/a.png`,
      'https://other.supabase.co/rest/v1/moments', `${BACKEND}/auth/v1`,
      '/api/public/quote-pdf', `${ORIGIN}/api/anything`, 'http://[bad',
      // Fails closed on the app's own server: a server function under another base path, any other route.
      '/_server/bbbb', `${ORIGIN}/_serverFn`, '/installningar', `${ORIGIN}/assets/../_serverFn/bbbb`,
    ]) {
      expect(supportRequestBlocked(url, rules()), url).toBe(true);
    }
  });

  it('lets only the open company\'s signed upload link through', () => {
    expect(supportRequestBlocked(`${BACKEND}/storage/v1/object/upload/sign/company-documents/${COMPANY}/support/u-a.pdf?token=t`, rules())).toBe(false);
  });

  it('refuses every server function while the gateway is not registered', () => {
    expect(supportRequestBlocked(GATEWAY, rules({ allowedFunctions: new Set() }))).toBe(true);
  });
});

// Static: the allowlist is the support gateway and nothing else, and only the company id is kept in the tab.
const src = resolve(__dirname, '..');
function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = resolve(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}
describe('support guard wiring', () => {
  const all = files(src).filter(f => !f.includes('/test/'));
  it('allows only the functions of support.functions.ts', () => {
    const callers = all.filter(f => /allowSupportFunctions\(/.test(readFileSync(f, 'utf8')) && !f.endsWith('support-session.ts'));
    expect(callers.map(f => f.slice(src.length + 1))).toEqual(['components/estim/support/support-provider.tsx']);
    const provider = readFileSync(callers[0]!, 'utf8');
    expect(provider).toContain("import * as gateway from '@/lib/support/support.functions';");
    expect(provider).toContain('allowSupportFunctions(Object.values(gateway));');
  });
  it('keeps nothing but the company id in the tab, and only this module turns support mode on or off', () => {
    const session = readFileSync(resolve(src, 'lib/support/support-session.ts'), 'utf8');
    expect([...session.matchAll(/setItem\(([^)]*)\)/g)].map(m => m[1])).toEqual(['KEY, next']);
    expect(session.includes('localStorage')).toBe(false);
    const storage = all.filter(f => f.includes('/support/') && /sessionStorage|localStorage|indexedDB|BroadcastChannel/.test(readFileSync(f, 'utf8')));
    expect(storage.map(f => f.slice(src.length + 1))).toEqual(['lib/support/support-session.ts']);
    const starters = all.filter(f => /\bstartSupport\(/.test(readFileSync(f, 'utf8')) && !f.endsWith('support-session.ts'));
    expect(starters.map(f => f.slice(src.length + 1))).toEqual(['routes/kundvy.$companyId.tsx']);
  });
  it('pauses the admin\'s own workspace while a customer is open', () => {
    const provider = readFileSync(resolve(src, 'components/estim/workspace-provider.tsx'), 'utf8');
    expect(provider).toContain('if (supportCompany()) return undefined;');
    expect(provider).toContain('if (mode !== "real" || !signedIn || supportOpen) return;');
    expect(provider).toContain('if (supportOpen || !shouldSubscribeToRealtime(');
    expect(provider).toContain('if (supportOpen || !shouldSubscribeToCasesRealtime(');
  });
});
