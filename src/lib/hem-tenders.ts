import type { Tender } from './tenders';

/** Hem's tender list (ANBUD_ENABLED on only): the server function is imported on first use, so Hem without Anbud
 * downloads none of the tender code. Same server function and query key as the Anbud page. */
export async function fetchHemTenders(): Promise<Tender[]> {
  const { listTenders } = await import('./tenders.functions');
  return listTenders();
}
