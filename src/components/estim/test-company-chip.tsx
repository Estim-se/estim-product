// The "Testföretag" label beside a test company's name (admin list, company page and both shells), so it is never
// mistaken for a customer company. Its own file, so the shells import no server functions.
export function TestCompanyChip({ className = '' }: { className?: string }) {
  return <span className={`chip chip-ink ${className}`.trim()} title="Ett företag för att prova nya funktioner, inte ett kundföretag">Testföretag</span>;
}
