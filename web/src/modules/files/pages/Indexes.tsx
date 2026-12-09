import { FolderSearch, Info, ListTree, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import {
  Alert, Badge, Button, Card, CardContent, CardHeader, confirm, DataTable, EmptyState, ErrorState, FormField, PageHeader, RadioGroup, Skeleton, type Column,
} from '@/components/ui';
import { formatDate } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { accountBase, displayPath } from '../api';
import { FolderInput } from '../components/FolderInput';

type Mode = 'on' | 'off';
interface Rule { id: number; path: string; mode: Mode; updated_at: string; locations?: { domain: string; url: string }[] }
interface IndexList { default_mode: Mode; items: Rule[]; docroots: { domain: string; path: string }[]; total: number }
interface Effective { path: string; mode: Mode; inherited_from: string | null; explicit: boolean }

const modeBadge = (m: Mode) => (m === 'on'
  ? <Badge tone="warning" dot>{t('Daftar file tampil', 'File list shown')}</Badge>
  : <Badge tone="success" dot>{t('Disembunyikan', 'Hidden')}</Badge>);

export default function Indexes() {
  const accountId = useAccountId();
  const base = `${accountBase(accountId)}/indexes`;
  const q = useApi<IndexList>(base);
  const [path, setPath] = useState('public_html');
  const [mode, setMode] = useState<'on' | 'off' | 'default'>('on');
  const eff = useApi<Effective>(path ? `${base}/effective` : null, { params: { path }, retry: false });
  const [err, setErr] = useState<string | null>(null);

  const save = useApiMutation<{ path: string; mode: 'on' | 'off' | 'default' }>({
    method: 'PUT', url: base, body: (v) => v, invalidate: [base], errorToast: false,
    success: { id: 'Berhasil menyimpan pengaturan daftar file', en: 'Directory listing setting saved' },
  });
  const submit = async (p = path, m = mode) => {
    setErr(null);
    try { await save.mutateAsync({ path: p, mode: m }); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };

  const columns: Column<Rule>[] = [
    { key: 'path', header: t('Folder', 'Folder'), primary: true, render: (r) => <span className="font-mono text-sm break-all">{displayPath(r.path)}</span> },
    { key: 'mode', header: t('Daftar file', 'File list'), render: (r) => modeBadge(r.mode) },
    { key: 'updated_at', header: t('Diubah', 'Changed'), hideOnMobile: true, render: (r) => formatDate(r.updated_at) },
    {
      key: 'act', header: '', label: t('Tindakan', 'Actions'),
      render: (r) => (
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="xs" variant="outline" onClick={() => void submit(r.path, r.mode === 'on' ? 'off' : 'on')}>
            {r.mode === 'on' ? t('Sembunyikan', 'Hide') : t('Tampilkan', 'Show')}
          </Button>
          <Button size="xs" variant="ghost" icon={RotateCcw} onClick={() => void confirm({
            title: t(`Kembalikan ${displayPath(r.path)} ke bawaan?`, `Reset ${displayPath(r.path)} to default?`),
            description: t('Aturan khusus folder ini dihapus dan folder mengikuti pengaturan folder induknya.', 'This folder\u2019s own rule is removed and it follows its parent folder again.'),
            confirmLabel: t('Kembalikan', 'Reset'), onConfirm: () => save.mutateAsync({ path: r.path, mode: 'default' }),
          })}>{t('Bawaan', 'Default')}</Button>
        </div>
      ),
    },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t('Daftar File Folder', 'Directory Indexes')}
        description={t('Atur apakah pengunjung boleh melihat isi folder yang tidak punya file index.', 'Choose whether visitors can see the contents of a folder that has no index file.')}
        icon={ListTree}
      />
      <Alert tone="info" icon={Info}>
        {t('Bawaan: isi folder disembunyikan. Aturan berlaku juga untuk semua sub-folder, kecuali sub-folder punya aturan sendiri.', 'By default folder contents are hidden. A rule also applies to every sub-folder unless that sub-folder has its own rule.')}
      </Alert>

      <Card>
        <CardHeader title={t('Atur sebuah folder', 'Set a folder')} description={t('Pilih folder di dalam website Anda, lalu tentukan perilakunya.', 'Pick a folder inside your website, then choose how it behaves.')} />
        <CardContent className="grid gap-4">
          {q.isLoading ? <Skeleton className="h-10 w-full" /> : (
            <>
              {q.data && q.data.docroots.length > 1 && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-fg-muted">{t('Folder website:', 'Website folders:')}</span>
                  {q.data.docroots.map((d) => (
                    <Button key={d.path} size="xs" variant={d.path === path ? 'secondary' : 'outline'} onClick={() => setPath(d.path)} title={d.domain}>{d.domain}</Button>
                  ))}
                </div>
              )}
              <FormField label={t('Folder', 'Folder')} hint={t('Hanya folder di dalam website (misalnya public_html/unduhan) yang bisa diatur.', 'Only folders inside a website (for example public_html/downloads) can be set.')} error={err ?? undefined}>
                <FolderInput value={path} onValueChange={(v) => { setPath(v); setErr(null); }} pickerTitle={t('Pilih folder', 'Choose folder')} />
              </FormField>
              {path && eff.data && (
                <p className="text-sm text-fg-muted">
                  {t('Saat ini:', 'Currently:')} {modeBadge(eff.data.mode)}{' '}
                  {eff.data.explicit ? t('(aturan khusus folder ini)', '(this folder\u2019s own rule)')
                    : eff.data.inherited_from ? t(`(mengikuti ${displayPath(eff.data.inherited_from)})`, `(follows ${displayPath(eff.data.inherited_from)})`)
                    : t('(pengaturan bawaan)', '(default setting)')}
                </p>
              )}
              <RadioGroup
                value={mode}
                onValueChange={(v) => setMode(v as typeof mode)}
                variant="cards"
                columns={3}
                options={[
                  { value: 'on', label: t('Tampilkan daftar file', 'Show file list'), description: t('Pengunjung melihat isi folder.', 'Visitors see the folder contents.') },
                  { value: 'off', label: t('Sembunyikan', 'Hide'), description: t('Pengunjung tidak bisa melihat isi folder.', 'Visitors cannot see the contents.') },
                  { value: 'default', label: t('Ikuti bawaan', 'Use default'), description: t('Hapus aturan khusus folder ini.', 'Remove this folder\u2019s own rule.') },
                ]}
              />
              <div><Button loading={save.isPending} disabled={!path} onClick={() => void submit()}>{t('Simpan', 'Save')}</Button></div>
            </>
          )}
        </CardContent>
      </Card>

      {q.error && !q.data ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <DataTable
          rows={q.data?.items ?? []}
          loading={q.isLoading}
          columns={columns}
          pageSize={0}
          caption={t('Aturan yang sudah dibuat', 'Existing rules')}
          empty={<EmptyState icon={FolderSearch} compact title={t('Belum ada aturan khusus', 'No custom rules yet')} description={t('Semua folder memakai pengaturan bawaan: isi folder disembunyikan.', 'Every folder uses the default: contents are hidden.')} />}
        />
      )}
    </div>
  );
}
