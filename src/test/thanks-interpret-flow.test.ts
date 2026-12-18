// interpret-request through the real handler with a fake database and model answer (the harness of
// whatsapp-interpret-flow.test.ts): with THANKS_NO_REPLY off for the thread's channel the model is sent exactly the tool
// and prompt of a run with every flag off and nothing about a reply is saved; with it on the tool asks reply_needed and
// the answer is stored for the customer's latest message, or dropped when its evidence is not in that message.
// Synthetic data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  handler: null as null | ((req: Request) => Promise<Response>),
  channel: 'email',
  answer: {} as Record<string, unknown>,
  prompts: null as null | { INTERPRET_TOOL: unknown; whatsappInterpretTool: () => unknown },
  // What the model was asked: the content blocks and the tool object itself.
  calls: [] as { content: { text: string }[]; tool: { input_schema: { properties: Record<string, unknown>; required?: string[] } } }[],
  rpc: [] as { name: string; args: Record<string, unknown> }[],
  updates: [] as { table: string; data: Record<string, unknown> }[],
  reads: [] as { table: string; columns: string | undefined; flag: unknown }[],
  messages: [] as { id: string; from: string; text: string; sent_at: string }[],
  env: {} as Record<string, string>,
  // The boxes ticked on the page "Tester" for this company (test mode).
  ticks: new Set<string>(),
}));
const catalog = [
  { id: 'plain', name: 'Byte av uttag', unit: 'st', role: 'elektriker', hours_per_unit: 0.5, material_per_unit_ex_vat: 60, rot_eligible: true },
];
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireCompany: async () => ({ companyId: 'test-company', db: {
  from: (table: string) => {
    const q = { table: table, columns: undefined as string | undefined, flag: undefined as unknown };
    state.reads.push(q);
    const rows: Record<string, unknown> = {
      threads: { id: 'test-thread', customer_id: 'test-customer', place: null, channel: state.channel, interpretation: null },
      companies: { hourly_rate_ex_vat: 600, travel_fee: 400 }, moments: catalog,
      customers: { name: 'Anna Lind', place: null, address: null }, quotes: { nr: '1001' },
    };
    const builder = {
      select: (columns?: string) => { q.columns = columns; return builder; },
      // The only filtered read is a flag's tick on the page "Tester".
      eq: (column: string, value: unknown) => { if (column === 'flag') q.flag = value; return builder; },
      in: () => builder, or: () => builder, order: () => builder, limit: () => builder,
      update: (data: Record<string, unknown>) => { state.updates.push({ table, data }); return builder; },
      maybeSingle: async () => ({ data: table === 'feature_tests' ? (state.ticks.has(String(q.flag)) ? { flag: q.flag } : null) : rows[table] ?? null, error: null }),
      single: async () => ({ data: rows[table] ?? null, error: null }),
      // A flag with parts reads this company's ticks at once.
      then: (resolve: (data: unknown) => unknown) => Promise.resolve({ data: table === 'feature_tests' ? [...state.ticks].map(flag => ({ company_id: 'test-company', flag })) : Array.isArray(rows[table]) ? rows[table] : rows[table] ?? null, error: null }).then(resolve),
    };
    return builder;
  },
  rpc: async (name: string, args: Record<string, unknown>) => { state.rpc.push({ args, name }); return { data: null, error: null }; },
} }) }));
vi.mock('../../supabase/functions/_shared/conversation.ts', () => ({
  loadConversation: async () => state.messages,
  formatConversation: (messages: { from: string; text: string }[]) => messages.map(m => `${m.from}: ${m.text}`).join('\n'),
}));
vi.mock('../../supabase/functions/_shared/log.ts', () => ({ logAiCall: async () => {} }));
vi.mock('../../supabase/functions/_shared/message-job.ts', () => ({ startMessageJob: async () => null }));
vi.mock('../../supabase/functions/_shared/anthropic.ts', () => ({
  AiError: class extends Error {},
  callClaudeTool: async (input: { messages: { content: { text: string }[] }[]; tool: unknown }) => {
    state.calls.push({ content: input.messages[0]!.content, tool: input.tool as never });
    return { data: structuredClone(state.answer), model: 'test', durationMs: 1, inputTokens: 1, outputTokens: 1 };
  },
}));

const interpretation = (o: Record<string, unknown>) => ({ job_title: 'Badrum', place: null, items: [], assumptions: [], unclear: [], risks: [], customer_questions: [], follow_up_questions: [],
  facts: [], recommended_action: 'offert', confidence: 'hög', why: 'Test', ...o });
const REPLY_NEEDED_RULE = 'BEHÖVS ETT NYTT SVAR (reply_needed):';
// The threads update that saves the interpretation.
const saved = () => state.updates.filter(u => u.table === 'threads').map(u => u.data).find(d => 'interpretation' in d) as Record<string, unknown>;
const flagReads = () => state.reads.filter(r => r.table === 'feature_tests');
/** The first line of each content block (the "name" of the block). */
const firstLines = (texts: string[]) => texts.map(t => t.split('\n')[0]);

beforeEach(async () => {
  Object.assign(state, { channel: 'email', answer: {}, calls: [], rpc: [], updates: [], reads: [], env: {}, prompts: null });
  state.ticks = new Set();
  // The customer thanks; the company's message before it asks nothing.
  state.messages = [
    { id: 'm1', from: 'kund', text: 'Hej! Jag behöver hjälp med badrummet.', sent_at: '2026-12-01T09:00:00Z' },
    { id: 'm2', from: 'vv', text: 'Här kommer offerten för badrummet.', sent_at: '2026-12-01T09:10:00Z' },
    { id: 'm3', from: 'kund', text: 'Tack!', sent_at: '2026-12-01T10:00:00Z' },
  ];
  vi.stubGlobal('Deno', { serve: (handler: (req: Request) => Promise<Response>) => { state.handler = handler; }, env: { get: (name: string) => state.env[name] } });
  vi.resetModules();
  // Through a variable, as whatsapp-interpret-flow.test.ts does, so the project's type check does not reach the Edge code.
  const prompts = '../../supabase/functions/_shared/prompts.ts', edgeModule = '../../supabase/functions/interpret-request/index.ts';
  state.prompts = await import(/* @vite-ignore */ prompts);
  await import(/* @vite-ignore */ edgeModule);
});

/** One run: what the model was asked (as bytes) and what was saved on the thread. */
async function run(channel: 'email' | 'wa', env: Record<string, string>, answer: Record<string, unknown> = {}) {
  state.channel = channel; state.env = env; state.answer = interpretation(answer);
  state.calls = []; state.updates = []; state.reads = [];
  const res = await state.handler!(new Request('https://test.example/interpret-request', { method: 'POST', body: JSON.stringify({ thread_id: 'test-thread' }) }));
  return { status: res.status, asked: JSON.stringify(state.calls), call: state.calls[0]!, saved: JSON.stringify(saved()) };
}

describe('interpret-request with THANKS_NO_REPLY off', () => {
  // Unset, empty, off, a typo, another channel only, or left to the page while the main switch is off or unticked.
  const offFor = (channel: 'email' | 'wa') => [{}, { THANKS_NO_REPLY: '' }, { THANKS_NO_REPLY: 'off' }, { THANKS_NO_REPLY: '0' },
    { THANKS_NO_REPLY: channel === 'email' ? 'whatsapp' : 'email' }, { THANKS_NO_REPLY: 'liv' },
    { THANKS_NO_REPLY: 'test' }, { TEST_COMPANY: '0', THANKS_NO_REPLY: 'test' }, { TEST_COMPANY: '1', THANKS_NO_REPLY: 'test' }];

  it.each(['email', 'wa'] as const)('on %s the tool and the prompt are the same bytes as with every flag off', async channel => {
    const today = await run(channel, {});
    expect(today.status).toBe(200);
    // Today's structure: the conversation, plus the WhatsApp rules; nothing else.
    expect(state.calls).toHaveLength(1);
    expect(firstLines(today.call.content.map(c => c.text))).toEqual(channel === 'wa'
      ? ['MOMENTKATALOG (id | namn | enhet | roll):', 'WHATSAPP-REGLER FÖR TOLKNINGEN (överordnade):'] : ['MOMENTKATALOG (id | namn | enhet | roll):']);
    expect(today.call.content[0]!.text).toContain('HELA KONVERSATIONEN I TIDSORDNING:\nkund: Hej! Jag behöver hjälp med badrummet.\nvv: Här kommer offerten för badrummet.\nkund: Tack!\n\nBehåll tidigare bekräftade kunduppgifter om kunden inte korrigerat dem. Kundens senaste besked gäller vid ändringar. Ta aldrig med följdfrågor som kunden redan har besvarat någonstans i konversationen. Firmans antaganden är inte kundbekräftelser.');
    expect(today.call.content.some(c => c.text.includes(REPLY_NEEDED_RULE))).toBe(false);
    // The tool is today's: on email the very object, on WhatsApp equal to what the prompt module builds.
    if (channel === 'email') expect(today.call.tool).toBe(state.prompts!.INTERPRET_TOOL as never);
    else expect(JSON.stringify(today.call.tool)).toBe(JSON.stringify(state.prompts!.whatsappInterpretTool()));
    expect('reply_needed' in today.call.tool.input_schema.properties).toBe(false);
    expect(today.saved).not.toContain('reply_needed');

    for (const env of offFor(channel)) {
      const off = await run(channel, env);
      expect(off.status).toBe(200);
      expect(off.asked, JSON.stringify(env)).toBe(today.asked);
      expect(off.saved, JSON.stringify(env)).toBe(today.saved);
    }
  });

  it('reads nothing for the flags while TEST_COMPANY is off or a flag is live, and the ticks otherwise', async () => {
    await run('wa', {});
    expect(flagReads()).toEqual([]);
    await run('wa', { THANKS_NO_REPLY: 'test', TEST_COMPANY: '1' });
    // One read for every flag left to the page; this one is among them and, ticked, turns the part on.
    expect(flagReads()).toHaveLength(9);
    expect('reply_needed' in state.calls[0]!.tool.input_schema.properties).toBe(false);
    state.ticks.add('THANKS_NO_REPLY_WHATSAPP');
    await run('wa', { THANKS_NO_REPLY: 'test', TEST_COMPANY: '1' });
    expect(flagReads()).toHaveLength(9);
    expect('reply_needed' in state.calls[0]!.tool.input_schema.properties).toBe(true);
    await run('wa', { THANKS_NO_REPLY: 'whatsapp', TEST_COMPANY: '1' });
    // A live part answers without a read; the other eight flags (JOB_BANK joined them 2026-12-16) are still left to the page.
    expect(flagReads()).toHaveLength(8);
  });
});

describe('interpret-request with THANKS_NO_REPLY on', () => {
  it.each([['whatsapp', 'wa'], ['email', 'email'], ['live', 'email'], ['live', 'wa'], ['email,whatsapp', 'wa']] as const)('secret %s on %s: the tool asks reply_needed and the rule is the last block', async (secret, channel) => {
    const out = await run(channel, { THANKS_NO_REPLY: secret });
    const schema = out.call.tool.input_schema;
    expect(Object.keys(schema.properties).at(-1)).toBe('reply_needed');
    expect(schema.required?.at(-1)).toBe('reply_needed');
    expect(out.call.content.at(-1)!.text.startsWith(REPLY_NEEDED_RULE)).toBe(true);
    expect(out.call.content).toHaveLength(channel === 'wa' ? 3 : 2);
  });

  it('is on for a company ticked on the page "Tester", and off for one that is not', async () => {
    state.ticks.add('THANKS_NO_REPLY_WHATSAPP');
    await run('wa', { TEST_COMPANY: '1', THANKS_NO_REPLY: 'test' });
    expect('reply_needed' in state.calls[0]!.tool.input_schema.properties).toBe(true);
    await run('email', { TEST_COMPANY: '1', THANKS_NO_REPLY: 'test' });
    expect('reply_needed' in state.calls[0]!.tool.input_schema.properties).toBe(false);
  });

  it('wraps the tool of the other flags: the question list and the signature name come first', async () => {
    const out = await run('email', { THANKS_NO_REPLY: 'email', QUESTION_LIST: 'email', CUSTOMER_NAME_SIGNATURE: 'email' });
    const properties = Object.keys(out.call.tool.input_schema.properties);
    expect(properties).toEqual(expect.arrayContaining(['customer_signature_name', 'question_answers', 'reply_needed']));
    // The signature name sits on the base tool, the question answers are added to it, and the thanks field wraps that.
    expect(properties.slice(-3)).toEqual(['customer_signature_name', 'question_answers', 'reply_needed']);
    expect(out.call.tool.input_schema.required?.at(-1)).toBe('reply_needed');
    expect(firstLines(out.call.content.slice(-3).map(c => c.text))).toEqual(['KUNDENS NAMN I SIGNATUREN:', 'FRÅGELISTA (id | fråga), frågor som ännu inte är besvarade:', REPLY_NEEDED_RULE]);
    // Without the thanks flag that tool is today's: the same fields minus the last one.
    const off = await run('email', { QUESTION_LIST: 'email', CUSTOMER_NAME_SIGNATURE: 'email' });
    expect(Object.keys(off.call.tool.input_schema.properties)).toEqual(properties.slice(0, -1));
    expect(off.call.content).toHaveLength(3);
  });

  it('stores the answer for the customer\'s latest message, with the customer\'s own words as evidence', async () => {
    const out = await run('wa', { THANKS_NO_REPLY: 'whatsapp' }, { reply_needed: { needed: false, reason: 'tack', evidence: 'Tack!' } });
    expect(JSON.parse(out.saved).interpretation.reply_needed).toEqual({ needed: false, reason: 'tack', evidence: 'Tack!', message_id: 'm3' });
    const unsure = await run('wa', { THANKS_NO_REPLY: 'whatsapp' }, { reply_needed: { needed: false, reason: 'tack', evidence: 'Tack, vad kul!' } });
    expect(JSON.parse(unsure.saved).interpretation.reply_needed).toBeNull();
    const needed = await run('wa', { THANKS_NO_REPLY: 'whatsapp' }, { reply_needed: { needed: true, reason: null, evidence: 'När kommer ni?' } });
    expect(JSON.parse(needed.saved).interpretation.reply_needed).toMatchObject({ needed: true, reason: null, message_id: 'm3' });
  });

  it('leaves the rest of the saved interpretation as it is', async () => {
    const today = JSON.parse((await run('wa', {})).saved);
    const on = JSON.parse((await run('wa', { THANKS_NO_REPLY: 'whatsapp' }, { reply_needed: { needed: true, reason: null, evidence: 'x' } })).saved);
    delete on.interpretation.reply_needed;
    expect(on).toEqual(today);
    expect(state.rpc).toEqual([]);
  });
});
