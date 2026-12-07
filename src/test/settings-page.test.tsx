import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { SettingsPage } from '@/components/estim/settings-page';

const fixture = vi.hoisted(() => ({
  role: 'ägare' as 'ägare' | 'användare', navigate: vi.fn(),
  mode: 'real' as 'real' | 'demo',
  company: { id: 'company-a', name: 'Estim Test' } as { id: string; name: string } | null,
}));
// Every section brings its own server functions; the heading and the section index are what this page adds.
vi.mock('@/components/estim/company-form', () => ({ CompanyForm: () => null }));
vi.mock('@/components/estim/onboarding-price-files', () => ({ OnboardingPrices: () => null }));
vi.mock('@/components/estim/document-library', () => ({ DocumentLibrary: () => null }));
vi.mock('@/components/estim/management-page', () => ({ TeamSettings: () => null }));
vi.mock('@/components/estim/audit-history', () => ({ AuditHistory: () => null }));
vi.mock('@/components/estim/setting-toggle', () => ({ SettingToggle: () => null }));
vi.mock('@/components/estim/store-provider', () => ({ useEstimActions: () => ({}) }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({
  mode: fixture.mode, data: { role: fixture.role, company: fixture.company, moments: [] },
}) }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => fixture.navigate, useSearch: () => ({}) }));
afterEach(() => { cleanup(); fixture.role = 'ägare'; fixture.mode = 'real'; fixture.company = { id: 'company-a', name: 'Estim Test' }; });

const heading = () => screen.getByRole('heading', { level: 1 });
const sectionNames = () => screen.getAllByRole('tab').map(tab => tab.querySelector('b')?.textContent);

describe('Inställningar page', () => {
  it('heads the page with the company whose settings it shows', () => {
    render(<SettingsPage />);
    expect(heading().textContent).toBe('Inställningar för Estim Test');
    // The company name is its own element so narrow screens can leave it out.
    expect(heading().querySelector('.title-detail')?.textContent).toBe(' för Estim Test');
  });
  it('leaves the company name out of the heading on narrow screens', () => {
    // Read from disk: jsdom does not apply the stylesheets.
    const css = readFileSync(resolve(__dirname, '../styles.css'), 'utf8');
    expect(css).toMatch(/\.crumbs h1 \.title-detail\{display:none\}/);
    expect(css).toMatch(/@media\(min-width:768px\)\{\.crumbs h1 \.title-detail\{display:inline\}\}/);
  });
  it('lists the sections for an owner in the chosen order', () => {
    render(<SettingsPage />);
    expect(sectionNames()).toEqual(['Företagsuppgifter', 'Team', 'Priser', 'Dokument', 'AI-inställningar', 'Händelser']);
  });
  it('keeps that order without Team for other members', () => {
    fixture.role = 'användare';
    render(<SettingsPage />);
    expect(sectionNames()).toEqual(['Företagsuppgifter', 'Priser', 'Dokument', 'AI-inställningar', 'Händelser']);
  });
  it('heads the demo company the same way', () => {
    fixture.mode = 'demo';
    render(<SettingsPage />);
    expect(heading().textContent).toBe('Inställningar för Volt Vision AB');
    expect(sectionNames()).toEqual(['Företagsuppgifter', 'Priser', 'Dokument', 'AI-inställningar']);
  });
  it('has no company-wide subtitle under the heading', () => {
    render(<SettingsPage />);
    expect(screen.queryByText(/Det här gäller för hela företaget/)).toBeNull();
    cleanup(); fixture.mode = 'demo';
    render(<SettingsPage />);
    expect(screen.queryByText(/Det här gäller för hela företaget/)).toBeNull();
  });
});
