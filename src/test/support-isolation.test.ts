// Admin Support Mode: static proof that support code never talks to the server for the admin's own company.
// Walks every import (static and dynamic) reachable from the support entry, provider and panels and checks that none
// reaches the customer-side server functions, AI, sending or browser Supabase modules, and that the support provider
// and panels load only in support mode. Also checks that the support server code writes only the access record.
// The runtime side of the same promise is the request guard (src/test/support-session.test.ts).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const src = resolve(root, 'src');
const read = (path: string) => readFileSync(path, 'utf8');

/** Resolves '@/x' and relative specifiers inside src; packages and files outside src return null. */
function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = resolve(src, spec.slice(2));
  else if (spec.startsWith('.')) base = resolve(dirname(from), spec);
  else return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, resolve(base, 'index.ts'), resolve(base, 'index.tsx')]) {
    if (existsSync(candidate) && !candidate.endsWith('/') && candidate.match(/\.(ts|tsx)$/)) return candidate;
  }
  return null;
}
function imports(file: string): string[] {
  const text = read(file);
  const specs = new Set<string>();
  // Type-only imports are erased at build time and cannot run code, so they are not followed.
  for (const m of text.matchAll(/(?:import|export)\s(?!type\s)[^'"]*?from\s*['"]([^'"]+)['"]/g)) specs.add(m[1]!);
  for (const m of text.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.add(m[1]!);
  for (const m of text.matchAll(/^import\s+['"]([^'"]+)['"]/gm)) specs.add(m[1]!);
  return [...specs];
}
/** Every src file reachable from the entry, with the specifier that reached it. */
function closure(entry: string, stopAt: (file: string) => boolean = () => false) {
  const seen = new Map<string, string>();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop()!;
    if (stopAt(file)) continue;
    for (const spec of imports(file)) {
      const target = resolveImport(file, spec);
      if (!target || seen.has(target)) continue;
      seen.set(target, rel(file));
      queue.push(target);
    }
  }
  return seen;
}
const rel = (file: string) => relative(root, file).replace(/\\/g, '/');

const route = resolve(src, 'routes/kundvy.$companyId.tsx');
const entry = resolve(src, 'components/estim/support/use-support-entry.ts');
const editors = resolve(src, 'components/estim/support/support-admin.tsx');
const adminHook = resolve(src, 'components/estim/support/use-support-admin.ts');
const diagnostics = resolve(src, 'components/estim/support/support-diagnostics.tsx');
const integrations = resolve(src, 'components/estim/support/support-integrations.tsx');
const integrationsHook = resolve(src, 'components/estim/support/use-support-integrations.ts');
const provider = resolve(src, 'components/estim/support/support-provider.tsx');
const pages = resolve(src, 'components/estim/support/support-pages.tsx');
const boundary = resolve(src, 'components/estim/support/support-boundary.tsx');
const supportLib = resolve(src, 'lib/support');

// The customer workspace's own data read, mutations, AI, sending and browser Supabase client. Since the support visit
// shows the customer's own pages (support-provider.tsx), the store and the workspace context are shared on purpose;
// what must never be reached from support code is anything that talks to the server for the signed-in person's own
// company.
const FORBIDDEN = [
  'src/lib/real.functions.ts',
  'src/lib/ai-client.ts',
  'src/lib/email-client.ts',
  'src/lib/channel.functions.ts',
  'src/lib/thread-history.functions.ts',
  'src/lib/person-draft.functions.ts',
  'src/integrations/supabase/client.ts',
  'src/components/estim/workspace-provider.tsx',
];
// Server code reached only through the support server functions' dynamic imports, after the gate's checks.
const SERVER_ONLY = (file: string) => /\.server\.ts$/.test(file) || file.endsWith('auth-middleware.ts');

describe('support view isolation', () => {
  it('never reaches the customer-side server functions, AI, sending or the browser client from support code', () => {
    for (const start of [route, entry, editors, adminHook, diagnostics, integrations, integrationsHook, provider, pages, boundary]) {
      const reached = closure(start, SERVER_ONLY);
      for (const forbidden of FORBIDDEN) {
        expect(reached.has(resolve(root, forbidden)), `${rel(start)} reaches ${forbidden} via ${reached.get(resolve(root, forbidden))}`).toBe(false);
      }
      // No customer-side server function module other than the support one.
      const functions = [...reached.keys()].map(rel).filter(f => f.endsWith('.functions.ts'));
      expect(functions.filter(f => f !== 'src/lib/support/support.functions.ts'), rel(start)).toEqual([]);
    }
  });

  it('opens a visit without loading the gateway: the entry route only names the company', () => {
    const reached = [...closure(route, SERVER_ONLY).keys()].map(rel);
    expect(reached.filter(f => f.endsWith('.functions.ts'))).toEqual([]);
    expect(reached).toContain('src/lib/support/support-session.ts');
  });

  it('loads the support provider and panels only in support mode (lazily), from the root layout and three pages', () => {
    for (const [file, lazy] of [
      ['components/estim/support/support-boundary.tsx', "lazy(() => import('./support-provider')"],
      ['components/estim/settings-page.tsx', "lazy(() => import('./support/support-pages')"],
      ['components/estim/kanaler-page.tsx', "lazy(() => import('./support/support-pages')"],
      ['routes/supportverktyg.tsx', "lazy(() => import('@/components/estim/support/support-pages')"],
    ] as const) {
      const text = read(resolve(src, file));
      expect(text.includes(lazy), file).toBe(true);
      expect(/from ['"][^'"]*support\/(support-provider|support-pages|support-admin|support-diagnostics|support-integrations)['"]/.test(text), file).toBe(false);
    }
    expect(read(resolve(src, 'routes/__root.tsx'))).toContain('<SupportBoundary><Outlet /><OwnWorkspaceOverlays /><Toast /><TitleTooltip /></SupportBoundary>');
  });

  it('keeps the support server code itself away from the customer workspace modules', () => {
    for (const file of readdirSync(supportLib).map(f => resolve(supportLib, f))) {
      const direct = imports(file).map(spec => resolveImport(file, spec)).filter((f): f is string => Boolean(f)).map(rel);
      expect(direct.filter(f => FORBIDDEN.includes(f)), rel(file)).toEqual([]);
    }
  });

  it('keeps support data out of browser storage and other tabs', () => {
    for (const file of [entry, route, editors, adminHook, diagnostics, integrations, integrationsHook, provider, pages, boundary]) {
      const text = read(file);
      for (const word of ['localStorage', 'sessionStorage', 'BroadcastChannel', 'indexedDB', 'postMessage', 'dangerouslySetInnerHTML', 'createSignedUrl']) {
        expect(text.includes(word), `${rel(file)} uses ${word}`).toBe(false);
      }
    }
  });

  it('lets the support server code write only the access record and change data only through the named functions', () => {
    const files = readdirSync(supportLib).map(f => resolve(supportLib, f));
    const ADMIN_FILE = 'src/lib/support/support-admin.server.ts';
    // Phase 3 (docs/access/support-admin-changes.sql): the explicitly authorized change functions, service role only.
    const ADMIN_FUNCTIONS = ['estim_support_save_company', 'estim_support_save_moment', 'estim_support_add_document', 'estim_support_update_document'];
    for (const file of files) {
      const text = read(file);
      for (const write of ['.update(', '.delete(', '.upsert(', 'functions.invoke', 'fetch(']) {
        expect(text.includes(write), `${rel(file)} contains ${write}`).toBe(false);
      }
      // Every rpc names its function literally. The diagnostics reader may call only the IMMUTABLE price-guard rule
      // (docs/channels/autoreply-reply-safety.sql), which reads only its arguments; the change module only the named
      // change functions; every other support file none.
      const rpcs = [...text.matchAll(/\.rpc\b/g)].length;
      const named = [...text.matchAll(/\.rpc\(\s*'([a-z_]+)'/g)].map(m => m[1]!);
      expect(named.length, `${rel(file)} calls an rpc without a literal name`).toBe(rpcs);
      const allowedRpcs = rel(file) === ADMIN_FILE ? ADMIN_FUNCTIONS
        : rel(file) === 'src/lib/support/support-diagnostics.server.ts' ? ['estim_autoreply_block_reason'] : [];
      expect(named.filter(n => !allowedRpcs.includes(n)), rel(file)).toEqual([]);
      // Storage only in the change module, only the document library bucket.
      if (rel(file) !== ADMIN_FILE) expect(text.includes('.storage'), `${rel(file)} uses storage`).toBe(false);
      else {
        expect([...text.matchAll(/\.storage\.from\(([^)]*)\)/g)].map(m => m[1])).toEqual(expect.arrayContaining(['BUCKET']));
        expect([...new Set([...text.matchAll(/\.storage\.from\(([^)]*)\)/g)].map(m => m[1]))]).toEqual(['BUCKET']);
        expect(text).toContain("const BUCKET = 'company-documents';");
        for (const method of ['.createSignedUrl(', '.getPublicUrl(', '.upload(', '.move(', '.copy(', '.update('])  expect(text.includes(method), `${ADMIN_FILE} uses ${method}`).toBe(false);
      }
      const inserts = [...text.matchAll(/from\('([a-z_]+)'\)\.insert\(/g)].map(m => m[1]);
      expect(inserts.every(t => t === 'support_access_events'), `${rel(file)} inserts into ${inserts.join(',')}`).toBe(true);
      if (file.endsWith('support-snapshot.server.ts') || file.endsWith('support-customer.server.ts')) expect(text.includes('.insert(')).toBe(false);
    }
  });

  // Phase 4: the support server code reaches other server modules only through this list. whatsapp-admin.server.ts is
  // the existing platform-admin WhatsApp mechanism, imported only by support.functions.ts and used only for its four
  // request and number steps, always with the gated company (support-integrations.server.ts checks the request first).
  it('reaches only allowlisted server modules outside src/lib/support', () => {
    const allowed = new Set([
      'src/lib/access.server.ts',
      'src/lib/test-company.server.ts',
      'src/lib/whatsapp-admin.server.ts',
      'src/integrations/supabase/client.server.ts',
      'src/integrations/supabase/auth-middleware.ts',
      'src/lib/input-limits.ts',
      'src/lib/quote.ts',
      'src/lib/workspace-columns.ts',
      'src/lib/whatsapp-onboarding.ts',
      'src/lib/onboarding.ts',
      'supabase/functions/_shared/feature-flag.ts',
      // Pure helpers the diagnostics (#389) and change (#390) rules use; no database, network or I/O.
      'supabase/functions/_shared/channel-autoreply-flag.ts',
      'supabase/functions/_shared/document-policy.ts',
      'src/lib/documents.ts',
      'src/integrations/supabase/types.ts',
      // The customer's workspace read (support-customer.server.ts): the readers the customer's own read uses, each
      // called with the target company and filtering on it (src/test/support-customer.test.ts).
      'src/lib/quote-portal-flag.server.ts',
      'src/lib/sent-quote.ts',
      'src/lib/sent-quote.server.ts',
      'src/lib/portal-choice.server.ts',
      'src/lib/person-draft.server.ts',
      'src/lib/question-list.server.ts',
      'src/lib/thread-cases.server.ts',
      'src/lib/case-conversations.server.ts',
    ]);
    for (const file of readdirSync(supportLib).map(f => resolve(supportLib, f))) {
      const outside = imports(file).map(spec => resolveImport(file, spec)).filter((f): f is string => Boolean(f)).map(rel)
        .filter(f => !f.startsWith('src/lib/support/'));
      expect(outside.filter(f => !allowed.has(f)), rel(file)).toEqual([]);
      if (outside.includes('src/lib/whatsapp-admin.server.ts')) expect(rel(file)).toBe('src/lib/support/support.functions.ts');
    }
    const server = read(resolve(supportLib, 'support-integrations.server.ts'));
    for (const used of server.matchAll(/mechanism\.([a-zA-Z]+)\(/g)) expect(['markInProgress', 'markFailed', 'markCancelled', 'connectNumber']).toContain(used[1]);
    expect(server).toContain(".eq('company_id', companyId).maybeSingle()");
    const columns = [...server.matchAll(/\.select\('([^']*)'\)/g)].map(m => m[1]!).join(',').split(',');
    expect(columns.length).toBeGreaterThan(5);
    for (const secret of ['*', 'grant_id', 'token_hash', 'draft']) expect(columns, secret).not.toContain(secret);
  });
});
