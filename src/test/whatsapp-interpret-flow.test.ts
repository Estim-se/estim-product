// interpret-request through the real handler with a fake database and model answer: WhatsApp threads get the active
// job, a stable catalog mapping and safe address saving; other channels are unchanged. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  handler: null as null | ((req: Request) => Promise<Response>),
  channel: 'wa',
  address: null as string | null,
  previous: [] as Record<string, unknown>[],
  answer: {} as Record<string, unknown>,
  calls: [] as { content: { text: string }[]; tool: { input_schema: { properties: Record<string, unknown> } } }[],
  rpc: [] as { name: string; args: Record<string, unknown> }[],
  updates: [] as { table: string; data: Record<string, unknown> }[],
  messages: [] as { from: string; text: string; sent_at: string }[],
}));
const catalog = [
  { id: 'plain', name: 'Byte av uttag', unit: 'st', role: 'elektriker', hours_per_unit: 0.5, material_per_unit_ex_vat: 60, rot_eligible: true },
  { id: 'grounded', name: 'Byte till jordat uttag', unit: 'st', role: 'elektriker', hours_per_unit: 0.8, material_per_unit_ex_vat: 120, rot_eligible: true },
  { id: 'dimmer', name: 'Dimmer', unit: 'st', role: 'elektriker', hours_per_unit: 0.5, material_per_unit_ex_vat: 300, rot_eligible: true },
];
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireCompany: async () => ({ companyId: 'test-company', db: {
  from: (table: string) => {
    const rows: Record<string, unknown> = {
      threads: { id: 'test-thread', customer_id: 'test-customer', place: null, channel: state.channel, interpretation: { items: state.previous } },
      companies: { hourly_rate_ex_vat: 600, travel_fee: 400 }, moments: catalog,
      customers: { name: 'Erik', place: null, address: state.address }, quotes: { nr: '1001' },
    };
    const builder = {
      select: () => builder, eq: () => builder, or: () => builder, order: () => builder, limit: () => builder,
      update: (data: Record<string, unknown>) => { state.updates.push({ table, data }); return builder; },
      maybeSingle: async () => ({ data: rows[table], error: null }), single: async () => ({ data: rows[table], error: null }),
      then: (resolve: (data: unknown) => unknown) => Promise.resolve({ data: rows[table], error: null }).then(resolve),
    };
    return builder;
  },
  rpc: async (name: string, args: Record<string, unknown>) => { state.rpc.push({ name, args }); return { data: null, error: null }; },
} }) }));
vi.mock('../../supabase/functions/_shared/conversation.ts', () => ({
  loadConversation: async () => state.messages,
  formatConversation: (messages: { from: string; text: string }[]) => messages.map(m => `${m.from}: ${m.text}`).join('\n'),
}));
vi.mock('../../supabase/functions/_shared/log.ts', () => ({ logAiCall: async () => {} }));
vi.mock('../../supabase/functions/_shared/message-job.ts', () => ({ startMessageJob: async () => null }));
vi.mock('../../supabase/functions/_shared/anthropic.ts', () => ({
  AiError: class extends Error {},
  callClaudeTool: async (input: { messages: { content: { text: string }[] }[]; tool: { input_schema: { properties: Record<string, unknown> } } }) => {
    state.calls.push({ content: input.messages[0]!.content, tool: input.tool });
    return { data: structuredClone(state.answer), model: 'test', durationMs: 1, inputTokens: 1, outputTokens: 1 };
  },
}));

const interpretation = (o: Record<string, unknown>) => ({ job_title: 'Uttag', place: null, items: [], assumptions: [], unclear: [], risks: [], customer_questions: [], follow_up_questions: [],
  facts: [], recommended_action: 'offert', confidence: 'hög', why: 'Test', ...o });
// Work lines are hours (quantity x hours per unit) with a material line per moment; travel is left out here.
const savedLines = () => (state.rpc.find(r => r.name === 'estim_quote')?.args['payload'] as { lines: { t: string; q: number }[] }).lines.filter(l => l.t !== 'Framkörning').map(l => `${l.t}: ${l.q}`);
const savedThread = () => state.updates.filter(u => u.table === 'threads').map(u => u.data).find(d => 'interpretation' in d) as { facts: string[][]; interpretation: Record<string, unknown> };

beforeEach(async () => {
  Object.assign(state, { channel: 'wa', address: null, previous: [], calls: [], rpc: [], updates: [] });
  state.messages = [
    { from: 'kund', text: 'Hej, jag vill byta 4 uttag och sätta en dimmer i vardagsrummet. Jag bor på Storgatan 12, Stockholm.', sent_at: '2026-12-01T09:00:00Z' },
    { from: 'vv', text: 'Ca 3 000–3 600 kr om du har rätt till ROT.', sent_at: '2026-12-01T09:10:00Z' },
    { from: 'kund', text: 'Jag har en ny förfrågan: byta 6 uttag i garaget.', sent_at: '2026-12-01T10:00:00Z' },
  ];
  vi.stubGlobal('Deno', { serve: (handler: (req: Request) => Promise<Response>) => { state.handler = handler; }, env: { get: () => undefined } });
  vi.resetModules();
  const edgeModule = '../../supabase/functions/interpret-request/index.ts';
  await import(/* @vite-ignore */ edgeModule);
});
const run = async () => (await state.handler!(new Request('https://test.example/interpret-request', { method: 'POST', body: JSON.stringify({ thread_id: 'test-thread' }) }))).json();

describe('interpret-request on WhatsApp: active job, stable mapping, safe address', () => {
  it('a new request quotes only the new job, as ordinary outlets, and saves the customer\'s own address into the empty field', async () => {
    state.answer = interpretation({ job_relation: 'ny_forfragan',
      items: [{ moment_id: 'grounded', moment_name: 'Byte till jordat uttag', quantity: 6, unit: 'st', note: null, evidence: 'byta 6 uttag i garaget' },
        { moment_id: 'dimmer', moment_name: 'Dimmer', quantity: 1, unit: 'st', note: null, evidence: 'sätta en dimmer i vardagsrummet' }],
      customer_address: { value: 'Storgatan 12, Stockholm', evidence: 'Jag bor på Storgatan 12, Stockholm' }, job_address: null });
    await run();
    expect(savedLines()).toEqual(['Byte av uttag: 3', 'Byte av uttag · material: 6']);
    const thread = savedThread();
    expect(thread.facts).toEqual(expect.arrayContaining([['warn', 'Utelämnat från ett tidigare jobb: Dimmer'], ['info', expect.stringContaining('kunden nämnde inte jordat')]]));
    expect(state.updates).toContainEqual({ table: 'customers', data: { address: 'Storgatan 12, Stockholm' } });
    expect(thread.interpretation['customer_address']).toBe('Storgatan 12, Stockholm');
    // The model got the WhatsApp rules, the earlier mapping and the extended tool.
    expect(state.calls[0]!.content.map(c => c.text).join('\n')).toContain('WHATSAPP-REGLER FÖR TOLKNINGEN');
    expect(Object.keys(state.calls[0]!.tool.input_schema.properties)).toEqual(expect.arrayContaining(['job_relation', 'customer_address', 'job_address']));
  });
  it('a change keeps the earlier mapping with the new quantity; a conflicting stored address is reported, never overwritten', async () => {
    state.previous = [{ moment_id: 'plain', moment_name: 'Byte av uttag', quantity: 4, unit: 'st', note: null }];
    state.address = 'Kvarngatan 2, Kista';
    state.messages[2] = { from: 'kund', text: 'Kan vi ta 6 uttag i stället? Jag bor på Storgatan 12.', sent_at: '2026-12-01T10:00:00Z' };
    state.answer = interpretation({ job_relation: 'andring',
      items: [{ moment_id: 'grounded', moment_name: 'Byte till jordat uttag', quantity: 6, unit: 'st', note: null, evidence: 'ta 6 uttag' }],
      customer_address: { value: 'Storgatan 12', evidence: 'Jag bor på Storgatan 12' }, job_address: null });
    await run();
    expect(savedLines()).toEqual(['Byte av uttag: 3', 'Byte av uttag · material: 6']);
    expect(state.updates.some(u => u.table === 'customers')).toBe(false);
    expect(savedThread().facts).toContainEqual(['warn', 'Kunden angav adressen Storgatan 12, men kortet har Kvarngatan 2, Kista. Kontrollera innan något ändras.']);
  });
});

describe('interpret-request on WhatsApp: a new job fails closed', () => {
  it('a first request prices only work the customer wrote; inferred work is reported for review and the interpretation is low confidence', async () => {
    state.messages = [{ from: 'kund', text: 'Hej! Jag vill byta 4 uttag i köket.', sent_at: '2026-12-01T09:00:00Z' }];
    state.answer = interpretation({ job_relation: 'foljdfraga', assumptions: ['Vanliga infällda uttag'],
      items: [{ moment_id: 'plain', moment_name: 'Byte av uttag', quantity: 4, unit: 'st', note: null, evidence: 'byta 4 uttag i köket' },
        { moment_id: 'dimmer', moment_name: 'Dimmer', quantity: 1, unit: 'st', note: null, evidence: null }] });
    await run();
    expect(savedLines()).toEqual(['Byte av uttag: 2', 'Byte av uttag · material: 4']);
    const thread = savedThread();
    expect(thread.facts).toContainEqual(['warn', 'Inte prissatt, kunden har inte bett om det: Dimmer. Kontrollera innan svaret skickas.']);
    expect(thread.interpretation).toMatchObject({ unverified_items: ['Dimmer'], confidence: 'låg', auto_send_allowed: false, assumptions: ['Vanliga infällda uttag'] });
  });
  it('a genuine follow-up keeps the existing job unchanged', async () => {
    state.previous = [{ moment_id: 'plain', moment_name: 'Byte av uttag', quantity: 4, unit: 'st', note: null }, { moment_id: 'dimmer', moment_name: 'Dimmer', quantity: 1, unit: 'st', note: null }];
    state.messages[2] = { from: 'kund', text: 'Hur lång tid tar det?', sent_at: '2026-12-01T10:00:00Z' };
    state.answer = interpretation({ job_relation: 'foljdfraga',
      items: [{ moment_id: 'plain', moment_name: 'Byte av uttag', quantity: 4, unit: 'st', note: null, evidence: null }, { moment_id: 'dimmer', moment_name: 'Dimmer', quantity: 1, unit: 'st', note: null, evidence: null }] });
    await run();
    expect(savedLines()).toEqual(['Byte av uttag: 2', 'Byte av uttag · material: 4', 'Dimmer: 0.5', 'Dimmer · material: 1']);
    expect(savedThread().interpretation['unverified_items']).toEqual([]);
  });
});

describe('interpret-request on email: unchanged', () => {
  it('gets neither the WhatsApp rules nor the extended tool, and its items are used as interpreted', async () => {
    state.channel = 'email';
    state.answer = interpretation({ items: [{ moment_id: 'grounded', moment_name: 'Byte till jordat uttag', quantity: 6, unit: 'st', note: null }] });
    await run();
    expect(state.calls[0]!.content.map(c => c.text).join('\n')).not.toContain('WHATSAPP-REGLER');
    expect(Object.keys(state.calls[0]!.tool.input_schema.properties)).not.toContain('job_relation');
    expect(savedLines()).toEqual(['Byte till jordat uttag: 4.8', 'Byte till jordat uttag · material: 6']);
    expect(state.updates.some(u => u.table === 'customers')).toBe(false);
  });
});
