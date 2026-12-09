import { ArrowRight, Download, FileJson, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { Alert, Badge, Button, Callout, Card, CardContent, CardHeader, confirm, PageHeader } from '@/components/ui';
import { formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import { API, downloadUrl, fe } from '../api';

interface Change { key: string; from: unknown; to: unknown }
interface ImportError { field: string; message: string; section?: string }
interface ImportResult { applied: boolean; dry_run: boolean; sections: { name: string; changes: Change[]; errors: ImportError[] }[]; skipped: { key: string; reason: string }[]; total_changes: number; errors: ImportError[] }
const SECTIONS: Record<string, [string, string]> = {
  branding: ['Branding', 'Branding'], general: ['Pengaturan umum', 'General settings'], security: ['Kebijakan keamanan', 'Security policy'],
  mail: ['Email sistem', 'System email'], notifications: ['Notifikasi', 'Notifications'], hooks: ['Hook operasi', 'Operation hooks'],
};
const sectionLabel = (name: string) => (SECTIONS[name] ? t(SECTIONS[name][0], SECTIONS[name][1]) : name);
const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));

export default function ConfigBackup() {
  const input = useRef<HTMLInputElement>(null);
  const [doc, setDoc] = useState<{ name: string; config: unknown } | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [res, setRes] = useState<ImportResult | null>(null);
  const run = useApiMutation<{ config: unknown; apply: boolean }, ImportResult>({ url: `${API}/config/import`, errorToast: true,
    invalidate: [`${API}/settings`], onSuccess: (r) => setRes(r) });

  const onFile = async (file: File | undefined) => {
    setRes(null); setParseError(null);
    if (!file) return;
    try {
      const config = JSON.parse(await file.text());
      setDoc({ name: file.name, config });
      run.mutate({ config, apply: false });
    } catch {
      setDoc(null);
      setParseError(t('File ini bukan JSON yang valid. Pilih file hasil ekspor dari K-Panel.', 'This file is not valid JSON. Pick a file exported from K-Panel.'));
    }
  };
  const preview = () => doc && run.mutate({ config: doc.config, apply: false });
  const apply = async () => {
    if (await confirm({ title: t('Terapkan konfigurasi ini?', 'Apply this configuration?'), description: t(`${res?.total_changes ?? 0} perubahan akan disimpan. Pengaturan saat ini ditimpa.`, `${res?.total_changes ?? 0} changes will be saved. Current settings are overwritten.`),
      confirmLabel: t('Terapkan', 'Apply'), onConfirm: async () => { await run.mutateAsync({ config: doc!.config, apply: true }); } })) setDoc(null);
  };
  const hasErrors = !!res && (res.errors.length > 0 || res.sections.some((s) => s.errors.length > 0));

  return (
    <div className="grid gap-6">
      <PageHeader icon={FileJson} title={t('Cadangan konfigurasi', 'Configuration backup')} description={t('Simpan pengaturan panel ke file JSON, atau pulihkan dari file tersebut. Berguna saat pindah server.', 'Save the panel settings to a JSON file, or restore from one. Handy when moving servers.')} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader icon={Download} title={t('Ekspor', 'Export')} description={t('Berisi branding (teks), pengaturan umum, keamanan, email, notifikasi, dan hook.', 'Contains branding texts, general, security, email, notification settings and hooks.')} />
          <CardContent className="grid gap-4">
            <p className="text-sm text-fg-muted">{t('Tidak termasuk gambar, kata sandi, pengguna, akun hosting, maupun data modul lain.', 'Images, passwords, users, hosting accounts and other modules\' data are not included.')}</p>
            <div><Button icon={Download} onClick={() => downloadUrl(`${API}/config/export?download=1`)}>{t('Unduh file konfigurasi', 'Download configuration file')}</Button></div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader icon={Upload} title={t('Impor', 'Import')} description={t('Pilih file hasil ekspor. Anda akan melihat pratinjau dulu sebelum apa pun berubah.', 'Pick an exported file. You will see a preview before anything changes.')} />
          <CardContent className="grid gap-4">
            <input ref={input} type="file" accept="application/json,.json" className="sr-only" aria-label={t('Pilih file konfigurasi', 'Choose configuration file')} onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="outline" icon={FileJson} onClick={() => input.current?.click()}>{t('Pilih file JSON', 'Choose JSON file')}</Button>
              {doc && <span className="truncate font-mono text-xs text-fg-muted">{doc.name}</span>}
            </div>
            {parseError && <Alert tone="danger">{parseError}</Alert>}
          </CardContent>
        </Card>
      </div>

      {res && (
        <Card>
          <CardHeader title={res.applied ? t('Konfigurasi diterapkan', 'Configuration applied') : t('Pratinjau perubahan', 'Preview of changes')}
            description={res.total_changes === 0 ? t('Tidak ada perbedaan dengan pengaturan saat ini.', 'No differences from the current settings.') : t(`${formatNumber(res.total_changes)} perubahan`, `${formatNumber(res.total_changes)} changes`)}
            actions={!res.applied && res.total_changes > 0 && !hasErrors ? <Button loading={run.isPending} onClick={() => void apply()}>{t('Terapkan', 'Apply')}</Button> : undefined} />
          <CardContent className="grid gap-4">
            {hasErrors && <Alert tone="danger" title={t('File ini belum bisa diterapkan', 'This file cannot be applied yet')}>{t('Perbaiki nilai yang ditandai di bawah pada file, lalu pilih file itu lagi. Belum ada yang diubah.', 'Fix the values marked below in the file, then pick it again. Nothing has been changed.')}</Alert>}
            {res.sections.filter((s) => s.changes.length > 0 || s.errors.length > 0).map((s) => (
              <div key={s.name} className="grid gap-2">
                <div className="flex items-center gap-2"><h3 className="text-sm font-semibold">{sectionLabel(s.name)}</h3><Badge size="sm" tone={s.errors.length ? 'danger' : 'info'}>{s.changes.length}</Badge></div>
                {s.errors.length > 0 && (
                  <ul className="grid gap-1 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
                    {s.errors.map((e) => <li key={`${e.field}:${e.message}`} className="break-words"><span className="font-mono text-xs">{e.field}</span>: {fe(e.message) as string}</li>)}
                  </ul>
                )}
                {s.changes.length > 0 && (
                  <ul className="divide-y divide-line rounded-lg border border-line">
                    {s.changes.map((c) => (
                      <li key={c.key} className="grid gap-1 px-3 py-2 text-sm sm:grid-cols-[minmax(0,14rem)_1fr] sm:items-center sm:gap-3">
                        <span className="truncate font-mono text-xs">{c.key}</span>
                        <span className="min-w-0 break-words"><span className="text-fg-muted line-through decoration-fg-subtle">{show(c.from)}</span> <ArrowRight className="mx-1 inline size-3.5 text-fg-subtle" aria-hidden /> <span className="font-medium">{show(c.to)}</span></span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
            {res.skipped.length > 0 && (
              <Callout tone="neutral" title={t(`${res.skipped.length} pengaturan dilewati`, `${res.skipped.length} settings skipped`)}>
                <ul className="mt-1 grid gap-0.5 text-xs">{res.skipped.map((s) => <li key={s.key}><span className="font-mono">{s.key}</span> · {s.reason}</li>)}</ul>
              </Callout>
            )}
            {res.total_changes === 0 && !hasErrors && <p className="text-sm text-fg-muted">{t('Konfigurasi di file ini sama dengan yang sedang dipakai.', 'The configuration in this file matches the one in use.')}</p>}
            {!res.applied && doc && <div><Button variant="ghost" size="sm" onClick={preview}>{t('Periksa ulang', 'Check again')}</Button></div>}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
