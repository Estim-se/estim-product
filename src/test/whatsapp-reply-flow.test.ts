import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canSendDraft } from '@/lib/can-send-draft';

const state = vi.hoisted(() => ({
  handler: null as null | ((req: Request) => Promise<Response>),
  calls: [] as { system: string; messages: { content: string }[] }[],
  replies: [] as { text: string; why: string; answered_questions: string[]; document_ids: string[]; material_product_reference: string | null; commitments?: unknown }[],
  saved: null as null | Record<string, unknown>,
  writes: [] as string[],
  replyArrivesDuringModel: false,
  settings: [] as boolean[],
  library: [] as { id: string; name: string; doc_type: string; description: string; file_path: string; file_name: string }[],
  deliveries: [] as { document_id: string; message_id: string; created_at: string }[],
  latest: 'har ni försäkring?',
  unverified: null as null | string[],
  customerName: 'Erik',
  env: {} as Record<string, string>,
  neqs: [] as string[], // CASES: status filters on thread updates, as "table.column!=value"
  extra: {} as Record<string, unknown>,
  versions: null as null | { version: number; created_at: string; lines: { t: string; typ: string; q: number }[] }[],
  history: [
    { from: 'kund', text: 'Jag behöver spotlights och 23 uttag.', sent_at: '2026-11-20T10:00:00Z' },
    { from: 'ai', text: 'Ca 20 000–24 000 kr. Gäller det byte av alla 23 uttag?', sent_at: '2026-11-20T10:01:00Z' },
    { from: 'kund', text: 'har ni försäkring?', sent_at: '2026-11-20T10:02:00Z' },
  ],
}));
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireCompany: async () => ({ companyId: 'test-company', db: {
  from: (table: string) => {
    const rows: Record<string, unknown> = {
      threads: { id: 'test-thread', customer_id: 'test-customer', interpretation: { customer_questions: [{ question: 'Vad kostar spotlights?' }], follow_up_questions: ['Gäller det byte av alla 23 uttag?'], recommended_action: 'offert', ...(state.unverified ? { unverified_items: state.unverified } : {}), ...state.extra } },
      companies: { name: 'Testfirma', signature: 'Mohamed ali', settings: state.settings }, customers: { name: state.customerName },
      quotes: { nr: '1001', owners: 1, add_on: false, prisform: 'uppskattning', lines: [{ id: 'work', t: 'Byte av uttag', typ: 'arbete', q: 1, p: 700, rot: true }] },
      drafts: { channel: 'wa', variant: 'std', attachments: [] }, company_documents: state.library, company_document_deliveries: state.deliveries,
    };
    const builder = {
      select: () => builder, eq: () => builder, order: () => builder, limit: () => builder, range: () => builder,
      neq: (column: string, value: unknown) => { state.neqs.push(`${table}.${column}!=${String(value)}`); return builder; },
      update: (data: Record<string, unknown>) => { state.writes.push(table); if (table === 'drafts') state.saved = data; return builder; },
      maybeSingle: async () => ({ data: rows[table], error: null }), single: async () => ({ data: rows[table], error: null }),
      then: (resolve: (data: unknown) => unknown) => Promise.resolve({ data: table === 'quotes' && state.versions ? state.versions : rows[table], error: null }).then(resolve),
    };
    return builder;
  },
} }) }));
vi.mock('../../supabase/functions/_shared/conversation.ts', () => ({
  loadConversation: async () => state.history.map((m, i) => i === state.history.length - 1 ? { ...m, text: state.latest } : m),
  formatConversation: (messages: { from: string; text: string }[]) => messages.map(message => `${message.from}: ${message.text}`).join('\n'),
}));
vi.mock('../../supabase/functions/_shared/log.ts', () => ({ logAiCall: async () => {} }));
vi.mock('../../supabase/functions/_shared/anthropic.ts', () => ({
  AiError: class extends Error {},
  callClaudeTool: async (input: { system: string; messages: { content: string }[] }) => {
    state.calls.push(structuredClone(input));
    if (state.replyArrivesDuringModel) state.history.push({ from: 'vv', text: 'Manuellt svar', sent_at: '2026-11-20T10:03:00Z' });
    const data = state.replies.shift(); if (!data) throw new Error('Missing test reply');
    return { data, model: 'test', durationMs: 1, inputTokens: 1, outputTokens: 1 };
  },
}));

const defaultHistory = structuredClone(state.history);
const response = (text: string) => ({ text, why: 'Test', answered_questions: ['har ni försäkring?'], document_ids: [], material_product_reference: null });
beforeEach(async () => {
  state.calls = []; state.replies = []; state.saved = null; state.writes = []; state.replyArrivesDuringModel = false; state.settings = []; state.library = [];
  state.deliveries = []; state.latest = 'har ni försäkring?'; state.customerName = 'Erik'; state.versions = null; state.unverified = null; state.env = {}; state.neqs = []; state.extra = {}; state.history = structuredClone(defaultHistory);
  vi.stubGlobal('Deno', { serve: (handler: (req: Request) => Promise<Response>) => { state.handler = handler; }, env: { get: (name: string) => state.env[name] } });
  vi.resetModules();
  // Keep Deno-only modules out of the application's TypeScript graph while exercising the real handler in Vitest.
  const edgeModule = '../../supabase/functions/write-reply/index.ts';
  await import(/* @vite-ignore */ edgeModule);
});
async function draft() {
  if (!state.handler) throw new Error('No reply handler');
  return state.handler(new Request('https://test.example/write-reply', { method: 'POST', body: JSON.stringify({ thread_id: 'test-thread', channel: 'wa' }) }));
}
describe('WhatsApp draft generation and persisted review rules', () => {
  it.each(['vv', 'ai'])('refuses drafting after our %s reply without model calls or writes', async from => {
    state.history.push({ from, text: 'Vårt svar', sent_at: '2026-11-20T10:03:00Z' });
    state.history.push({ from: 'sys', text: 'Intern händelse', sent_at: '2026-11-20T10:04:00Z' });
    const result = await draft();
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ code: 'customer_reply_required', error: 'AI kan bara skriva ett svar när kunden har skrivit det senaste meddelandet.' });
    expect(state.calls).toHaveLength(0);
    expect(state.saved).toBeNull();
    expect(state.writes).toEqual([]);
  });
  it('still drafts for a new customer message, ignoring subsequent system notices', async () => {
    state.history.push({ from: 'sys', text: 'Intern händelse', sent_at: '2026-11-20T10:03:00Z' });
    state.replies = [response('Jag behöver kontrollera våra försäkringsuppgifter först.')];
    const result = await draft();
    expect(result.status).toBe(200);
    expect(state.calls).toHaveLength(1);
    expect(state.saved?.['text']).toBe('Jag behöver kontrollera våra försäkringsuppgifter först.');
  });
  it('does not overwrite the draft if a manual reply arrives during generation', async () => {
    state.replyArrivesDuringModel = true;
    state.replies = [response('Jag behöver kontrollera våra försäkringsuppgifter först.')];
    const result = await draft();
    expect(result.status).toBe(409);
    expect(state.calls).toHaveLength(1);
    expect(state.saved).toBeNull();
    expect(state.writes).toEqual([]);
  });
  it.each(['kan du skicka försäkringsbevis, jag har mistat den', 'send på nytt'])('persists an explicitly requested resend: %s', async latest => {
    state.settings = [false, false, false, true]; state.latest = latest;
    state.library = [{ id: 'proof', name: 'Försäkringsbevis', doc_type: 'forsakring', description: 'När kunden frågar om försäkring', file_path: 'test-company/proof.pdf', file_name: 'proof.pdf' }];
    state.deliveries = [{ document_id: 'proof', message_id: 'old-send', created_at: '2026-11-20T10:00:00Z' }];
    state.replies = [{ ...response('Här är vårt försäkringsbevis igen.'), document_ids: ['proof'] }];
    const result = await (await draft()).json();
    expect(result.warnings).toEqual([]); expect(result.document_ids).toEqual(['proof']); expect(state.saved?.['document_ids']).toEqual(['proof']);
  });
  it('blocks an elliptical promise without attachments after both attempts', async () => {
    state.replies = [response('Här kommer det igen'), response('Se bifogat.')];
    const result = await (await draft()).json();
    expect(result.needs_review).toBe(true); expect(state.saved?.['needs_review']).toBe(true); expect(result.document_ids).toEqual([]);
  });
  it('keeps a repeated insurance question factual without resending the old document', async () => {
    state.settings = [false, false, false, true];
    state.library = [{ id: 'proof', name: 'Försäkringsbevis', doc_type: 'forsakring', description: 'När kunden frågar om försäkring', file_path: 'test-company/proof.pdf', file_name: 'proof.pdf' }];
    state.deliveries = [{ document_id: 'proof', message_id: 'old-send', created_at: '2026-11-20T10:00:00Z' }];
    state.replies = [response('Ja, vi har försäkring.')];
    const result = await (await draft()).json();
    expect(result.document_ids).toEqual([]); expect(result.warnings).toEqual([]); expect(result.needs_review).toBe(false);
  });
  it('allows a direct insurance confirmation with the selected library document and no price', async () => {
    state.settings = [false, false, false, true];
    state.library = [{ id: 'insurance-proof', name: 'Försäkringsbevis', doc_type: 'Försäkring', description: 'När kunden frågar om försäkring', file_path: 'test-company/proof.pdf', file_name: 'proof.pdf' }];
    state.replies = [{ ...response('Ja, vi har försäkring. Här är vårt försäkringsbevis.'), document_ids: ['insurance-proof'] }];
    const result = await (await draft()).json();
    expect(result.warnings).toEqual([]);
    expect(result.needs_review).toBe(false);
    expect(result.document_ids).toEqual(['insurance-proof']);
    expect(state.saved?.['document_ids']).toEqual(['insurance-proof']);
    expect(state.calls).toHaveLength(1);
  });
  it('does not force a changed old quote or pending price question into an insurance reply', async () => {
    state.replies = [response('Jag behöver kontrollera våra försäkringsuppgifter först.')];
    const result = await (await draft()).json();
    expect(result.warnings).toEqual([]);
    expect(result.needs_review).toBe(false);
    expect(state.calls).toHaveLength(1);
    const context = state.calls[0]?.messages[0]?.content ?? '';
    expect(context).toContain('PRIS NU: Ge inga belopp');
    expect(context).not.toContain('MÖJLIGA PRISAVGÖRANDE FÖLJDFRÅGOR');
    expect(context).toContain('SENASTE MEDDELANDE FRÅN KUNDEN (enda meddelandet du ska besvara):\nhar ni försäkring?');
    expect(state.saved?.['text']).toBe('Jag behöver kontrollera våra försäkringsuppgifter först.');
  });
  it('retries repeated pending questions and retains review-required status if both attempts fail', async () => {
    state.replies = [response('Gäller det byte av alla 23 uttag?'), response('Ska vi byta alla 23 uttag?')];
    const result = await (await draft()).json();
    expect(state.calls).toHaveLength(2);
    expect(result.needs_review).toBe(true);
    expect(state.saved?.['needs_review']).toBe(true);
  });
  it('retries the reported generic material claim and saves only the corrected reply when retry succeeds', async () => {
    state.replies = [response('I priset ingår arbete, material och framkörning.'), response('Jag behöver kontrollera våra försäkringsuppgifter först.')];
    const result = await (await draft()).json();
    expect(state.calls).toHaveLength(2);
    expect(result.warnings).toEqual([]);
    expect(state.saved?.['text']).toBe('Jag behöver kontrollera våra försäkringsuppgifter först.');
  });

  // Demo safety (2026-12-01): every unresolved WhatsApp problem needs review, which blocks automatic sending.
  it('a reply still breaking a rule after the retry is saved as needing review, with its warnings', async () => {
    state.replies = [response('Vi föreslår ett platsbesök.'), response('Vi föreslår ett platsbesök.')];
    const result = await (await draft()).json();
    expect(state.calls).toHaveLength(2);
    expect(result.warnings).toContain('Inget platsbesök för det här jobbet');
    expect(result.needs_review).toBe(true);
    expect(state.saved?.['needs_review']).toBe(true);
    expect(state.saved?.['warnings']).toEqual(result.warnings);
  });
  it('an invented time is retried, and still invented it needs review', async () => {
    state.replies = [{ ...response('Vi kan komma på fredag kl 9.'), commitments: [] }, { ...response('Vi kan komma på fredag kl 9.'), commitments: [{ quote: 'fredag kl 9', kind: 'forslag', evidence: 'fredag kl 9' }] }];
    const result = await (await draft()).json();
    expect(state.calls).toHaveLength(2);
    expect(state.calls[1]?.messages.at(-1)?.content).toContain('Åtagenderegel');
    expect(result.needs_review).toBe(true);
  });
  it('a booking the firm already confirmed in the conversation is acknowledged without warnings', async () => {
    state.history = [
      { from: 'kund', text: 'Kan ni byta fyra uttag i köket?', sent_at: '2026-11-20T10:00:00Z' },
      { from: 'vv', text: 'Toppen, då är det bokat onsdag 10 december kl 8.', sent_at: '2026-11-20T10:05:00Z' },
      { from: 'kund', text: 'Ska jag flytta något innan ni kommer?', sent_at: '2026-11-20T10:06:00Z' },
    ];
    state.latest = 'Ska jag flytta något innan ni kommer?';
    state.replies = [{ ...response('Töm gärna bänken närmast uttagen innan vi kommer onsdag kl 8.'), commitments: [{ quote: 'onsdag kl 8', kind: 'bekraftat', evidence: 'bokat onsdag 10 december kl 8' }] }];
    const result = await (await draft()).json();
    expect(result.warnings).toEqual([]);
    expect(result.needs_review).toBe(false);
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]?.messages[0]?.content).toContain('vv: Toppen, då är det bokat onsdag 10 december kl 8.');
  });
  it('never greets with "Okänd kund"; a plain first name is used', async () => {
    state.customerName = 'Okänd kund';
    state.replies = [response('Jag behöver kontrollera våra försäkringsuppgifter först.')];
    await draft();
    const context = state.calls[0]?.messages[0]?.content ?? '';
    expect(context.startsWith('KUND: \n')).toBe(true);
    expect(context).not.toContain('Okänd');
  });
  it('a price question gets the price instruction; the prompt is the WhatsApp one with the commitment rule', async () => {
    state.latest = 'Vad kostar det ungefär?';
    state.replies = [response('Jag återkommer med pris.'), response('Jag återkommer med pris.')];
    await draft();
    expect(state.calls[0]?.messages[0]?.content).toContain('PRIS NU: Ge första eller ändrade priset');
    expect(state.calls[0]?.system).toContain('Tider och åtaganden: lova eller hitta aldrig på');
  });

  // Reliability (2026-12-02): a genuine change of the job is priced even on a side question; facts need a person.
  const versionLines = (q: number) => [{ t: 'Byte av uttag', typ: 'arbete', q }, { t: 'Framkörning', typ: 'resa', q: 1 }];
  it('an insurance question after a genuine change of the job still gets the updated price', async () => {
    state.versions = [{ version: 2, created_at: '2026-11-20T10:01:30Z', lines: versionLines(30) }, { version: 1, created_at: '2026-11-20T10:00:30Z', lines: versionLines(23) }];
    state.replies = [response('Ja, vi har försäkring.'), response('Ja, vi har försäkring.')];
    await draft();
    const context = state.calls[0]?.messages[0]?.content ?? '';
    expect(context).toContain('PRIS NU: Jobbet har ändrats sedan förra priset');
  });
  it('an insurance question with an unchanged job gets no price', async () => {
    state.versions = [{ version: 2, created_at: '2026-11-20T10:01:30Z', lines: versionLines(23) }, { version: 1, created_at: '2026-11-20T10:00:30Z', lines: versionLines(23) }];
    state.replies = [response('Jag behöver kontrollera våra försäkringsuppgifter först.')];
    const result = await (await draft()).json();
    expect(state.calls[0]?.messages[0]?.content).toContain('PRIS NU: Ge inga belopp');
    expect(result.warnings).toEqual([]);
  });
  it('an invented insurance coverage claim is retried and, if it remains, needs review', async () => {
    state.replies = [response('Ja, vår försäkring täcker skador på ledningar.'), response('Ja, vår försäkring täcker skador på ledningar.')];
    const result = await (await draft()).json();
    expect(state.calls).toHaveLength(2);
    expect(result.warnings.some((w: string) => w.startsWith('Faktaregel'))).toBe(true);
    expect(result.needs_review).toBe(true);
  });

  it('work left out of a new job as unverified holds the draft for review (no automatic sending)', async () => {
    state.unverified = ['Dimmer'];
    state.replies = [response('Jag behöver kontrollera våra försäkringsuppgifter först.')];
    const result = await (await draft()).json();
    expect(state.calls).toHaveLength(1);
    expect(result.warnings).toEqual(['Underlag saknas: Dimmer är inte prissatt eftersom kunden inte har bett om det. Kontrollera innan svaret skickas.']);
    expect(result.needs_review).toBe(true);
    expect(state.saved?.['needs_review']).toBe(true);
  });
});

describe('write-reply: price choice (QUOTE_KEEP_EDITS)', () => {
  const conflict = { name: 'Golvvärme', hand: { t: 'Golvvärme (Ej i prislista)', typ: 'arbete', q: 1, u: 'st', p: 900, rot: false },
    list: [{ t: 'Golvvärme', typ: 'arbete', q: 2, u: 'h', p: 500, rot: true }] };

  it('holds the draft while a choice waits: no model call, an empty draft with "Välj pris: X" and no documents', async () => {
    state.env = { QUOTE_KEEP_EDITS: 'whatsapp' };
    state.extra = { price_conflicts: [conflict] };
    const result = await draft();
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ text: '', warnings: ['Välj pris: Golvvärme'], needs_review: true, price_choices: ['Golvvärme'] });
    expect(state.calls).toHaveLength(0);
    expect(state.saved).toMatchObject({ text: '', edited: false, warnings: ['Välj pris: Golvvärme'], needs_review: true, document_ids: [] });
  });
  it.each([[{}], [{ QUOTE_KEEP_EDITS: 'email' }], [{ QUOTE_KEEP_EDITS: '' }]])('flag off or another channel (%j): the reply is written as today', async env => {
    state.env = env;
    state.extra = { price_conflicts: [conflict] };
    state.replies = [response('Jag behöver kontrollera våra försäkringsuppgifter först.')];
    const result = await (await draft()).json();
    expect(state.calls).toHaveLength(1);
    expect(result.text).toBe('Jag behöver kontrollera våra försäkringsuppgifter först.');
    expect(result).not.toHaveProperty('price_choices');
  });
  it('flag on and nothing waiting: the reply is written as today', async () => {
    state.env = { QUOTE_KEEP_EDITS: 'whatsapp' };
    state.extra = { price_conflicts: [], price_kept: [conflict], price_choices: { golvvärme: 'hand' } };
    state.replies = [response('Jag behöver kontrollera våra försäkringsuppgifter först.')];
    expect((await (await draft()).json()).text).toBe('Jag behöver kontrollera våra försäkringsuppgifter först.');
    expect(state.calls).toHaveLength(1);
  });
});

describe('write-reply: CASES leaves a won case won', () => {
  // This file's fake database is built for WhatsApp drafts; an email draft may end in the error path, which returns the
  // thread to svar through the same guarded update, so only the thread update is checked here.
  const post = (channel: string) => state.handler!(new Request('https://test.example/write-reply', { method: 'POST', body: JSON.stringify({ thread_id: 'test-thread', channel }) }));
  it('with CASES on for email an email draft returns the thread to svar only when it is not won', async () => {
    state.env = { CASES: 'email' };
    state.replies = [response('Ja, vi har ansvarsförsäkring.')];
    await post('email');
    expect(state.writes).toContain('threads');
    expect(state.neqs).toEqual(['threads.status!=vunnen']);
  });
  it.each([['CASES off', 'email', {}], ['CASES on for email, a WhatsApp draft', 'wa', { CASES: 'email' }]])('%s: the update is today\'s', async (_name, channel, env) => {
    state.env = env;
    state.replies = [response('Ja, vi har ansvarsförsäkring.')];
    await post(channel);
    expect(state.writes).toContain('threads');
    expect(state.neqs).toEqual([]);
  });
});

describe('write-reply: question-list notices do not block approval', () => {
  const post = (channel: 'email' | 'wa') => state.handler!(new Request('https://test.example/write-reply', { method: 'POST', body: JSON.stringify({ thread_id: 'test-thread', channel }) }));
  const gateFor = (channel: 'email' | 'wa', result: { text: string; warnings: string[]; needs_review: boolean }, edited = false) => canSendDraft(
    { pendingSender: null, waWin: true },
    { text: result.text, v: 'std', ch: channel, att: [], edited, warn: result.warnings, review: Boolean(result.needs_review) && result.warnings.length > 0 },
    true,
  );
  const questionListWithNotices = (questionText = 'Hur många uttag gäller det?') => ({
    items: [
      { id: 'q1', text: questionText, status: 'stalld', asked: 2, asked_at: '2026-11-20T10:03:00Z', evidence: null, likely: false },
      { id: 'q2', text: 'Vilken årsmodell har elcentralen?', status: 'vet_inte', asked: 1, asked_at: '2026-11-20T10:01:00Z', evidence: 'vet inte', likely: false },
    ],
  });
  const noticeHistory = (questionText = 'Hur många uttag gäller det?') => {
    // Previous company replies gave the quote's estimate range (788-963 kr inkl. moms) and asked the question twice.
    state.history = [
      { from: 'kund', text: 'Jag behöver byta ett uttag.', sent_at: '2026-11-20T10:00:00Z' },
      { from: 'ai', text: `Ca 788–963 kr inkl. moms. ${questionText}`, sent_at: '2026-11-20T10:01:00Z' },
      { from: 'kund', text: 'Okej, tack.', sent_at: '2026-11-20T10:02:00Z' },
      { from: 'ai', text: `Jag kan ha missat att det besvarats, men ${questionText.charAt(0).toLowerCase()}${questionText.slice(1)}`, sent_at: '2026-11-20T10:03:00Z' },
      { from: 'kund', text: 'har ni försäkring?', sent_at: '2026-11-20T10:04:00Z' },
    ];
  };

  it('email with JOB_SCOPE and only question-list notices keeps warnings, sets needs_review=false and lets canSendDraft send without editing', async () => {
    noticeHistory();
    state.env = { JOB_SCOPE: 'email', QUESTION_LIST: 'email' };
    state.extra = { question_list: questionListWithNotices() };
    state.replies = [response('Ja, vi har ansvarsförsäkring.')];
    const result = await (await post('email')).json();
    expect(result.warnings).toEqual([
      'Kunden har inte svarat på: Hur många uttag gäller det? (frågat 2 gånger)',
      'Kunden vet inte: Vilken årsmodell har elcentralen?',
    ]);
    expect(state.saved?.['warnings']).toEqual(result.warnings);
    expect(result.needs_review).toBe(false);
    expect(state.saved?.['needs_review']).toBe(false);
    expect(gateFor('email', result)).toMatchObject({ ok: true, reason: undefined });
  });

  it('an estimate is told to the craftsman as its own notice, shown but not needing review', async () => {
    noticeHistory();
    state.env = { JOB_SCOPE: 'email', QUESTION_LIST: 'email' };
    state.extra = { question_list: { items: [
      { id: 'q1', text: 'Hur många uttag gäller det?', status: 'uppskattat', asked: 2, asked_at: '2026-11-20T10:03:00Z', evidence: 'kanske 5 eller 6', likely: false },
      questionListWithNotices().items[1],
    ] } };
    state.replies = [response('Ja, vi har ansvarsförsäkring.')];
    const result = await (await post('email')).json();
    expect(result.warnings).toEqual([
      'Kunden har angett en uppskattning: Hur många uttag gäller det? ("kanske 5 eller 6")',
      'Kunden vet inte: Vilken årsmodell har elcentralen?',
    ]);
    expect(state.saved?.['warnings']).toEqual(result.warnings);
    expect(result.needs_review).toBe(false);
    expect(gateFor('email', result)).toMatchObject({ ok: true, reason: undefined });
  });

  it('WhatsApp with only question-list notices keeps warnings, sets needs_review=false and lets canSendDraft send without editing', async () => {
    noticeHistory();
    state.env = { QUESTION_LIST: 'whatsapp' };
    state.extra = { question_list: questionListWithNotices() };
    state.replies = [response('Ja, vi har försäkring.')];
    const result = await (await post('wa')).json();
    expect(result.warnings).toEqual([
      'Kunden har inte svarat på: Hur många uttag gäller det? (frågat 2 gånger)',
      'Kunden vet inte: Vilken årsmodell har elcentralen?',
    ]);
    expect(state.saved?.['warnings']).toEqual(result.warnings);
    expect(result.needs_review).toBe(false);
    expect(state.saved?.['needs_review']).toBe(false);
    expect(gateFor('wa', result)).toMatchObject({ ok: true, reason: undefined });
  });

  it('email without JOB_SCOPE ignores a question-list notice even when the question mentions "dokument"', async () => {
    const docQuestion = 'Har du något dokument eller ritning?';
    noticeHistory(docQuestion);
    state.env = { QUESTION_LIST: 'email' };
    state.extra = { question_list: questionListWithNotices(docQuestion) };
    state.replies = [response('Ja, vi har ansvarsförsäkring.')];
    const result = await (await post('email')).json();
    expect(result.warnings).toContain(`Kunden har inte svarat på: ${docQuestion} (frågat 2 gånger)`);
    expect(result.needs_review).toBe(false);
    expect(state.saved?.['needs_review']).toBe(false);
    expect(gateFor('email', result)).toMatchObject({ ok: true, reason: undefined });
  });

  it('email with JOB_SCOPE still sets needs_review=true and blocks canSendDraft when a real review warning remains alongside notices', async () => {
    noticeHistory();
    state.env = { JOB_SCOPE: 'email', QUESTION_LIST: 'email' };
    state.extra = { question_list: questionListWithNotices() };
    state.replies = [
      { ...response('Vi kan komma på fredag kl 9.'), commitments: [] },
      { ...response('Vi kan komma på fredag kl 9.'), commitments: [{ quote: 'fredag kl 9', kind: 'forslag', evidence: 'fredag kl 9' }] },
    ];
    const result = await (await post('email')).json();
    expect(result.warnings).toContain('Kunden vet inte: Vilken årsmodell har elcentralen?');
    expect(result.warnings.some((w: string) => w.startsWith('Åtagenderegel:'))).toBe(true);
    expect(result.needs_review).toBe(true);
    expect(state.saved?.['needs_review']).toBe(true);
    expect(gateFor('email', result, false).ok).toBe(false);
    expect(gateFor('email', result, true).ok).toBe(true);
  });

  it('WhatsApp still sets needs_review=true and blocks canSendDraft when a real rule violation remains alongside notices', async () => {
    noticeHistory();
    state.env = { QUESTION_LIST: 'whatsapp' };
    state.extra = { question_list: questionListWithNotices() };
    state.replies = [
      response('I priset ingår arbete, material och framkörning.'),
      response('Materialet ingår i priset.'),
    ];
    const result = await (await post('wa')).json();
    expect(result.warnings).toContain('Kunden vet inte: Vilken årsmodell har elcentralen?');
    expect(result.warnings.some((w: string) => w.startsWith('Materialregel:'))).toBe(true);
    expect(result.needs_review).toBe(true);
    expect(state.saved?.['needs_review']).toBe(true);
    expect(gateFor('wa', result, false).ok).toBe(false);
    expect(gateFor('wa', result, true).ok).toBe(true);
  });

  it('email without JOB_SCOPE still sets needs_review=true when a real email warning remains alongside notices', async () => {
    noticeHistory();
    state.env = { QUESTION_LIST: 'email' };
    state.extra = { question_list: questionListWithNotices() };
    state.replies = [
      response('Det kostar 9 999 kr.'),
      response('Det kostar 9 999 kr.'),
    ];
    const result = await (await post('email')).json();
    expect(result.warnings).toContain('Kunden vet inte: Vilken årsmodell har elcentralen?');
    expect(result.warnings).toContain('Belopp som inte finns i kalkylen: 9999 kr');
    expect(result.needs_review).toBe(true);
    expect(state.saved?.['needs_review']).toBe(true);
    expect(gateFor('email', result, false).ok).toBe(false);
    expect(gateFor('email', result, true).ok).toBe(true);
  });
});

describe('customer timing, person visits and natural quote basis flags', () => {
  it('keeps the old material prompt off and replaces it on only for the selected channel', async () => {
    state.env = { QUOTE_BASIS_TEXT: 'email' };
    state.replies = [response('Jag kontrollerar försäkringsuppgifterna och återkommer.')];
    await draft();
    expect(state.calls[0]?.system).toContain('Priset bygger på standardmaterial från vår prislista.');
    state.calls = []; state.replies = [response('Jag kontrollerar försäkringsuppgifterna och återkommer.')];
    state.env = { QUOTE_BASIS_TEXT: 'whatsapp' };
    await draft();
    expect(state.calls[0]?.system).toContain('Förklara prisunderlaget naturligt');
    expect(state.calls[0]?.system).not.toContain('Priset bygger på standardmaterial från vår prislista.');
  });
  it('keeps the old new-request rule off and rewrites a turned-away question only on the selected channel', async () => {
    state.env = { OTHER_JOB_QUESTION: 'email' };
    state.replies = [response('Hör du av dig separat om laddboxen så tittar vi på det.')];
    await draft();
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]?.system).toContain('svara bara om det nya jobbet');
    state.calls = []; state.env = { OTHER_JOB_QUESTION: 'whatsapp' };
    state.replies = [response('Hör du av dig separat om laddboxen så tittar vi på det.'), response('Jag kontrollerar försäkringsuppgifterna och återkommer.')];
    await draft();
    expect(state.calls).toHaveLength(2);
    expect(state.calls[0]?.system).toContain('Det är aldrig ett skäl att avvisa kunden');
    expect(state.calls[0]?.system).not.toContain('svara bara om det nya jobbet');
    expect(state.saved?.['text']).toBe('Jag kontrollerar försäkringsuppgifterna och återkommer.');
  });
  it('rewrites autonomous visit proposals without any send', async () => {
    state.env = { VISIT_PERSON_CHOICE: 'whatsapp' };
    state.extra = { recommended_action: 'platsbesok' };
    state.replies = [response('Vi vill gärna göra ett platsbesök. Föreslå en tid.'), response('Jag kontrollerar försäkringsuppgifterna och återkommer.')];
    await draft();
    expect(state.calls).toHaveLength(2);
    expect(state.calls[0]?.messages.some(m => m.content.includes('rekommendationen är endast till hantverkaren'))).toBe(true);
    expect(state.saved?.['text']).toBe('Jag kontrollerar försäkringsuppgifterna och återkommer.');
    expect(state.writes.every(t => ['drafts', 'threads'].includes(t))).toBe(true);
  });
  it('removes only the evidence-declaration warning for the reported grounded acknowledgement', async () => {
    state.env = { JOB_SCOPE: 'email', CUSTOMER_TIME_ACK: 'email' };
    state.latest = 'Skulle nästa vecka på förmiddagar passa?';
    // The fixture's customer also asks for a price, so the reply is asked for once more; the same text comes back.
    const ack = 'Vad gäller nästa vecka på förmiddagar stämmer jag av det internt och återkommer med besked om det passar.';
    state.replies = [response(ack), response(ack)];
    if (!state.handler) throw new Error('handler');
    const res = await state.handler(new Request('https://test.example/write-reply', { method: 'POST', body: JSON.stringify({ thread_id: 'test-thread', channel: 'email' }) }));
    expect(res.status).toBe(200);
    expect(state.saved?.['text']).toBe('Vad gäller nästa vecka på förmiddagar stämmer jag av det internt och återkommer med besked om det passar.');
    expect(state.saved?.['warnings']).not.toContain('Åtagenderegel: ange underlaget för varje tid, datum eller åtagande i commitments');
  });
  it('keeps an autonomous email visit blocked when retries do not remove it, even without JOB_SCOPE', async () => {
    state.env = { VISIT_PERSON_CHOICE: 'email' };
    state.extra = { recommended_action: 'platsbesok' };
    state.replies = [response('Vi vill göra ett platsbesök.'), response('Vi vill göra ett platsbesök.')];
    if (!state.handler) throw new Error('handler');
    await state.handler(new Request('https://test.example/write-reply', { method: 'POST', body: JSON.stringify({ thread_id: 'test-thread', channel: 'email' }) }));
    expect(state.saved?.['needs_review']).toBe(true);
    expect(state.saved?.['warnings']).toContain('Platsbesöksregel: hantverkaren måste välja datum och tid innan ett nytt besök föreslås; be inte kunden föreslå tider');
  });
});
