// Browser-safe view of flags with a test mode (supabase/functions/_shared/feature-flag.ts): loadWorkspace reports
// `features` only while TEST_COMPANY is on or a listed flag is live, so with everything off nothing here is shown.
import type { FeatureFlag, PartFlag, PartOf } from '../../supabase/functions/_shared/feature-flag';

type WithFeatures = { data?: { features?: { on: string[]; parts?: Record<string, string[]>; testCompany: boolean; testCompanies: boolean } | undefined } | null } | null | undefined;

/** `{featureVisible(workspace, 'X') && <NewThing />}`: true when the server said the flag is on for this company. */
export function featureVisible(workspace: WithFeatures, name: FeatureFlag): boolean {
  return workspace?.data?.features?.on.includes(name) === true;
}

/** `{featurePartVisible(workspace, 'PAMINNELSE', 'offert') && <OffertPaminnelse />}`: one part of a flag with parts. */
export function featurePartVisible<F extends PartFlag>(workspace: WithFeatures, name: F, part: PartOf<F>): boolean {
  return workspace?.data?.features?.parts?.[name]?.includes(part) === true;
}

/** The signed-in company is a test company (the "Testföretag" label in the shell). */
export function isTestCompany(workspace: WithFeatures): boolean {
  return workspace?.data?.features?.testCompany === true;
}

/** TEST_COMPANY is on: the admin page offers test companies and the page "Tester". */
export function testCompaniesVisible(workspace: WithFeatures): boolean {
  return workspace?.data?.features?.testCompanies === true;
}
