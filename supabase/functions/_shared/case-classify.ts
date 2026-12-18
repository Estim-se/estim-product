// Cases: one small model call that says which cases a customer message is about (flag CASES; rules in
// case-routing.ts). The model sees only the new message and one line per case of the conversation, and answers through
// a forced tool with a list: one entry per case the message concerns (a key from the list, or "new" for a new job),
// the relation, whether the customer says a new job is separate, and the customer's own words for it. Code never
// trusts the answer: an entry whose key is not in the list, whose relation contradicts it, or whose words are not a
// verbatim part of the message is rejected (and counted, so a person is told), and `separate` counts only when the
// customer's words say so. No Deno or provider import: the caller passes a Claude tool helper (callClaudeTool in
// anthropic.ts on the Edge, the gateway call in the app), so the app's tests run this module with a fake.

import {
  activeCompanyMessage,
  CASE_RELATIONS,
  type CaseAnswer,
  type CaseRelation,
  type CustomerCase,
  type LatestCompanyMessage,
} from './case-routing.ts';

export const CASE_CLASSIFY_VERSION = 'case-classify-3';
/** Only the start of the message is shown to the model. */
export const CASE_MESSAGE_CHARS = 4000;
/** Only the start of the company's latest message is shown to the model. */
export const CASE_COMPANY_MESSAGE_CHARS = 1500;
/** At most this many entries and words per entry are read; each word is 3 to 500 characters (as the SQL checks). */
export const MAX_CASE_ENTRIES = 10;
export const MAX_EVIDENCE = 10;

export const CASE_CLASSIFY_SYSTEM = `Du sorterar ett inkommande kundmeddelande hos en hantverksfirma.
Du får meddelandet och en lista med kundens ärenden i samma konversation, ett per rad med en nyckel.
Ett meddelande kan gälla flera ärenden. Svara med verktyget, en post per ärende som meddelandet gäller:
- case: nyckeln till ärendet, eller "new" för ett nytt jobb som inget av ärendena gäller.
- relation: "foljdfraga" (en fråga eller ett besked om ärendet, utan ändrat arbete), "andring" (ändrat eller tillagt
  arbete i ärendet) eller "ny_forfragan" (ett nytt jobb; då är case alltid "new").
- separate: true bara om kunden själv säger att det nya jobbet är separat eller gäller en annan adress; annars false.
- evidence: kundens egna ord för just den posten, ordagrant kopierade ur meddelandets text (inte ämnesraden), högst
  200 tecken per citat. Med separate true ska citaten innehålla orden där kunden säger det.
Om firmans senaste meddelande visas (med vilka ärenden det gällde):
- Ett kort svar utan egna jobbord (t.ex. "Ja, kör", "Okej", "Tack, det låter bra") gäller det eller de ärenden som firmans senaste meddelande handlade om.
- Gällde firmans senaste meddelande flera ärenden men ställde en fråga som bara gäller ett av dem, gäller kundens korta svar det ärendet; annars gäller svaret alla ärendena som firmans senaste meddelande handlade om.
- Välj aldrig ett äldre ärende utanför firmans senaste meddelande för ett kort svar utan egna jobbord.
- När ett ärende väntar på kundens val av samma eller egen offert gäller kundens svar det befintliga ärendet.
  "Egen offert" är då ett besked om offertens uppdelning, inte ett nytt jobb. Även mått och andra svar på firmans
  frågor hör till det ärendet. Använd dess nyckel med foljdfraga, aldrig new enbart för att kunden väljer egen offert.
Gissa inte. Är du osäker på vilket ärende något gäller, lämna det utanför listan.`;

export const CASE_CLASSIFY_TOOL = {
  name: 'sortera_arende',
  description: 'Vilka ärenden meddelandet gäller och hur, med kundens ord per ärende.',
  input_schema: {
    type: 'object',
    properties: {
      cases: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            case: { type: 'string', description: 'Nyckeln från listan, eller "new".' },
            relation: { type: 'string', enum: [...CASE_RELATIONS] },
            separate: { type: 'boolean', description: 'Kunden säger att det nya jobbet är separat eller gäller en annan adress.' },
            evidence: { type: 'array', items: { type: 'string' }, description: 'Ordagranna citat ur kundens meddelande.' },
          },
          required: ['case', 'relation', 'separate', 'evidence'],
        },
      },
    },
    required: ['cases'],
  },
};

/** The part of a Claude tool helper this module uses. */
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

/** The text the model sees. */
export function classifierMessageText(message: CaseMessage): string {
  return `${message.subject ? `Ämne: ${oneLine(message.subject, 200)}\n\n` : ''}${message.text.slice(0, CASE_MESSAGE_CHARS)}`;
}

/** The prompt: one line per case under a short key (never a database id), optional latest company message, then the message. */
export function caseClassifyPrompt(
  message: CaseMessage,
  cases: readonly CustomerCase[],
  latestCompany?: LatestCompanyMessage | null,
): { content: string; keys: Map<string, string> } {
  const keys = new Map<string, string>();
  const shown = cases.slice(0, KEYS.length);
  const lines = shown.map((c, i) => {
    const key = KEYS[i]!;
    keys.set(key, c.id);
    const nr = c.quoteNrs.at(-1);
    const parts = [
      key,
      nr ? `Offert #${nr}` : 'ingen offert',
      c.status === 'vunnen' ? 'vunnen (kunden har godkänt offerten)' : c.quoteOpen ? 'offerten skickad, kunden har inte svarat' : 'pågående',
      c.kind === 'tillagg' ? 'tillägg' : null,
      c.choiceState === 'fraga' ? 'väntar på kundens val: samma eller egen offert för detta jobb' : null,
      c.job ? oneLine(c.job, 80) : null,
      c.lastActivity ? `senast ${c.lastActivity.slice(0, 10)}` : null,
    ].filter(Boolean);
    return parts.join(' | ');
  });
  const active = activeCompanyMessage(latestCompany, shown);
  let companyBlock = '';
  if (active) {
    const idToKey = new Map([...keys].map(([k, id]) => [id, k]));
    const coveredLabels = active.caseIds
      .map(id => {
        const k = idToKey.get(id);
        if (!k) return null;
        const c = shown.find(x => x.id === id);
        const nr = c?.quoteNrs.at(-1);
        const label = [nr ? `Offert #${nr}` : null, c?.job ? oneLine(c.job, 60) : null].filter(Boolean).join(' – ');
        return label ? `${k} (${label})` : k;
      })
      .filter((v): v is string => v !== null);
    if (coveredLabels.length) {
      companyBlock = `\n\nFIRMANS SENASTE MEDDELANDE (gällde: ${coveredLabels.join(', ')}):\n${active.text.trim().slice(0, CASE_COMPANY_MESSAGE_CHARS)}`;
    }
  }
  return { content: `KUNDENS ÄRENDEN:\n${lines.join('\n')}${companyBlock}\n\nNYTT MEDDELANDE:\n${classifierMessageText(message)}`, keys };
}

const QUOTES = /^[\s"'“”„«»]+|[\s"'“”„«»]+$/g;
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The verbatim part of `text` a quoted excerpt stands for, or null. Surrounding quote marks are dropped; spacing and
 * letter case may differ, but what is returned is always the message's own text (the SQL checks it with strpos).
 * A 2-character quote is accepted only when it is the entire trimmed message (e.g. "Ja", "Ok").
 */
export function verbatimSpan(text: string, quote: string): string | null {
  const q = quote.replace(QUOTES, '');
  const fullShort = q.length >= 2 && text.trim().length === q.length;
  if ((!fullShort && q.length < 3) || q.length > 500) return null;
  if (text.includes(q)) return q;
  const words = q.split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const match = new RegExp(words.map(escape).join('\\s+'), 'iu').exec(text);
  return match && match[0].length <= 500 ? match[0] : null;
}

// The customer says a new job is separate or at another place (Swedish). `separate` without such words is refused.
const SEPARATE_WORDS = /separat|eget jobb|egen offert|eget ärende|egna offert|för sig|fristående|skilt från|inte samma|annan adress|annat hus|annan fastighet|annan lägenhet|annan plats|annat ställe|sommarstuga|fritidshus|stugan|en annan gång/i;

/** The accepted entries and how many were refused. `text` is the stored message text (evidence must be part of it). */
export function acceptCaseAnswers(raw: unknown, text: string, keys: ReadonlyMap<string, string>): { answers: CaseAnswer[]; rejected: number } {
  const list = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)['cases'] : null;
  if (!Array.isArray(list)) return { answers: [], rejected: 1 };
  const answers: CaseAnswer[] = [];
  let rejected = 0;
  for (const item of list.slice(0, MAX_CASE_ENTRIES)) {
    const entry: Record<string, unknown> = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const relation = entry['relation'];
    const rawCase = entry['case'];
    const rawEvidence = entry['evidence'];
    const key = typeof rawCase === 'string' ? rawCase.trim() : '';
    const quotes: unknown[] = Array.isArray(rawEvidence) ? rawEvidence : [];
    const found = quotes.slice(0, MAX_EVIDENCE).map(q => (typeof q === 'string' ? verbatimSpan(text, q) : null));
    const evidence = found.filter((e): e is string => e !== null);
    const separate = entry['separate'] === true;
    const id = key === 'new' ? 'new' : keys.get(key);
    if (
      !id || !CASE_RELATIONS.includes(relation as CaseRelation)
      || (id === 'new') !== (relation === 'ny_forfragan')
      || !found.length || evidence.length !== found.length
      || (separate && (id !== 'new' || !evidence.some(e => SEPARATE_WORDS.test(e))))
    ) { rejected++; continue; }
    answers.push({ caseId: id, relation: relation as CaseRelation, separate, evidence: [...new Set(evidence)] });
  }
  rejected += Math.max(0, list.length - MAX_CASE_ENTRIES);
  return { answers, rejected };
}

export interface CaseClassifyResult {
  /** null when the call failed (no answer at all); otherwise the accepted entries (possibly none). */
  answers: CaseAnswer[] | null;
  rejected: number;
  /** For the ai_calls log (no message content). */
  log: { model?: string; inputTokens?: number; outputTokens?: number; durationMs?: number; accepted: boolean; entries?: number; rejected?: number; error?: string };
}

/** Asks the model about `cases` (none: no call). A failed call gives answers null; refused entries are counted. */
export async function classifyCase(
  call: ToolCall,
  message: CaseMessage,
  cases: readonly CustomerCase[],
  model?: string,
  latestCompany?: LatestCompanyMessage | null,
): Promise<CaseClassifyResult> {
  if (!cases.length) return { answers: null, rejected: 0, log: { accepted: false } };
  const { content, keys } = caseClassifyPrompt(message, cases, latestCompany);
  try {
    const r = await call({ system: CASE_CLASSIFY_SYSTEM, messages: [{ role: 'user', content }], tool: CASE_CLASSIFY_TOOL, maxTokens: 600, ...(model ? { model } : {}) });
    const { answers, rejected } = acceptCaseAnswers(r.data, message.text, keys);
    return {
      answers, rejected,
      log: { model: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens, durationMs: r.durationMs, accepted: answers.length > 0, entries: answers.length, rejected },
    };
  } catch (e) {
    return { answers: null, rejected: 0, log: { accepted: false, error: e instanceof Error ? e.name : 'error' } };
  }
}
