import { FileWarning, Pencil, RotateCcw, Wand2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  Badge, Button, Card, CardContent, CodeEditor, confirm, Dialog, EmptyState, ErrorState, Select, Skeleton, PageHeader, Tabs, TabsList, TabsTrigger, TabsContent,
} from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { t, tm, type Msg } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { toast } from 'sonner';
import { accountBase } from '../api';

interface Overview {
  codes: { code: number; title: Msg }[];
  domains: { domain_id: number; domain: string; pages: { code: number; custom: boolean; updated_at: string | null }[] }[];
}
interface Page { domain_id: number; domain: string; code: number; custom: boolean; content: string; default_content: string; updated_at: string | null }

export default function ErrorPages() {
  const accountId = useAccountId();
  const base = `${accountBase(accountId)}/error-pages`;
  const q = useApi<Overview>(base);
  const [domainId, setDomainId] = useState<number | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  useEffect(() => { if (q.data && domainId === null && q.data.domains[0]) setDomainId(q.data.domains[0].domain_id); }, [q.data, domainId]);
  const dom = q.data?.domains.find((d) => d.domain_id === domainId);

  const reset = useApiMutation<number>({
    method: 'DELETE', url: (c) => `${base}/${domainId}/${c}`, invalidate: [base],
    success: { id: 'Berhasil mengembalikan halaman error ke bawaan', en: 'Error page reset to default' },
  });

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t('Halaman Error', 'Error Pages')}
        description={t('Ganti halaman yang dilihat pengunjung saat terjadi kesalahan, misalnya "halaman tidak ditemukan".', 'Replace the page visitors see when something goes wrong, for example "page not found".')}
        icon={FileWarning}
      />
      {q.error && !q.data ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.isLoading ? <Skeleton className="h-48 w-full" /> : !q.data?.domains.length ? (
        <EmptyState icon={FileWarning} title={t('Belum ada domain', 'No domains yet')} description={t('Tambahkan domain terlebih dahulu untuk mengatur halaman errornya.', 'Add a domain first to customise its error pages.')}
          action={<Button to={hostingPath(accountId, 'domains')}>{t('Kelola domain', 'Manage domains')}</Button>} />
      ) : (
        <>
          {q.data.domains.length > 1 && (
            <div className="max-w-sm">
              <Select aria-label={t('Domain', 'Domain')} value={String(domainId ?? '')} onChange={(e) => setDomainId(Number(e.target.value))}
                options={q.data.domains.map((d) => ({ value: String(d.domain_id), label: d.domain }))} />
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {q.data.codes.map((c) => {
              const p = dom?.pages.find((x) => x.code === c.code);
              return (
                <Card key={c.code}>
                  <CardContent className="grid gap-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-2xl font-semibold tabular-nums">{c.code}</div>
                        <div className="text-sm text-fg-muted">{tm(c.title)}</div>
                      </div>
                      {p?.custom ? <Badge tone="primary" dot>{t('Kustom', 'Custom')}</Badge> : <Badge tone="neutral">{t('Bawaan', 'Default')}</Badge>}
                    </div>
                    {p?.custom && p.updated_at && <div className="text-xs text-fg-muted">{t('Diubah', 'Changed')} {formatDate(p.updated_at)}</div>}
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" icon={Pencil} onClick={() => setEditing(c.code)}>{p?.custom ? t('Ubah', 'Edit') : t('Buat halaman', 'Create page')}</Button>
                      {p?.custom && (
                        <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => void confirm({
                          title: t(`Kembalikan halaman ${c.code} ke bawaan?`, `Reset the ${c.code} page to default?`),
                          description: t('Halaman buatan Anda dihapus dan pengunjung kembali melihat halaman standar.', 'Your page is deleted and visitors see the standard page again.'),
                          confirmLabel: t('Kembalikan', 'Reset'), onConfirm: () => reset.mutateAsync(c.code),
                        })}>{t('Bawaan', 'Default')}</Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
          {editing !== null && domainId !== null && (
            <PageEditor base={base} domainId={domainId} code={editing} title={q.data.codes.find((c) => c.code === editing)?.title} onClose={() => setEditing(null)} />
          )}
        </>
      )}
    </div>
  );
}

function PageEditor({ base, domainId, code, title, onClose }: { base: string; domainId: number; code: number; title?: Msg; onClose: () => void }) {
  const url = `${base}/${domainId}/${code}`;
  const q = useApi<Page>(url, { staleTime: 0, retry: false });
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState('edit');
  useEffect(() => { if (q.data) setText(q.data.content || q.data.default_content); }, [q.data]);
  const dirty = !!q.data && text !== (q.data.content || q.data.default_content);

  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (!text.trim()) {
      setTab('edit');
      setError(t('Isi halaman tidak boleh kosong. Klik "Muat contoh bawaan" untuk memulai dari contoh.', 'The page cannot be empty. Click "Load the default sample" to start from the sample.'));
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await api(url, { method: 'PUT', body: { content: text } });
      toast.success(t('Berhasil menyimpan halaman error', 'Error page saved'));
      invalidate(base);
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 400) setError(e.fields.content ?? e.message);
      else toast.error(e instanceof Error ? e.message : String(e));
    } finally { setSaving(false); }
  };
  const close = async (open: boolean) => {
    if (open) return;
    if (dirty && !(await confirm({ title: t('Buang perubahan?', 'Discard changes?'), description: t('Perubahan yang belum disimpan akan hilang.', 'Unsaved changes will be lost.'), danger: true, confirmLabel: t('Buang', 'Discard') }))) return;
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => void close(o)}
      size="2xl"
      title={t(`Halaman error ${code}`, `Error page ${code}`)}
      description={`${q.data?.domain ?? ''}${title ? ` \u00b7 ${tm(title)}` : ''}`}
      footer={(
        <>
          <Button variant="ghost" onClick={() => void close(false)}>{t('Batal', 'Cancel')}</Button>
          <Button loading={saving} disabled={!dirty && !!q.data?.custom} onClick={() => void save()}>{t('Simpan', 'Save')}</Button>
        </>
      )}
    >
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !q.data ? <Skeleton className="h-64 w-full" /> : (
        <Tabs value={tab} onValueChange={setTab}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TabsList><TabsTrigger value="edit">{t('Kode HTML', 'HTML')}</TabsTrigger><TabsTrigger value="preview">{t('Pratinjau', 'Preview')}</TabsTrigger></TabsList>
            <Button size="xs" variant="outline" icon={Wand2} onClick={() => { setText(q.data!.default_content); setError(null); }}>{t('Muat contoh bawaan', 'Load the default sample')}</Button>
          </div>
          <TabsContent value="edit">
            <CodeEditor value={text} onChange={(v) => { setText(v); if (error) setError(null); }} filename="error.html" height="360px" wrap />
            {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
          </TabsContent>
          <TabsContent value="preview">
            <iframe title={t('Pratinjau halaman error', 'Error page preview')} sandbox="" srcDoc={text} className="h-[360px] w-full rounded-lg border border-line bg-white" />
          </TabsContent>
        </Tabs>
      )}
    </Dialog>
  );
}
