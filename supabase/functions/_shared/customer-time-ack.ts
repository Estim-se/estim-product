// Whole-sentence, evidence-grounded acknowledgement. No availability, booking or deadline exception.
const clean = (s: string) => s.toLocaleLowerCase('sv').replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
const TIME = '(?:nästa vecka|(?:på )?(?:måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag)|i morgon|imorgon)(?: (?:på )?(?:förmiddagar|eftermiddagar|förmiddagen|eftermiddagen))?';
const ACK = new RegExp(`^(?:vad gäller|angående) (${TIME}) (?:stämmer (?:jag|vi) av (?:det )?internt|kontrollerar (?:jag|vi) (?:det|möjligheten)) och (?:återkommer|hör av (?:mig|oss)) med besked om (?:det|tiden) passar$`, 'u');

export function customerTimeAcknowledgement(sentence: string, messages: readonly { from: string; text: string }[]): boolean {
  const match = ACK.exec(clean(sentence));
  const time = match?.[1];
  if (!time) return false;
  const period = /^(.*?)(?: på (förmiddagar|eftermiddagar|förmiddagen|eftermiddagen))?$/.exec(time);
  const day = period?.[1] ?? time;
  const daytime = period?.[2];
  return messages.some(m => {
    if (m.from !== 'kund') return false;
    const text = clean(m.text);
    if (/\b(?:inte|ej)\b/.test(text)) return false;
    // The customer may give the week and preferred mornings in two adjacent sentences of the same message.
    return text.includes(day) && (!daytime || text.includes(daytime));
  });
}