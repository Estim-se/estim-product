// Component-free so the company form and the settings page can share it without breaking fast refresh.
export type SettingsSection = 'Företag' | 'Priser' | 'AI' | 'Dokument' | 'Team' | 'Händelser';

/** Sections whose fields belong to the company form and are saved by its save bar. */
export const FORM_SECTIONS: readonly SettingsSection[] = ['Företag', 'Priser', 'AI'];

/** Each section says what it holds, so an owner looking for prices or documents sees where they live. `slug` is its `?del=` value. The list is the order of the section index. */
export const SECTIONS: readonly { key: SettingsSection; slug: string; label: string; icon: string; about: string }[] = [
  { key: 'Företag', slug: 'foretag', label: 'Företagsuppgifter', icon: 'building', about: 'Namn, signatur, e-post på offerter och logga' },
  { key: 'Team', slug: 'team', label: 'Team', icon: 'users', about: 'Medlemmar, roller och inbjudningar' },
  { key: 'Priser', slug: 'priser', label: 'Priser', icon: 'tag', about: 'Timpris, arbetsmoment och priser AI:n räknar med' },
  { key: 'Dokument', slug: 'dokument', label: 'Dokument', icon: 'doc', about: 'Filer du och AI:n kan bifoga i svar till kunder' },
  { key: 'AI', slug: 'ai', label: 'AI-inställningar', icon: 'spark', about: 'Vad AI:n får göra själv och vad du godkänner' },
  { key: 'Händelser', slug: 'handelser', label: 'Händelser', icon: 'tid', about: 'Vem som ändrade och godkände vad' },
];
