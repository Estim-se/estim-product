import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { useServerFn } from '@tanstack/react-start';
import { channels } from '@/data/prototype-pages';
import { getWhatsAppStatus } from '@/lib/whatsapp-onboarding.functions';
import type { WhatsAppStatus } from '@/lib/whatsapp-onboarding';
import { ChannelCard } from './channel-card';
import { TopHeader } from './top-header';
import { useWorkspace } from './workspace-provider';
import { RealChannels } from './real-channels';
import { WhatsAppOnboardingCard } from './whatsapp-onboarding-card';

// Admin Support Mode: the channel cards connect and read the signed-in person's own company, so a support visit shows
// the customer's channels through the support gateway instead. Loaded only then.
const SupportChannels = lazy(() => import('./support/support-pages').then(m => ({ default: m.SupportChannels })));

/** Real Kanaler: the old WhatsApp card stays unless the server reports WHATSAPP_ONBOARDING on. */
function RealKanaler() {
  const workspace = useWorkspace();
  const read = useServerFn(getWhatsAppStatus);
  const [status, setStatus] = useState<WhatsAppStatus | null>(null);
  const load = useCallback(async () => { try { setStatus(await read()); } catch { setStatus(null); } }, [read]);
  useEffect(() => { void load(); }, [load]);
  const card = status?.enabled ? <WhatsAppOnboardingCard status={status} isOwner={workspace.data?.role === 'ägare'} onChanged={async () => { await load(); await workspace.refresh(); }} /> : undefined;
  return <RealChannels whatsAppCard={card} />;
}

export function KanalerPage() {
  const workspace=useWorkspace();
  if(workspace.support)return <Suspense fallback={null}><SupportChannels /></Suspense>;
  if(workspace.mode==='real')return <RealKanaler />;
  return <><TopHeader title="Kanaler" subtitle="Kunden skriver där den vill. Allt hamnar i samma inkorg och svaret går ut i samma kanal." /><div className="grid2 fadein channels-grid">{channels.map(c => <ChannelCard key={c.name} channel={c} />)}</div></>;
}
