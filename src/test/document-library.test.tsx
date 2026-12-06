import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DocumentLibrary } from '@/components/estim/document-library';
import { filterDocuments } from '@/lib/documents';

const fixture = vi.hoisted(() => ({
  rows: [
    { id: 'd1', name: 'Försäkringsbevis 2026', doc_type: 'forsakring' as const, description: 'När kunden frågar om försäkring', file_path: 'c1/a.pdf', file_name: 'forsakring.pdf', uploaded_at: '2026-12-06T10:00:00Z' },
    { id: 'd2', name: 'F-skattsedel', doc_type: 'fskatt' as const, description: 'Vid ROT eller företagsfrågor', file_path: 'c1/b.pdf', file_name: 'fskatt.pdf', uploaded_at: '2026-12-05T10:00:00Z' },
    { id: 'd3', name: 'Elsäkerhetscertifikat', doc_type: 'certifikat' as const, description: 'Vid brf-förfrågningar', file_path: 'c1/c.pdf', file_name: 'elsak.pdf', uploaded_at: '2026-12-04T10:00:00Z' },
  ],
  update: vi.fn(),
}));

vi.mock('@/components/estim/workspace-provider', () => ({
  useWorkspace: () => ({ data: { company: { id: 'c1' } } }),
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => ({
      select: () => ({ order: async () => ({ data: fixture.rows, error: null }) }),
      update: (row: unknown) => ({ eq: (_col: string, id: string) => ({ select: () => ({ single: async () => { fixture.update(id, row); return { data: row, error: null }; } }) }) }),
      insert: () => ({ select: () => ({ single: async () => ({ data: {}, error: null }) }) }),
      delete: () => ({ eq: async () => ({ error: null }) }),
    }),
    storage: { from: () => ({ upload: async () => ({ error: null }), remove: async () => ({ error: null }), createSignedUrl: async () => ({ data: { signedUrl: 'https://example.test/doc.pdf' } }) }) },
  },
}));

afterEach(() => { cleanup(); fixture.update.mockReset(); });

describe('DocumentLibrary', () => {
  it('places the document list card below the add-document card, like Arbetsmoment under Priser', async () => {
    render(<DocumentLibrary />);
    await screen.findByText('Försäkringsbevis 2026');
    const addHeading = screen.getByRole('heading', { name: 'Lägg till dokument' });
    const listHeading = screen.getByRole('heading', { name: 'Dokument' });
    expect(addHeading.compareDocumentPosition(listHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('filters documents by search query and document type', async () => {
    render(<DocumentLibrary />);
    await screen.findByText('Försäkringsbevis 2026');
    const list = () => screen.getByRole('list', { name: 'Dokument' }).querySelectorAll('li');
    expect(list()).toHaveLength(3);

    fireEvent.click(screen.getByRole('button', { name: 'F-skatt' }));
    expect(list()).toHaveLength(1);
    expect(list()[0]?.textContent).toContain('F-skattsedel');

    fireEvent.click(screen.getByRole('button', { name: 'Alla' }));
    expect(list()).toHaveLength(3);

    fireEvent.change(screen.getByLabelText('Sök dokument'), { target: { value: 'brf' } });
    expect(list()).toHaveLength(1);
    expect(list()[0]?.textContent).toContain('Elsäkerhetscertifikat');

    fireEvent.click(screen.getByRole('button', { name: 'Försäkring' }));
    expect(screen.getByRole('status').textContent).toContain('Inga dokument matchar filtret');
    fireEvent.click(screen.getByRole('button', { name: 'Rensa filter' }));
    expect(list()).toHaveLength(3);
  });

  it('edits a document inline under its row', async () => {
    render(<DocumentLibrary />);
    await screen.findByText('F-skattsedel');
    const editButtons = screen.getAllByRole('button', { name: 'Ändra' });
    fireEvent.click(editButtons[1]!);
    const saveBtn = screen.getByRole('button', { name: 'Spara ändringar' });
    const editForm = saveBtn.closest('form')!;
    const nameInput = editForm.querySelector('input') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'F-skattsedel 2026' } });
    fireEvent.click(saveBtn);
    await waitFor(() => expect(fixture.update).toHaveBeenCalledWith('d2', expect.objectContaining({ name: 'F-skattsedel 2026' })));
  });

  it('filterDocuments matches Swedish text across name, filename, description and type label', () => {
    expect(filterDocuments(fixture.rows, { query: 'försäkring 2026', docType: 'all' }).map(d => d.id)).toEqual(['d1']);
    expect(filterDocuments(fixture.rows, { query: 'elsak.pdf', docType: 'certifikat' }).map(d => d.id)).toEqual(['d3']);
    expect(filterDocuments(fixture.rows, { query: '', docType: 'ovrigt' })).toEqual([]);
  });
});
