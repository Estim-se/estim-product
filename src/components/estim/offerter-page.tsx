import { QuoteTable } from './quote-table';
import { TopHeader } from './top-header';
import { Icon } from './icon';
import { useWorkspace } from './workspace-provider';
import { useNewUi } from '@/lib/new-ui';
import { OfferterV2 } from './v2/offerter-v2';

export function OfferterPage() {
  const real = useWorkspace().mode === 'real';
  const newUi = useNewUi();
  if (newUi) return <OfferterV2 />;
  return <><TopHeader title="Offerter" subtitle="Alla offerter på ett ställe. Klicka för att se hela konversationen." /><QuoteTable /><div className="flag ok mt16 quote-table-note"><Icon name="info" /><span>Offerten är en del av konversationen, inte en egen modul.{!real && ' Godkända offerter mejlas som PDF till ert affärssystem, till exempel Entré eller Fortnox.'}</span></div></>;
}
