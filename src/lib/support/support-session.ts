// Admin Support Mode in the customer's own workspace (flags SUPPORT_MODE, SUPPORT_ADMIN, SUPPORT_INTEGRATIONS): which
// company this browser tab has open in support mode, and the guard that keeps every other request from leaving the
// tab meanwhile. Browser-safe: no server imports.
//
// While a company is open, the app's pages are the customer's own pages fed by the support gateway
// (src/components/estim/support/support-provider.tsx). Every page that talks to the server on its own (server functions
// under the admin's own sign-in, the browser database client, Edge Functions) would reach the admin's OWN company, so
// the guard refuses all of them: only the support gateway's server functions, sign-in itself and the upload link the
// gateway issued for this company pass. One place, fails closed; no page has to remember it.

const KEY = 'estim.support.company';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The message of a request the guard refused. Never shown as a provider or database text. */
export const SUPPORT_BLOCKED_MESSAGE = 'Det här går inte att göra i supportläget.';

export interface SupportGuardRules {
  /** The open company, or null outside support mode (nothing is refused then). */
  company: string | null;
  /** Paths of the support gateway's server functions (/_serverFn/<id>). Empty refuses every server function. */
  allowedFunctions: ReadonlySet<string>;
  /** The page's own origin. */
  origin: string;
  /** The database project's origin, when known; any *.supabase.co host is treated the same. */
  backendOrigin: string | null;
}

/**
 * Whether a request must be refused. Outside support mode: never. In support mode a request passes only when it is
 * (1) one of the support gateway's server functions, (2) sign-in housekeeping (/auth/v1/), (3) the signed upload link
 * for this company's support folder in the document library, (4) the app's built static files (/assets/), or (5) not
 * addressed to the app's server or backend at all (fonts). Everything else is refused, whatever page asks.
 */
export function supportRequestBlocked(rawUrl: string, rules: SupportGuardRules): boolean {
  if (!rules.company) return false;
  let url: URL;
  try { url = new URL(rawUrl, rules.origin); } catch { return true; }
  const backend = url.origin === rules.backendOrigin || url.hostname.endsWith('.supabase.co') || url.hostname.endsWith('.supabase.in');
  if (backend) {
    if (url.pathname.startsWith('/auth/v1/')) return false;
    return !url.pathname.startsWith(`/storage/v1/object/upload/sign/company-documents/${rules.company}/support/`);
  }
  if (url.origin !== rules.origin) return false;
  if (rules.allowedFunctions.has(url.pathname)) return false;
  // Fails closed: every other request to the app's own server (server functions under any base path, the app's HTTP
  // routes) acts for the signed-in person's own company. Only the built static files pass.
  return !url.pathname.startsWith('/assets/');
}

const browser = typeof window !== 'undefined';
function stored(): string | null {
  if (!browser) return null;
  try {
    const value = window.sessionStorage.getItem(KEY);
    return value && UUID.test(value) ? value : null;
  } catch { return null; }
}

// Read once when the module loads, so a reloaded tab is in support mode before any page asks for anything.
let company: string | null = stored();
const allowed = new Set<string>();
let listeners: (() => void)[] = [];
let installed = false;

function install() {
  if (!browser || installed) return;
  installed = true;
  const original = window.fetch.bind(window);
  const backendOrigin = (() => { try { return new URL(String(import.meta.env['VITE_SUPABASE_URL'] ?? '')).origin; } catch { return null; } })();
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    if (company) {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (supportRequestBlocked(raw, { company, allowedFunctions: allowed, origin: window.location.origin, backendOrigin })) {
        return Promise.reject(new Error(SUPPORT_BLOCKED_MESSAGE));
      }
    }
    return original(input, init);
  };
}
install();

/** The support gateway's server functions (their `url`); called once by the module that imports them. */
export function allowSupportFunctions(functions: readonly unknown[]) {
  for (const fn of functions) {
    const url = (fn as { url?: unknown } | null)?.url;
    if (typeof url === 'string' && url.startsWith('/_serverFn/')) allowed.add(url.split('?')[0]!);
  }
}

/** The company open in support mode in this tab, or null. */
export function supportCompany(): string | null { return company; }
export function subscribeSupport(listener: () => void): () => void {
  listeners = [...listeners, listener];
  return () => { listeners = listeners.filter(known => known !== listener); };
}

function set(next: string | null) {
  company = next;
  if (browser) {
    try { if (next) window.sessionStorage.setItem(KEY, next); else window.sessionStorage.removeItem(KEY); } catch { /* the tab still knows */ }
  }
  for (const listener of listeners) listener();
}
/** Opens support mode for one company in this tab. Only the id is kept (session storage, this tab); never any data. */
export function startSupport(companyId: string) {
  const id = companyId.toLowerCase();
  if (!UUID.test(id)) return;
  install();
  set(id);
}
export function endSupport() { if (company) set(null); }
