import { FileUp, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Alert, Badge, Button, CodeEditor, Dialog, FileDropzone, FormField, Input, RadioGroup, Spinner, Switch } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { t, tm, type Text } from '@/lib/i18n';
import { invalidate } from '@/lib/query';
import type { DnsZone } from '../api';

/** Reset a zone to the template, with a dry-run preview and a typed confirmation. */
export function ResetDialog({ open, onOpenChange, zone, base }: { open: boolean; onOpenChange: (v: boolean) => void; zone: DnsZone; base: string }) {
  const zoneBase = `${base}/zones/${zone.id}`;
  const [keepCustom, setKeepCustom] = useState(true);
  const [preview, setPreview] = useState<{ will_remove: number; will_add: number; kept: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setPreview(null);
      setTyped('');
      setError(null);
      setKeepCustom(true);
      return;
    }
    let cancel = false;
    setLoading(true);
    setError(null);
    api<{ will_remove: number; will_add: number; kept: number }>(`${zoneBase}/reset`, { method: 'POST', body: { dry_run: true, keep_custom: keepCustom } })
      .then((r) => !cancel && setPreview(r))
      .catch((e) => !cancel && setError(errorMessage(e)))
      .finally(() => !cancel && setLoading(false));
    return () => {
      cancel = true;
    };
  }, [open, keepCustom, zoneBase]);

  async function run() {
    setBusy(true);
    try {
      const r = await api<{ removed: number; added: number }>(`${zoneBase}/reset`, { method: 'POST', body: { confirm: true, keep_custom: keepCustom } });
      toast.success(t(`Berhasil mengembalikan ke template (${r.removed} dihapus, ${r.added} ditambah)`, `Reset to template (${r.removed} removed, ${r.added} added)`));
      invalidate(`${zoneBase}`, `${base}/zones`);
      onOpenChange(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const needType = !keepCustom;
  const ok = !needType || typed.trim() === zone.name;

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => !busy && onOpenChange(v)}
      icon={RotateCcw}
      tone="warning"
      title={t('Kembalikan ke template', 'Reset to template')}
      description={t('Cocok jika DNS berantakan atau website/email berhenti bekerja setelah salah ubah.', 'Handy when DNS is messy or the site/email stopped working after a wrong change.')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t('Batal', 'Cancel')}
          </Button>
          <Button variant="danger" loading={busy} disabled={!preview || !ok} onClick={run}>
            {t('Kembalikan', 'Reset')}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <p className="text-sm text-fg-muted">
          {t('Record bawaan sistem (website, email, nameserver) dipasang ulang sesuai template terbaru.', 'System records (website, email, nameservers) are reinstalled from the latest template.')}
        </p>
        <Switch
          checked={keepCustom}
          onCheckedChange={setKeepCustom}
          label={t('Pertahankan record buatan saya', 'Keep the records I created')}
          description={t('Matikan untuk menghapus semuanya dan mulai dari awal.', 'Turn off to wipe everything and start fresh.')}
        />
        {loading ? (
          <Spinner label={t('Menghitung perubahan…', 'Working out the changes…')} />
        ) : error ? (
          <Alert tone="danger">{error}</Alert>
        ) : preview ? (
          <div className="flex flex-wrap gap-2" aria-live="polite">
            <Badge tone="danger">{t(`${preview.will_remove} record dihapus`, `${preview.will_remove} removed`)}</Badge>
            <Badge tone="success">{t(`${preview.will_add} record ditambah`, `${preview.will_add} added`)}</Badge>
            <Badge tone="neutral">{t(`${preview.kept} dipertahankan`, `${preview.kept} kept`)}</Badge>
          </div>
        ) : null}
        {needType && (
          <FormField label={t(`Ketik ${zone.name} untuk melanjutkan`, `Type ${zone.name} to continue`)} hint={t('Semua record buatan Anda akan terhapus dan tidak bisa dikembalikan.', 'All records you created will be deleted and cannot be recovered.')}>
            <Input mono value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={zone.name} />
          </FormField>
        )}
      </div>
    </Dialog>
  );
}

interface ImportResult {
  dry_run: boolean;
  mode: string;
  parsed: number;
  added: number;
  duplicates: number;
  removed: number;
  kept_managed: number;
  skipped: { line: number; text: string; reason: Text }[];
  preview?: { name: string; type: string; content: string; ttl?: number }[];
}

/** Import a BIND zone file (staff only). Always previews first. */
export function ImportDialog({ open, onOpenChange, zone, base }: { open: boolean; onOpenChange: (v: boolean) => void; zone: DnsZone; base: string }) {
  const zoneBase = `${base}/zones/${zone.id}`;
  const [content, setContent] = useState('');
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [importNs, setImportNs] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setContent('');
      setResult(null);
      setError(null);
      setMode('merge');
      setImportNs(false);
    }
  }, [open]);

  async function run(dry: boolean) {
    setBusy(true);
    setError(null);
    try {
      const r = await api<ImportResult>(`${zoneBase}/import`, { method: 'POST', body: { content, mode, dry_run: dry, import_ns: importNs } });
      setResult(r);
      if (!dry) {
        toast.success(t(`Berhasil mengimpor ${r.added} record`, `Imported ${r.added} records`));
        invalidate(zoneBase, `${base}/zones`);
        onOpenChange(false);
      }
    } catch (e) {
      setError(errorMessage(e));
      setResult(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => !busy && onOpenChange(v)}
      icon={FileUp}
      size="xl"
      title={t('Impor file zona', 'Import zone file')}
      description={t('Tempel isi file zona format BIND atau unggah file .zone / .txt.', 'Paste a BIND-format zone file or upload a .zone / .txt file.')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t('Batal', 'Cancel')}
          </Button>
          <Button variant="outline" loading={busy} disabled={!content.trim()} onClick={() => run(true)}>
            {t('Pratinjau', 'Preview')}
          </Button>
          <Button loading={busy} disabled={!content.trim() || !result || result.dry_run === false} onClick={() => run(false)}>
            {t('Impor sekarang', 'Import now')}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <FileDropzone
          compact
          accept=".zone,.txt,.db"
          hint={t('Atau seret file ke sini', 'Or drag a file here')}
          uploader={async (file) => {
            setContent(await file.text());
            setResult(null);
            return {};
          }}
        />
        <CodeEditor value={content} onChange={(v) => { setContent(v); setResult(null); }} filename="zone.txt" height="14rem" placeholder={'$ORIGIN example.com.\n@ 3600 IN A 192.0.2.1\nwww 3600 IN CNAME example.com.'} />
        <FormField label={t('Cara impor', 'Import mode')}>
          <RadioGroup
            value={mode}
            onValueChange={(v) => { setMode(v as 'merge' | 'replace'); setResult(null); }}
            options={[
              { value: 'merge', label: t('Gabungkan', 'Merge'), description: t('Tambahkan record baru, yang sudah ada dibiarkan.', 'Add new records, leave existing ones alone.') },
              { value: 'replace', label: t('Ganti', 'Replace'), description: t('Hapus record buatan pengguna lalu ganti dengan isi file. Record sistem tetap.', 'Delete user records and replace them with the file. System records stay.') },
            ]}
          />
        </FormField>
        <Switch checked={importNs} onCheckedChange={(v) => { setImportNs(v); setResult(null); }} label={t('Ikut impor NS/SOA di domain utama', 'Also import apex NS/SOA')} description={t('Biasanya dibiarkan mati supaya nameserver Krevia tidak tertimpa.', 'Usually off so the Krevia nameservers are not overwritten.')} />
        {error && <Alert tone="danger">{error}</Alert>}
        {result && (
          <Alert tone={result.skipped.length ? 'warning' : 'success'} title={t('Hasil pratinjau', 'Preview result')}>
            <p>
              {t(
                `${result.parsed} baris terbaca: ${result.added} ditambah, ${result.duplicates} sudah ada, ${result.removed} dihapus.`,
                `${result.parsed} lines parsed: ${result.added} added, ${result.duplicates} already there, ${result.removed} removed.`,
              )}
            </p>
            {result.skipped.length > 0 && (
              <ul className="mt-2 list-disc pl-5 text-xs">
                {result.skipped.slice(0, 8).map((s, i) => (
                  <li key={`${s.line}-${i}`}>
                    {s.line > 0 ? `${t('Baris', 'Line')} ${s.line}: ` : ''}{tm(s.reason)}{s.line === 0 && s.text ? ` (${s.text})` : ''}
                  </li>
                ))}
                {result.skipped.length > 8 && <li>…</li>}
              </ul>
            )}
          </Alert>
        )}
      </div>
    </Dialog>
  );
}
