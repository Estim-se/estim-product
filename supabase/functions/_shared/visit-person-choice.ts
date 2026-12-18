// Only a person creates a new proposal, through an edited draft. AI recommendations remain internal.
export const VISIT_PERSON_RULE = `PLATSBESÖK: rekommendationen är endast till hantverkaren. Föreslå inte ett nytt platsbesök i kundsvaret och be aldrig kunden föreslå tider. Skriv inte att vi vill göra eller boka ett platsbesök. Hantverkaren väljer datum och tid själv innan ett förslag läggs i utkastet. Ett tidigare faktiskt skickat förslag får diskuteras utan att hitta på nya tider.`;

export function visitProposalProblems(text: string, messages: readonly { from: string; text: string }[] = []): string[] {
  // References to an actually sent proposal are context, never authorisation to propose a new time.
  const previous = messages.some(m => m.from === 'vv' && /platsbesök|titta på plats/iu.test(m.text) && !/\b(?:inte|inget|aldrig)\b/iu.test(m.text));
  const body = text.split(/(?<=[.!?])\s+|\n+/).filter(s => !(previous && /(?:det|vårt) tidigare (?:föreslagna|avtalade) platsbesök(?:et)?/iu.test(s) && !/\d|(?:ny|annan) tid|föreslå|boka|kan komma/iu.test(s))).join('\n');
  return /platsbesök|titta på plats|(?:föreslå|föreslår|föreslår du|skicka)[^.!?\n]{0,50}(?:tid|datum)|(?:vill|ska|kan)[^.!?\n]{0,40}(?:komma förbi|besöka)/iu.test(body)
    ? ['Platsbesöksregel: hantverkaren måste välja datum och tid innan ett nytt besök föreslås; be inte kunden föreslå tider'] : [];
}

export function visitScope(job: string, place: string, items: unknown): string {
  const work = Array.isArray(items) ? items.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object' && !Array.isArray(x)) : [];
  return JSON.stringify({ job, place, work: [...new Set(work.map(x => JSON.stringify([x['moment_id'] ?? x['moment_name'] ?? '', x['quantity'] ?? null, x['unit'] ?? ''])))].sort() });
}