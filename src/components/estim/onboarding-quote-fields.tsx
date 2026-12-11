import { useState } from 'react';
import type { QuoteProfileSettings } from '@/lib/quote-delivery-flag';

export function OnboardingQuoteFields({ value, onChange, disabled = false }: {
  value: QuoteProfileSettings; onChange: (value: QuoteProfileSettings) => void; disabled?: boolean;
}) {
  const [validity, setValidity] = useState(String(value.validity_days));
  return <>
    <div className="v2-ob-pair">
      <label className="v2-ob-field"><span className="v2-ob-label">Organisationsnummer</span><input className="v2-input" maxLength={30} value={value.org_nr ?? ''} disabled={disabled} onChange={e => onChange({ ...value, org_nr: e.target.value })} /></label>
      <label className="v2-ob-field"><span className="v2-ob-label">Telefon på offerter</span><input className="v2-input" type="tel" maxLength={40} value={value.phone ?? ''} disabled={disabled} onChange={e => onChange({ ...value, phone: e.target.value })} /></label>
    </div>
    <div className="v2-ob-pair">
      <label className="v2-ob-field"><span className="v2-ob-label">Företagsadress</span><input className="v2-input" maxLength={300} value={value.address ?? ''} disabled={disabled} onChange={e => onChange({ ...value, address: e.target.value })} /></label>
      <label className="v2-ob-field"><span className="v2-ob-label">Giltighetstid (dagar)</span><input className="v2-input" type="number" min={1} max={365} step={1} required value={validity} disabled={disabled} onChange={e => { setValidity(e.target.value); onChange({ ...value, validity_days: Number(e.target.value) }); }} /></label>
    </div>
    <label className="v2-ob-field"><span className="v2-ob-label">Villkorstext på offerter</span><textarea className="v2-input" rows={3} maxLength={2000} value={value.terms_text ?? ''} disabled={disabled} onChange={e => onChange({ ...value, terms_text: e.target.value })} /></label>
  </>;
}