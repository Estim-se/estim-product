// Admin onboarding wizard (ONBOARDING_V2 + VITE_NEW_UI): browser-safe step list and status texts.
import type { MarkableStepKey } from './onboarding';

export type WizardStepId = 'people' | 'company' | 'prices' | 'documents' | 'channels' | 'ai' | 'tender' | 'internal' | 'done';
export interface WizardStep { id: WizardStepId; title: string; lead: string; key?: MarkableStepKey; adminOnly?: boolean; optional?: boolean }

export const WIZARD_STEPS: WizardStep[] = [
  { id: 'people', title: 'Företag och personer', lead: 'Namn, ägare och fler i företaget med roll.', key: 'team' },
  { id: 'company', title: 'Företagsuppgifter', lead: 'Signatur, e-post på offerter och logga.', key: 'company' },
  { id: 'prices', title: 'Priser', lead: 'Timpris, framkörning och arbetsmoment. Gamla fakturor och offerter kan laddas upp.', key: 'prices' },
  { id: 'documents', title: 'Dokument', lead: 'F-skatt, försäkring och certifikat som estim kan skicka till kunder.', key: 'documents' },
  { id: 'channels', title: 'Kanaler', lead: 'E-post och WhatsApp.', key: 'channels' },
  { id: 'ai', title: 'Vad estim får göra', lead: 'Dokument och automatiska svar per kanal.', key: 'ai' },
  { id: 'tender', title: 'Anbud', lead: 'Kalkylinställningar för anbud. Valfritt.', key: 'tender', optional: true },
  { id: 'internal', title: 'Endast för estim', lead: 'Visas aldrig för kunden.', adminOnly: true },
  { id: 'done', title: 'Klart', lead: 'Välj hur uppsättningen ska bli aktiv.' },
];

/** The steps shown; the optional Anbud step only when the server flag ANBUD_ENABLED is on. */
export function wizardSteps(anbud: boolean): WizardStep[] {
  return anbud ? WIZARD_STEPS : WIZARD_STEPS.filter(step => step.id !== 'tender');
}

export type StepState = 'Inte påbörjat' | 'Förberett' | 'Hoppat över' | 'Bekräftat av kunden' | 'Endast estim';

/** Status from the saved step record; documents and channels also count as prepared once an upload or WhatsApp request exists. */
export function stepState(step: WizardStep, steps: Record<string, unknown>, extra: { files: { kind: string }[]; whatsapp: unknown }): StepState {
  if (step.adminOnly) return 'Endast estim';
  const record = step.key ? steps[step.key] as { status?: string } | undefined : undefined;
  if (record?.status === 'confirmed') return 'Bekräftat av kunden';
  if (record?.status === 'prepared') return 'Förberett';
  if (step.id === 'documents' && extra.files.some(f => f.kind === 'document')) return 'Förberett';
  if (step.id === 'channels' && extra.whatsapp) return 'Förberett';
  if (record?.status === 'skipped') return 'Hoppat över';
  return 'Inte påbörjat';
}
