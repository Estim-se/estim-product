// Browser-safe view of flags with a test mode (supabase/functions/_shared/feature-flag.ts): loadWorkspace reports
// `features` only while TEST_COMPANY is on or a listed flag is live, so with everything off nothing here is shown.
import type { FeatureFlag } from '../../supabase/functions/_shared/feature-flag';

type WithFeatures = { data?: { features?: { on: string[]; testCompany: boolean; testCompanies: boolean } | undefined } | null } | null | undefined;

/** `{featureVisible(workspace, 'X') && <NewThing />}`: true when the server said the flag is on for this company. */
export function featureVisible(workspace: WithFeatures, name: FeatureFlag): boolean {
  return workspace?.data?.features?.on.includes(name) === true;
}

/** The signed-in company is a test company (the "Testföretag" label in the shell). */
export function isTestCompany(workspace: WithFeatures): boolean {
  return workspace?.data?.features?.testCompany === true;
}

/** TEST_COMPANY is on: the admin page offers test companies and the page "Tester". */
export function testCompaniesVisible(workspace: WithFeatures): boolean {
  return workspace?.data?.features?.testCompanies === true;
}
