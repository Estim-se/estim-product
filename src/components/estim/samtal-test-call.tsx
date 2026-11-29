// estim Samtal test mode: a customer call (pasted conversation) or a Ring estim voice note (pasted text or an uploaded
// recording) instead of receiving it from a telephony provider. Everything after submission is the real Samtal
// pipeline through the real entry points. Shown only to members of a pilot company; nothing is sent to anyone.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { Button } from '@/components/ui/button';
import { getSamtalTestAccess, submitRingTestAudio, submitRingTestNote, submitSamtalTestCall } from '@/lib/samtal/test-call.functions';

const RESULT: Record<string, string> = {
  done: 'Klart – samtalet är bearbetat. Se Inkorgen och granskningen nedan.',
  privat: 'Privat samtal – inget affärsunderlag skapades.',
  osaker: 'Samtalet behöver granskas.',
  retry: 'AI svarade inte – försöker igen automatiskt.',
  stopped: 'Bearbetningen stoppades.',
  matching_needs_review: 'Kunden behöver bekräftas. Välj kund och uppdrag nedan, så hamnar samtalet i Inkorgen med ett offertutkast.',
};

export function SamtalTestCall() {
  const [mode, setMode] = useState<'kundsamtal' | 'ring'>('kundsamtal');
  const access = useServerFn(getSamtalTestAccess), submit = useServerFn(submitSamtalTestCall);
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ['samtal-test-access'], queryFn: () => access() });
  const [numberId, setNumberId] = useState(''), [phone, setPhone] = useState(''), [text, setText] = useState('');
  const [busy, setBusy] = useState(false), [status, setStatus] = useState<string | null>(null), [needsMatch, setNeedsMatch] = useState(false);
  if (!q.data?.allowed) return null;
  const modes = <div className="row mt12" role="tablist" style={{ gap: 8 }}>
    <Button variant="prototype" role="tab" aria-selected={mode === 'kundsamtal'} className={`btn btn-sm${mode === 'kundsamtal' ? '' : ' btn-ghost'}`} onClick={() => setMode('kundsamtal')}>Kundsamtal</Button>
    <Button variant="prototype" role="tab" aria-selected={mode === 'ring'} className={`btn btn-sm${mode === 'ring' ? '' : ' btn-ghost'}`} onClick={() => setMode('ring')}>Ring estim – röstanteckning</Button>
  </div>;
  if (mode === 'ring') return <div className="card mt16"><h3>Testsamtal</h3>{modes}<RingTestNote sttReady={q.data.sttReady} /></div>;
  const selected = numberId || q.data.numbers[0]?.id || '';
  const send = async () => {
    setBusy(true); setStatus(null); setNeedsMatch(false);
    try {
      const r = await submit({ data: { number_id: selected, customer_phone: phone, transcript: text } });
      const p = r.processed[0];
      setStatus(r.status !== 'registered' ? `Samtalet togs inte emot (${r.status}).` : p ? RESULT[p] ?? "Samtalet är mottaget men kunde inte bearbetas helt. Se listan Samtal nedan." : 'Samtalet väntar på bearbetning.');
      setNeedsMatch(p === 'matching_needs_review');
      await queryClient.invalidateQueries();
    } catch (e) { setStatus(e instanceof Error ? e.message : 'Något gick fel.'); }
    finally { setBusy(false); }
  };
  return <div className="card mt16">
    <h3>Testsamtal</h3>
    {modes}
    <div className="sub mt8">Ersätter bara samtalet från telefonileverantören. Resten är den riktiga bearbetningen med riktig AI. Inget skickas till kunden.</div>
    <label className="row between mt12"><span>Anställd</span>
      <select value={selected} onChange={e => setNumberId(e.target.value)}>{q.data.numbers.map(n => <option key={n.id} value={n.id}>{n.name}</option>)}</select></label>
    <label className="row between mt8"><span>Kundens telefonnummer</span>
      <input type="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="070-123 45 67" /></label>
    <label className="mt8" style={{ display: 'block' }}><span>Samtalet</span>
      <textarea className="mt8" rows={10} style={{ width: '100%' }} value={text} onChange={e => setText(e.target.value)}
        placeholder={'Kund: Hej, jag vill byta tre eluttag i köket.\nDaniel: Absolut, vilken adress gäller det?'} /></label>
    <div className="row mt12" style={{ gap: 8 }}>
      <Button variant="prototype" className="btn btn-sm" disabled={busy || !selected || !text.trim()} onClick={() => void send()}>{busy ? 'Bearbetar…' : 'Skicka in samtal'}</Button>
      <Button variant="prototype" className="btn btn-sm" disabled={busy} onClick={() => { setPhone(''); setText(''); setStatus(null); }}>Rensa</Button>
    </div>
    {status && <div role="status" className="flag mt8">{status}{needsMatch && <> <Button variant="prototype" className="btn btn-sm" onClick={() => document.getElementById('samtal-bekrafta')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Bekräfta kund</Button></>}</div>}
  </div>;
}


const RING_RESULT: Record<string, string> = {
  done: 'Klart – röstanteckningen finns i Inkorgen med offertutkast, material, uppgifter och påminnelser. Inget har skickats.',
  privat: 'Privat anteckning – inget affärsunderlag skapades och innehållet raderas.',
  osaker: 'Anteckningen behöver granskas innan den går vidare.',
  retry: 'Bearbetningen fortsätter automatiskt (till exempel medan inspelningen skrivs ut).',
  stopped: 'Bearbetningen stoppades.',
  matching_needs_review: 'Kund eller uppdrag behöver bekräftas i Inkorgen innan offertutkastet skapas.',
};

// Ring estim – röstanteckning: the signed-in employee is the one who spoke; the company is their own.
function RingTestNote({ sttReady }: { sttReady: boolean }) {
  const submitText = useServerFn(submitRingTestNote), submitAudio = useServerFn(submitRingTestAudio);
  const queryClient = useQueryClient();
  const [text, setText] = useState(''), [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false), [status, setStatus] = useState<string | null>(null);
  const done = async (r: { status: string; message: string | null; processed: string[] }) => {
    const p = r.processed[0];
    setStatus(r.status !== 'registered' ? r.message ?? 'Röstanteckningen togs inte emot.' : p ? RING_RESULT[p] ?? 'Anteckningen är mottagen men kunde inte bearbetas helt. Se listan Samtal nedan.' : 'Anteckningen väntar på bearbetning.');
    await queryClient.invalidateQueries();
  };
  const send = async (kind: 'text' | 'audio') => {
    setBusy(true); setStatus(null);
    try {
      if (kind === 'text') await done(await submitText({ data: { transcript: text } }));
      else if (file) { const form = new FormData(); form.append('file', file); await done(await submitAudio({ data: form })); }
    } catch (e) { setStatus(e instanceof Error ? e.message : 'Något gick fel.'); }
    finally { setBusy(false); }
  };
  return <>
    <div className="sub mt8">Som om du ringde estim efter ett kundbesök: beskriv kunden, adressen, arbetena med antal, material, tider och vad som ska göras. Du är den som talar; företaget är ditt eget. Inget skickas till kunden.</div>
    <label className="mt12" style={{ display: 'block' }}><span>Röstanteckningen som text</span>
      <textarea className="mt8" rows={8} style={{ width: '100%' }} value={text} onChange={e => setText(e.target.value)}
        placeholder={'Var hos Karin Lund på Björkvägen 3 i Bromma idag.\nHon vill ha tre dubbla uttag i köket och en ny taklampa i hallen.\nBehöver ungefär femton meter kabel. Offert senast på fredag.\nVi bokade arbetsstart måndag den sjunde december klockan åtta.'} /></label>
    <div className="row mt8" style={{ gap: 8 }}>
      <Button variant="prototype" className="btn btn-sm" disabled={busy || !text.trim()} onClick={() => void send('text')}>{busy ? 'Bearbetar…' : 'Skicka in texten'}</Button>
    </div>
    <label className="mt16" style={{ display: 'block' }}><span>Eller en inspelning (mp3, m4a, wav … högst 20 MB)</span>
      <input className="mt8" type="file" accept="audio/*,.m4a,.mp3,.wav,.ogg,.webm,.flac,.aac,.mp4" disabled={!sttReady || busy} onChange={e => setFile(e.target.files?.[0] ?? null)} /></label>
    {!sttReady && <div className="xs muted mt4">Tal till text är inte konfigurerat ännu (BERGET_API_KEY saknas), så inspelningar kan inte tas emot. Klistra in texten i stället.</div>}
    <div className="row mt8" style={{ gap: 8 }}>
      <Button variant="prototype" className="btn btn-sm" disabled={busy || !file || !sttReady} onClick={() => void send('audio')}>{busy ? 'Bearbetar…' : 'Skicka in inspelningen'}</Button>
    </div>
    {status && <div role="status" className="flag mt8">{status}</div>}
  </>;
}
