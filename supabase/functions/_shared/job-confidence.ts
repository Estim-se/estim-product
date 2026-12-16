// The job's confidence set in code (interpret-request, every channel): it describes the job and its price, never
// whether the customer's message is relevant or a reply is safe (that is reply-safety.ts). The fixed table:
// hög when every item is in the price list and nothing is assumed, medel when a quantity is assumed, låg when an item
// is missing from the price list or a high risk is flagged.
//
// Zero job items is not evidence of a good price: nothing was checked. Then the code never raises the model's own
// confidence (a sales mail the model called "låg, not a job request" stays låg); it can only lower it. A greeting,
// an appointment confirmation or a question may still be sent automatically when reply-safety.ts verifies the reply.

export type JobConfidence = 'hög' | 'medel' | 'låg';

export const HIGH_RISK = ['barande', 'fukt_vatrum', 'asbest', 'el_behorighet', 'bygglov'];
const RANK: Record<JobConfidence, number> = { låg: 0, medel: 1, hög: 2 };

export function jobConfidence(input: {
  items: readonly { not_in_price_list?: boolean }[];
  assumptions: readonly unknown[];
  risks: readonly { type: string }[];
  /** The model's own confidence; anything else counts as "låg". */
  modelConfidence: unknown;
}): JobConfidence {
  let confidence: JobConfidence = 'hög';
  if (input.assumptions.length) confidence = 'medel';
  if (input.items.some(i => i.not_in_price_list) || input.risks.some(r => HIGH_RISK.includes(r.type))) confidence = 'låg';
  if (!input.items.length) {
    const model: JobConfidence = input.modelConfidence === 'hög' || input.modelConfidence === 'medel' ? input.modelConfidence : 'låg';
    if (RANK[model] < RANK[confidence]) confidence = model;
  }
  return confidence;
}
