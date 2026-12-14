// Cases, step 9: one small model call that says which case a customer message is about (flag CASES; rules in
// case-routing.ts). The model sees only the new message and one line per case, and answers through a forced tool:
// case_id (a key from the list) or "new", the relation, and evidence quoted from the message. Code never trusts the
// answer: a case_id not in the list, a relation that contradicts it, or evidence not found in the message is rejected
// (the route then falls back to its rule). No Deno or provider import: the caller passes the existing Claude helper
// (callClaudeTool in anthropic.ts), so the app's tests run this module with a fake.

import { CASE_RELATIONS, type CaseRelation, type ClassifierAnswer, type CustomerCase } from './case-routing.ts';

export const CASE_CLASSIFY_VERSION = 'case-classify-1';
/** Only the start of the message is shown to the model; evidence is checked against the same text. */
export const CASE_MESSAGE_CHARS = 4000;

export const CASE_CLASSIFY_SYSTEM = `Du sorterar ett inkommande kundmeddelande hos en hantverksfirma.
Du får meddelandet och en lista med kundens ärenden, ett per rad med en nyckel.
Svara med verktyget:
- case_id: nyckeln till det ärende meddelandet gäller, eller "new" om det gäller ett nytt jobb eller inget av ärendena.
- relation: "foljdfraga" (en fråga eller ett besked om ärendet, utan ändrat arbete), "andring" (ändrat eller tillagt
  arbete i ärendet) eller "ny_forfragan" (ett nytt jobb; då är case_id alltid "new").
- evidence: en ordagrann bit av kundens meddelande som visar det, högst 200 tecken.
Gissa inte. Är du osäker, svara "new" och "ny_forfragan".`;

export const CASE_CLASSIFY_TOOL = {
  name: 'sortera_arende',
  description: 'Vilket ärende meddelandet gäller och hur.',
  input_schema: {
    type: 'object',
    properties: {
      case_id: { type: 'string', description: 'Nyckeln från listan, eller "new".' },
      relation: { type: 'string', enum: [...CASE_RELATIONS] },
      evidence: { type: 'string', description: 'Ordagrant citat ur kundens meddelande.' },
    },
    required: ['case_id', 'relation', 'evidence'],
  },
};

/** The part of callClaudeTool this module uses. */
export type ToolCall = (opts: {
  model?: string;
  system: string;
  messages: { role: 'user'; content: string }[];
  tool: typeof CASE_CLASSIFY_TOOL;
  maxTokens: number;
}) => Promise<{ data: unknown; model: string; inputTokens: number; outputTokens: number; durationMs: number }>;

export interface CaseMessage {
  subject: string;
  text: string;
}

const KEYS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const oneLine = (s: string, max: number): string => s.replace(/\s+/g, ' ').trim().slice(0, max);

/** The text the model sees (and the evidence must come from). */
export function caseMessageText(message: CaseMessage): string {
  return `${message.subject ? `Ämne: ${oneLine(message.subject, 200)}\n\n` : ''}${message.text.slice(0, CASE_MESSAGE_CHARS)}`;
}

/** The prompt: one line per case under a short key (never a database id), then the message. */
export function caseClassifyPrompt(message: CaseMessage, cases: readonly CustomerCase[]): { content: string; keys: Map<string, string> } {
  const keys = new Map<string, string>();
  const lines = cases.slice(0, KEYS.length).map((c, i) => {
    const key = KEYS[i]!;
    keys.set(key, c.id);
    const nr = c.quoteNrs.at(-1);
    const parts = [
      key,
      nr ? `Offert #${nr}` : 'ingen offert',
      c.status === 'vunnen' ? 'vunnen (kunden har godkänt offerten)' : 'pågående',
      c.kind === 'tillagg' ? 'tillägg' : null,
      c.job ? oneLine(c.job, 80) : null,
      c.lastActivity ? `senast ${c.lastActivity.slice(0, 10)}` : null,
    ].filter(Boolean);
    return parts.join(' | ');
  });
  return { content: `KUNDENS ÄRENDEN:\n${lines.join('\n')}\n\nNYTT MEDDELANDE:\n${caseMessageText(message)}`, keys };
}

const normalise = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').replace(/^[\s"'“”„«»]+|[\s"'“”„«».,!?]+$/g, '').trim();

/** The answer, or null when code rejects it. */
export function acceptCaseAnswer(raw: unknown, shownText: string, keys: ReadonlyMap<string, string>): ClassifierAnswer | null {
  if (!raw || typeof raw !== 'object') return null;
  const answer = raw as Record<string, unknown>;
  const relation = answer['relation'];
  const key = typeof answer['case_id'] === 'string' ? answer['case_id'].trim() : '';
  const evidence = typeof answer['evidence'] === 'string' ? normalise(answer['evidence']) : '';
  if (!CASE_RELATIONS.includes(relation as CaseRelation)) return null;
  if (evidence.length < 3 || evidence.length > 300 || !normalise(shownText).includes(evidence)) return null;
  if (key === 'new') return relation === 'ny_forfragan' ? { caseId: 'new', relation } : null;
  const id = keys.get(key);
  if (!id || relation === 'ny_forfragan') return null;
  return { caseId: id, relation: relation as CaseRelation };
}

export interface CaseClassifyResult {
  answer: ClassifierAnswer | null;
  /** For the ai_calls log (no message content). */
  log: { model?: string; inputTokens?: number; outputTokens?: number; durationMs?: number; accepted: boolean; error?: string };
}

/** Asks the model about `cases` (none: no call). A failed call or a rejected answer gives answer null. */
export async function classifyCase(call: ToolCall, message: CaseMessage, cases: readonly CustomerCase[], model?: string): Promise<CaseClassifyResult> {
  if (!cases.length) return { answer: null, log: { accepted: false } };
  const { content, keys } = caseClassifyPrompt(message, cases);
  try {
    const r = await call({ system: CASE_CLASSIFY_SYSTEM, messages: [{ role: 'user', content }], tool: CASE_CLASSIFY_TOOL, maxTokens: 300, ...(model ? { model } : {}) });
    const answer = acceptCaseAnswer(r.data, caseMessageText(message), keys);
    return { answer, log: { model: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens, durationMs: r.durationMs, accepted: Boolean(answer) } };
  } catch (e) {
    return { answer: null, log: { accepted: false, error: e instanceof Error ? e.name : 'error' } };
  }
}
