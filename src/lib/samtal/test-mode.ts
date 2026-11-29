// estim Samtal pilot and test mode: which companies are processed while calls arrive through Testsamtal (and later
// through a provider), configured per deployment, never hard-coded in business logic.
//
//   SAMTAL_PILOT_COMPANY_IDS   comma-separated company ids that may use Testsamtal and whose calls are processed
//   SAMTAL_ALLOW_EXTERNAL_SEND set to 1 only when replies in Samtal threads may leave estim (off: approvals are saved,
//                              nothing is delivered)
//
// Browser-safe: the checks read the server environment and answer "not allowed" where it is absent. The server
// enforces them on every request; membership of the company is checked by the caller under the user's RLS.
type Env = Record<string, string | undefined>;
const serverEnv = (): Env => (typeof process !== 'undefined' && process.env ? process.env : {});

export const SAMTAL_TEST_PROVIDER = 'manuell_test';
export const SAMTAL_TEST_MAX_TEXT = 20_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function samtalPilotCompanies(env: Env = serverEnv()): Set<string> {
  return new Set((env['SAMTAL_PILOT_COMPANY_IDS'] ?? '').split(',').map(s => s.trim().toLowerCase()).filter(s => UUID.test(s)));
}

// Testsamtal is offered to signed-in members of a pilot company (the caller verifies the membership).
export function samtalTestAllowed(companyId: string | null | undefined, env: Env = serverEnv()): boolean {
  return !!companyId && samtalPilotCompanies(env).has(companyId.toLowerCase());
}

// Only pilot companies are processed while test mode is the way calls arrive.
export const samtalCompanyAllowed = (companyId: string, env: Env = serverEnv()) => samtalPilotCompanies(env).has(companyId.toLowerCase());

// Pasted text becomes provider transcript segments: one non-empty line per segment, 6 seconds each.
// "Namn: text" keeps the speaker label; the text itself is passed on unchanged as data.
export function transcriptSegments(text: string) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  return lines.map((line, i) => {
    const m = /^([^:]{1,40}):\s*(.+)$/.exec(line);
    return { start: i * 6, end: i * 6 + 6, speaker: m ? m[1]!.trim() : null, text: m ? m[2]!.trim() : line };
  });
}

// Sending protection: a thread that holds any Samtal message is never delivered externally, whatever its channel
// (WhatsApp, email, SMS), in every company, unless external sending is explicitly enabled for the deployment. The
// approval is still saved; only the external send is skipped. A missing setting therefore means blocked, never open.
export const SAMTAL_TEST_SEND_BLOCKED = 'Testläge: godkänt och sparat, men inget skickades till kunden.';
export function samtalTestSendBlocked(_companyId: string, threadHasSamtalMessage: boolean, env: Env = serverEnv()): boolean {
  return threadHasSamtalMessage && env['SAMTAL_ALLOW_EXTERNAL_SEND'] !== '1';
}
