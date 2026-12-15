// JOB_SCOPE for email, reply side (plan phase 5): write-reply runs WhatsApp's checks for times and commitments, claims,
// material and repeated requests on email too, with the same three prompt rules, read from one source. prompts.ts and
// write-reply/index.ts import Deno-only modules, so they are read as text here.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(resolve(__dirname, "../..", p), "utf8").replace(/\r\n/g, "\n");
const prompts = read("supabase/functions/_shared/prompts.ts");
const reply = read("supabase/functions/write-reply/index.ts");

describe("one source for the shared reply rules", () => {
  const rules = ["REPLY_SOURCES_RULE", "REPLY_COMMITMENTS_RULE", "REPLY_MATERIAL_RULE"];

  it("WhatsApp's conversation rules use the three shared rules", () => {
    const wa = prompts.slice(prompts.indexOf("const whatsappFocus = o.channel === 'wa' ? `"), prompts.indexOf("const emailJobRules"));
    for (const r of rules) expect(wa).toContain(`\${${r}}`);
    expect(prompts).toMatch(/const REPLY_SOURCES_RULE = `- Källor: /);
    expect(prompts).toMatch(/const REPLY_COMMITMENTS_RULE = `- Tider och åtaganden: /);
    expect(prompts).toMatch(/const REPLY_MATERIAL_RULE = `- Materialregeln gäller HELA svaret/);
  });

  it("email gets them only with jobScope", () => {
    const email = prompts.slice(prompts.indexOf("const emailJobRules"), prompts.indexOf("return `Du skriver svar"));
    expect(email).toContain("o.channel === 'email' && o.jobScope ? `");
    for (const r of rules) expect(email).toContain(`\${${r}}`);
    expect(prompts).toContain("${whatsappFocus}${emailJobRules}");
  });
});

describe("write-reply", () => {
  it("reads JOB_SCOPE per company and only for email", () => {
    expect(reply).toContain('featureChannelsForCompany(flagEnv, db, companyId, "JOB_SCOPE")');
    expect(reply).toContain("const emailScope = channel === 'email' && jobRulesOn('email', jobScopeList);");
    expect(reply).toContain("...(emailScope ? { jobScope: true } : {}),");
  });

  it("runs the same checks and review rule, and asks for the same fields as WhatsApp", () => {
    expect(reply).toContain("if (channel === 'wa' || emailScope) problems.push(...whatsappContentProblems(");
    expect(reply).toContain("const reviewProblems = withoutCraftsmanNotices(problems);");
    expect(reply).toContain("needs_review: channel === 'wa' || emailScope ? whatsappNeedsReview(reviewProblems) :");
    expect(reply.match(/\.\.\.JOB_REPLY_FIELDS/g)).toHaveLength(2);
    expect(reply).toMatch(/const JOB_REPLY_FIELDS = \{ material_product_reference: [\s\S]*commitments: /);
  });

  it("keeps the 80-word limit and the first-name rule for WhatsApp only", () => {
    expect(reply).toContain("if (body.variant === \"kort\" || channel === 'wa') {");
    expect(reply).toContain('=== "wa" ? reliableFirstName(');
  });
});
