// Admin onboarding wizard (ONBOARDING_V2 + VITE_NEW_UI): browser-safe step list and status texts.
import type { StepKey } from './onboarding';

export type WizardStepId = 'people' | 'company' | 'prices' | 'documents' | 'channels' | 'ai' | 'tender' | 'internal' | 'done';
export interface WizardStep { id: WizardStepId; title: string; lead: string; key?: StepKey; adminOnly?: boolean; optional?: boolean }

export const WIZARD_STEPS: WizardStep[] = [
  { id: 'people', title: 'Företag och personer', lead: 'Namn, ägare och fler i företaget med roll.', key: 'team' },
  { id: 'company', title: 'Företagsuppgifter', lead: 'Signatur, e-post på offerter och logga.', key: 'company' },
  { id: 'prices', title: 'Priser', lead: 'Timpris, framkörning och arbetsmoment. Gamla fakturor och offerter kan laddas upp.', key: 'prices' },
  { id: 'documents', title: 'Dokument', lead: 'F-skatt, försäkring och certifikat som estim kan skicka till kunder.' },
  { id: 'channels', title: 'Kanaler', lead: 'E-post och WhatsApp.' },
  { id: 'ai', title: 'Vad estim får göra', lead: 'Regler som fungerar i dag.', key: 'ai' },
  { id: 'tender', title: 'Anbud', lead: 'Kalkylinställningar för anbud. Valfritt.', key: 'tender', optional: true },
  { id: 'internal', title: 'Endast för estim', lead: 'Visas aldrig för kunden.', adminOnly: true },
  { id: 'done', title: 'Klart', lead: 'Välj hur uppsättningen ska bli aktiv.' },
];

/** The steps shown; the optional Anbud step only when the server flag ANBUD_ENABLED is on. */
export function wizardSteps(anbud: boolean): WizardStep[] {
  return anbud ? WIZARD_STEPS : WIZARD_STEPS.filter(step => step.id !== 'tender');
}

export type StepState = 'Inte påbörjat' | 'Förberett' | 'Bekräftat av kunden' | 'Endast estim';

/** Status from the saved step record; documents and channels count as prepared once something exists. */
export function stepState(step: WizardStep, steps: Record<string, unknown>, extra: { files: { kind: string }[]; whatsapp: unknown }): StepState {
  if (step.adminOnly) return 'Endast estim';
  if (step.key) {
    const record = steps[step.key] as { status?: string } | undefined;
    if (record?.status === 'confirmed') return 'Bekräftat av kunden';
    if (record?.status === 'prepared') return 'Förberett';
    return 'Inte påbörjat';
  }
  if (step.id === 'documents') return extra.files.some(f => f.kind === 'document') ? 'Förberett' : 'Inte påbörjat';
  if (step.id === 'channels') return extra.whatsapp ? 'Förberett' : 'Inte påbörjat';
  return 'Inte påbörjat';
}
