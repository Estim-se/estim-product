// Admin Support Mode in Lovable Preview only (secret SUPPORT_MODE_PREVIEW, off by default). Preview and the published
// app share one set of secrets and one database, so SUPPORT_MODE=live would reach the published app at the next
// publish; this switch lets Preview open every active company while SUPPORT_MODE=off keeps the published app off.
//
// What decides "Preview" (all three, else nothing changes):
// 1. The build mode, fixed by Vite when the server bundle is built: 'development' for Lovable's sandbox dev server and
//    preview builds (`vite dev`, `vite build --mode development`), 'production' for the published app (`vite build`).
//    No request can change it, so a published build never turns this on, whatever host or header a request carries.
// 2. SUPPORT_MODE_PREVIEW=live.
// 3. The request's own URL is one of this project's editor preview hosts (project id pinned, see below). Defence in
//    depth only: on a development server the URL host comes from the Host header, so it is not a boundary there.
// The host never authorises anyone: every call still passes the whole gate in support-gate.server.ts (session,
// platform admin, active company, access record). Unknown modes, hosts or values change nothing (fail closed).
// Pure: no server imports, no database access.
import { secretState } from '../../../supabase/functions/_shared/feature-flag';

export const SUPPORT_PREVIEW_FLAG = 'SUPPORT_MODE_PREVIEW' as const;
/** This project's Lovable id (also in src/lib/channel-rules.ts). */
export const ESTIM_LOVABLE_PROJECT_ID = '81cac9fa-897e-468e-8d7e-6286042fd75d';

/**
 * Whether a host is one of this project's editor preview hosts: `id-preview--<id>.lovable.app`,
 * `id-preview-<label>--<id>.lovable.app` or `<id>.lovableproject.com`. Not accepted: other projects, user-named
 * `preview--<slug>` hosts, the `project--<id>-dev` host (it receives production webhooks), the published hosts and
 * anything with extra labels, a port or unexpected characters.
 */
export function isEstimPreviewHost(hostname: string | null | undefined, projectId: string = ESTIM_LOVABLE_PROJECT_ID): boolean {
  if (typeof hostname !== 'string') return false;
  const host = hostname.trim().toLowerCase();
  if (!host || host.length > 253 || !/^[a-z0-9.-]+$/.test(host)) return false;
  const id = projectId.toLowerCase();
  if (host === `${id}.lovableproject.com`) return true;
  const suffix = `--${id}.lovable.app`;
  if (!host.endsWith(suffix)) return false;
  return /^id-preview(?:-[a-z0-9]+)?$/.test(host.slice(0, -suffix.length));
}

type Env = Record<string, string | undefined>;
/**
 * The settings a support call is decided from. Returns `env` itself unless the build mode is exactly 'development',
 * SUPPORT_MODE_PREVIEW is on (`live`, `true`, `1`, `on`) and the host is this project's preview: then SUPPORT_MODE
 * counts as `live` for this request only, whatever SUPPORT_MODE itself says.
 */
export function supportEnv(env: Env, place: { mode: string | undefined; hostname: string | null | undefined }): Env {
  if (place.mode !== 'development') return env;
  if (secretState(env[SUPPORT_PREVIEW_FLAG]) !== 'live') return env;
  if (!isEstimPreviewHost(place.hostname)) return env;
  return { ...env, SUPPORT_MODE: 'live' };
}
