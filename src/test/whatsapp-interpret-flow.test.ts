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
  // QUOTE_KEEP_EDITS cases: the flag's value, the tables read, and the rows those reads return.
  env: {} as Record<string, string>,
  tables: [] as string[],
  rows: {} as Record<string, unknown>,
  aiQuote: null as unknown,
  failing: [] as string[],
  // CASES: the status filters added to a thread update (neq).
  neqs: [] as { table: string; column: string; value: unknown; data: Record<string, unknown> | null }[],
}));
const catalog = [
  { id: 'plain', name: 'Byte av uttag', unit: 'st', role: 'elektriker', hours_per_unit: 0.5, material_per_unit_ex_vat: 60, rot_eligible: true },
  { id: 'grounded', name: 'Byte till jordat uttag', unit: 'st', role: 'elektriker', hours_per_unit: 0.8, material_per_unit_ex_vat: 120, rot_eligible: true },
  { id: 'dimmer', name: 'Dimmer', unit: 'st', role: 'elektriker', hours_per_unit: 0.5, material_per_unit_ex_vat: 300, rot_eligible: true },
];
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireCompany: async () => ({ companyId: 'test-company', db: {
  from: (table: string) => {
    state.tables.push(table);
    let byVersion = false;
    let updating: Record<string, unknown> | null = null;
    const rows: Record<string, unknown> = {
      threads: { id: 'test-thread', customer_id: 'test-customer', place: null, channel: state.channel, interpretation: { items: state.previous } },
      companies: { hourly_rate_ex_vat: 600, travel_fee: 400 }, moments: catalog,
      customers: { name: 'Erik', place: null, address: state.address }, quotes: { nr: '1001' }, ...state.rows,
    };
    const read = () => state.failing.includes(table) ? { data: null, error: { message: 'failed' } }
      : { data: table === 'quotes' && byVersion ? state.aiQuote : rows[table] ?? null, error: null };
    const builder = {
      select: () => builder, eq: (column?: string) => { if (column === 'version') byVersion = true; return builder; }, in: () => builder,
      or: () => builder, order: () => builder, limit: () => builder,
      update: (data: Record<string, unknown>) => { state.updates.push({ table, data }); updating = data; return builder; },
      neq: (column: string, value: unknown) => { state.neqs.push({ table, column, value, data: updating }); return builder; },
      maybeSingle: async () => read(), single: async () => ({ data: rows[table], error: null }),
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
  Object.assign(state, { channel: 'wa', address: null, previous: [], calls: [], rpc: [], updates: [], env: {}, tables: [], rows: {}, aiQuote: null, failing: [], neqs: [] });
  state.messages = [
    { from: 'kund', text: 'Hej, jag vill byta 4 uttag och sätta en dimmer i vardagsrummet. Jag bor på Storgatan 12, Stockholm.', sent_at: '2026-12-01T09:00:00Z' },
    { from: 'vv', text: 'Ca 3 000–3 600 kr om du har rätt till ROT.', sent_at: '2026-12-01T09:10:00Z' },
    { from: 'kund', text: 'Jag har en ny förfrågan: byta 6 uttag i garaget.', sent_at: '2026-12-01T10:00:00Z' },
  ];
  vi.stubGlobal('Deno', { serve: (handler: (req: Request) => Promise<Response>) => { state.handler = handler; }, env: { get: (name: string) => state.env[name] } });
  vi.resetModules();
  const edgeModule = '../../supabase/functions/interpret-request/index.ts';
  await import(/* @vite-ignore */ edgeModule);
});
const run = async () => (await state.handler!(new Request('https://test.example/interpret-request', { method: 'POST', body: JSON.stringify({ thread_id: 'test-thread' }) }))).json();
const post = async (body: Record<string, unknown>) => state.handler!(new Request('https://test.example/interpret-request', { method: 'POST', body: JSON.stringify({ thread_id: 'test-thread', ...body }) }));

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

describe('interpret-request: QUOTE_KEEP_EDITS', () => {
  const uttag = (q: number) => ({ moment_id: 'plain', moment_name: 'Byte av uttag', quantity: q, unit: 'st', note: null, evidence: 'byta uttag' });
  const line = (t: string, typ: string, q: number, u: string, p: number, rot: boolean) => ({ t, typ, q, u, p, rot });
  const aiLines = [line('Byte av uttag', 'arbete', 2, 'h', 600, true), line('Byte av uttag · material', 'material', 4, 'st', 60, false), line('Framkörning', 'resa', 1, 'st', 400, false)];
  const handLines = [line('Rivning', 'arbete', 3, 'h', 500, true), line('Byte av uttag', 'arbete', 2, 'h', 750, true), aiLines[1]!, aiLines[2]!];
  const payload = () => state.rpc.find(r => r.name === 'estim_quote')?.args['payload'] as Record<string, unknown> | undefined;
  const edited = () => {
    state.channel = 'email';
    state.answer = interpretation({ items: [uttag(6)] });
    state.rows = { quotes: { nr: '1001', version: 3, lines: handLines, owners: 2, add_on: true, prisform: 'fast' }, audit_log: { after: { thread_id: 'test-thread', by: 'ai', version: 2 } }, sent_quotes: null };
    state.aiQuote = { lines: aiLines };
  };

  it('flag off, or a channel it does not list: no extra read and the same save as today', async () => {
    for (const flag of [undefined, '', 'whatsapp']) {
      Object.assign(state, { rpc: [], tables: [], env: flag === undefined ? {} : { QUOTE_KEEP_EDITS: flag } });
      edited();
      await run();
      expect(state.tables).not.toContain('audit_log');
      expect(state.tables).not.toContain('sent_quotes');
      expect(state.tables.filter(t => t === 'threads')).toHaveLength(3);
      expect(payload()).toEqual({ by: 'ai', nr: 'auto', owners: 1, addOn: false, prisform: 'ungefar',
        lines: [line('Byte av uttag', 'arbete', 3, 'h', 600, true), line('Byte av uttag · material', 'material', 6, 'st', 60, false), aiLines[2]] });
    }
  });
  it('flag on: hand edits, the line order and the quote settings survive, and the AI\'s other quantity is noted', async () => {
    edited();
    state.env = { QUOTE_KEEP_EDITS: 'email' };
    await run();
    expect(payload()).toEqual({ by: 'ai', nr: 'auto', owners: 2, addOn: true, prisform: 'fast',
      lines: [handLines[0], handLines[1], line('Byte av uttag · material', 'material', 6, 'st', 60, false), aiLines[2]] });
    expect(savedThread().facts).toContainEqual(['warn', 'AI föreslår 3 h för Byte av uttag. Kontrollera.']);
  });
  it('flag on, WhatsApp, nobody edited: the same lines as with the flag off', async () => {
    state.messages = [{ from: 'kund', text: 'Hej! Jag vill byta 6 uttag i köket.', sent_at: '2026-12-01T09:00:00Z' }];
    state.answer = interpretation({ job_relation: 'ny_forfragan', items: [uttag(6)] });
    await run();
    const today = payload();
    Object.assign(state, { rpc: [], env: { QUOTE_KEEP_EDITS: 'whatsapp' },
      rows: { quotes: { nr: '1001', version: 2, lines: aiLines, owners: 1, add_on: false, prisform: 'ungefar' }, audit_log: { after: { version: 2 } }, sent_quotes: null } });
    await run();
    expect(payload()).toEqual(today);
  });
  it('flag on, first quote of a thread: saved as today', async () => {
    edited();
    Object.assign(state, { env: { QUOTE_KEEP_EDITS: 'email' }, rows: { quotes: null, audit_log: null, sent_quotes: null } });
    await run();
    expect(payload()).toMatchObject({ owners: 1, addOn: false, prisform: 'ungefar', lines: [{ t: 'Byte av uttag', q: 3 }, { q: 6 }, { t: 'Framkörning' }] });
  });
  it('a won quote gets no new version: a won thread, or a sent quote the customer accepted or went on with', async () => {
    for (const rows of [{ threads: { id: 'test-thread', customer_id: 'test-customer', place: null, channel: 'email', interpretation: null, status: 'vunnen' } },
      { sent_quotes: { decision: 'accepted' } }, { sent_quotes: { decision: 'proceeded' } }]) {
      edited();
      Object.assign(state, { rpc: [], updates: [], env: { QUOTE_KEEP_EDITS: 'email' }, rows: { ...state.rows, ...rows } });
      await run();
      expect(state.rpc).toEqual([]);
      expect(savedThread().facts).toContainEqual(['info', 'Kunden har skrivit om en vunnen offert. Ändringar blir ett tillägg.']);
    }
    edited();
    Object.assign(state, { rpc: [], env: { QUOTE_KEEP_EDITS: 'email' }, rows: { ...state.rows, sent_quotes: { decision: 'declined' } } });
    await run();
    expect(payload()).toBeDefined();
  });
  it('a failed read saves no new version and says so', async () => {
    for (const table of ['sent_quotes', 'quotes', 'audit_log']) {
      edited();
      Object.assign(state, { rpc: [], updates: [], env: { QUOTE_KEEP_EDITS: 'email' }, failing: [table] });
      await run();
      expect(state.rpc).toEqual([]);
      expect(savedThread().facts).toContainEqual(['warn', 'Offerten kunde inte läsas, så ingen ny version sparades. Kontrollera offerten.']);
    }
  });

  it('flag off: the saved interpretation carries none of the keep-edits fields', async () => {
    edited();
    await run();
    for (const field of ['quote_ai_lines', 'price_choices', 'price_conflicts', 'price_kept']) expect(savedThread().interpretation).not.toHaveProperty(field);
  });

  describe('hand edits survive message after message (the AI\'s own lines are kept on the thread)', () => {
    const thread = (interpretation: unknown) => ({ id: 'test-thread', customer_id: 'test-customer', place: null, channel: 'email', interpretation });
    // One customer message: the quote in the database is what the previous run saved, plus the person's edits.
    const message = async (quantity: number, current: unknown[], previous: unknown) => {
      Object.assign(state, { rpc: [], updates: [], channel: 'email', env: { QUOTE_KEEP_EDITS: 'email' }, answer: interpretation({ items: [uttag(quantity)] }),
        rows: { threads: thread(previous), quotes: { nr: '1001', version: 9, lines: current, owners: 1, add_on: false, prisform: 'ungefar' }, audit_log: { after: { thread_id: 'test-thread', by: 'ai', version: 9 } }, sent_quotes: null } });
      // The latest AI version in audit_log is the merged one: the same lines as the current version.
      state.aiQuote = { lines: current };
      await run();
      return { lines: (payload() as { lines: ReturnType<typeof line>[] }).lines, saved: savedThread().interpretation };
    };

    it('a hand price, a hand-added line and a hand-removed line are kept over three messages', async () => {
      // The person raised the hourly price, added Rivning and removed the material line.
      const start = [line('Rivning', 'arbete', 3, 'h', 500, true), line('Byte av uttag', 'arbete', 2, 'h', 750, true), aiLines[2]!];
      let current = start, previous: unknown = { items: [], quote_ai_lines: aiLines };
      for (const quantity of [6, 8, 10]) {
        const out = await message(quantity, current, previous);
        expect(out.lines.map(l => `${l.t}: ${l.p}`)).toEqual(['Rivning: 500', 'Byte av uttag: 750', 'Framkörning: 400']);
        // What is stored for the next run is the AI's own lines, not the merged version.
        expect(out.saved['quote_ai_lines']).toEqual([line('Byte av uttag', 'arbete', quantity / 2, 'h', 600, true), line('Byte av uttag · material', 'material', quantity, 'st', 60, false), aiLines[2]]);
        current = out.lines; previous = out.saved;
      }
    });
    it('without stored AI lines (the first run with the flag on) the latest AI version in audit_log is used', async () => {
      edited();
      state.env = { QUOTE_KEEP_EDITS: 'email' };
      await run();
      expect((payload() as { lines: { p: number }[] }).lines[1]).toMatchObject({ t: 'Byte av uttag', p: 750 });
      expect(savedThread().interpretation['quote_ai_lines']).toMatchObject([{ t: 'Byte av uttag', q: 3, p: 600 }, { q: 6 }, { t: 'Framkörning' }]);
    });
    it('a won quote does not advance the stored AI lines', async () => {
      edited();
      Object.assign(state, { env: { QUOTE_KEEP_EDITS: 'email' }, rows: { ...state.rows, threads: thread({ items: [], quote_ai_lines: aiLines }), sent_quotes: { decision: 'accepted' } } });
      await run();
      expect(savedThread().interpretation).toMatchObject({ quote_ai_lines: aiLines, price_conflicts: [] });
    });
  });

  describe('price choice: a price set by hand meets the price list', () => {
    const thread = (interpretation: unknown) => ({ id: 'test-thread', customer_id: 'test-customer', place: null, channel: 'email', interpretation });
    const hand = line('Dimmer (Ej i prislista)', 'arbete', 1, 'st', 900, false);
    const dimmer = [line('Dimmer', 'arbete', 0.5, 'h', 600, true), line('Dimmer · material', 'material', 1, 'st', 300, false)];
    const unpricedBefore = [line('Dimmer (Ej i prislista)', 'arbete', 1, 'st', 0, false), aiLines[2]!];
    const setup = (previous: Record<string, unknown>) => {
      Object.assign(state, { rpc: [], updates: [], channel: 'email', env: { QUOTE_KEEP_EDITS: 'email' },
        answer: interpretation({ items: [{ moment_id: 'dimmer', moment_name: 'Dimmer', quantity: 1, unit: 'st', note: null }] }),
        rows: { threads: thread({ items: [], quote_ai_lines: unpricedBefore, ...previous }), quotes: { nr: '1001', version: 4, lines: [hand, aiLines[2]], owners: 1, add_on: false, prisform: 'ungefar' }, audit_log: null, sent_quotes: null } });
    };
    const conflict = { name: 'Dimmer', hand, list: dimmer };

    it('without a choice: the hand line stays alone and the conflict is saved for the box', async () => {
      setup({});
      await run();
      expect((payload() as { lines: unknown[] }).lines).toEqual([hand, aiLines[2]]);
      expect(savedThread().interpretation).toMatchObject({ price_conflicts: [conflict], price_kept: [], price_choices: {} });
      expect(savedThread().facts.flat().join(' ')).not.toContain('prislistan');
    });
    it('"hand" from a signed-in person: kept, remembered, and nothing waits', async () => {
      setup({ price_conflicts: [conflict] });
      expect((await post({ price_choice: { name: 'Dimmer', use: 'hand' } })).status).toBe(200);
      expect((payload() as { lines: unknown[] }).lines).toEqual([hand, aiLines[2]]);
      expect(savedThread().interpretation).toMatchObject({ price_conflicts: [], price_kept: [conflict], price_choices: { dimmer: 'hand' } });
    });
    it('"list" from a signed-in person: the price list\'s lines replace the hand line', async () => {
      setup({ price_conflicts: [conflict] });
      expect((await post({ price_choice: [{ name: 'dimmer', use: 'list' }] })).status).toBe(200);
      expect((payload() as { lines: unknown[] }).lines).toEqual([...dimmer, aiLines[2]]);
      expect(savedThread().interpretation).toMatchObject({ price_conflicts: [], price_kept: [], price_choices: { dimmer: 'list' } });
    });
    it('the choice is carried to the next customer message without being sent again', async () => {
      setup({ price_choices: { dimmer: 'hand' }, quote_ai_lines: [...dimmer, aiLines[2]] });
      await run();
      expect((payload() as { lines: unknown[] }).lines).toEqual([hand, aiLines[2]]);
      expect(savedThread().interpretation).toMatchObject({ price_conflicts: [], price_kept: [conflict], price_choices: { dimmer: 'hand' } });
    });
    it('"Ersätt" later: a kept item can be switched to the price list', async () => {
      setup({ price_choices: { dimmer: 'hand' }, price_kept: [conflict], quote_ai_lines: [...dimmer, aiLines[2]] });
      expect((await post({ price_choice: { name: 'Dimmer', use: 'list' } })).status).toBe(200);
      expect((payload() as { lines: unknown[] }).lines).toEqual([...dimmer, aiLines[2]]);
      expect(savedThread().interpretation).toMatchObject({ price_choices: { dimmer: 'list' }, price_kept: [] });
    });
    it('refuses an unknown item or value, and any choice with the flag off, before anything is changed', async () => {
      for (const choice of [{ name: 'Annat', use: 'list' }, { name: 'Dimmer', use: 'both' }, 'list', []]) {
        setup({ price_conflicts: [conflict] });
        const res = await post({ price_choice: choice });
        expect(res.status).toBe(400);
        expect(state.rpc).toEqual([]);
        expect(state.updates).toEqual([]);
        expect(state.calls).toEqual([]);
      }
      setup({ price_conflicts: [conflict] });
      state.env = {};
      expect((await post({ price_choice: { name: 'Dimmer', use: 'list' } })).status).toBe(400);
      expect(state.updates).toEqual([]);
    });
  });
});

describe('interpret-request: CASES leaves a won case won', () => {
  const answer = () => interpretation({ items: [{ moment_id: 'plain', moment_name: 'Byte av uttag', quantity: 2, unit: 'st', note: null, evidence: 'byta 4 uttag' }] });
  it('with CASES on for the channel the status updates skip a thread that is vunnen', async () => {
    state.channel = 'email';
    state.env = { CASES: 'email' };
    state.answer = answer();
    await run();
    expect(state.updates).toContainEqual({ table: 'threads', data: { status: 'analys' } });
    expect(state.neqs).toEqual([{ table: 'threads', column: 'status', value: 'vunnen', data: { status: 'analys' } }]);
  });
  it('a failed run sets svar only on a thread that is not won', async () => {
    state.channel = 'email';
    state.env = { CASES: 'email' };
    state.answer = null as unknown as Record<string, unknown>; // the model gives nothing usable: the run fails
    await run();
    expect(state.neqs.map(n => n.data)).toEqual([{ status: 'analys' }, { status: 'svar' }]);
  });
  it.each([
    ['CASES off', 'email', {}],
    ['CASES on for email, a WhatsApp thread', 'wa', { CASES: 'email' }],
  ])('%s: the update is today\'s', async (_name, channel, env) => {
    state.channel = channel;
    state.env = env;
    state.answer = answer();
    await run();
    expect(state.updates).toContainEqual({ table: 'threads', data: { status: 'analys' } });
    expect(state.neqs).toEqual([]);
  });
});
