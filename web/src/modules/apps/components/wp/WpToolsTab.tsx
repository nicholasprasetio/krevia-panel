import { KeyRound, Replace, Search } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, CopyButton, FormField, Input, PasswordInput, Section, SectionStack, Select } from '@/components/ui';
import { api, errorMessage, isApiError } from '@/lib/api';
import { t } from '@/lib/i18n';
import { formatNumber } from '@/lib/format';
import { invalidate } from '@/lib/query';
import { confirm } from '@/components/ui';
import { toast } from 'sonner';
import { useWpOverview, type WpCtx } from './types';

export function WpToolsTab({ ctx }: { ctx: WpCtx }) {
  return (
    <SectionStack>
      <SearchReplace ctx={ctx} />
      <ResetPassword ctx={ctx} />
    </SectionStack>
  );
}

function SearchReplace({ ctx }: { ctx: WpCtx }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [preview, setPreview] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>('');

  const valid = from.length > 0 && from !== to;
  async function dry() {
    setBusy(true);
    setErr('');
    try {
      const r = await api<{ replacements: number }>(`${ctx.wp}/search-replace`, { method: 'POST', body: { from, to, dry_run: true } });
      setPreview(r.replacements);
    } catch (e) {
      setPreview(null);
      setErr(isApiError(e) && e.fields ? Object.values(e.fields).join(' ') : errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function real() {
    const ok = await confirm({
      title: t('Terapkan penggantian?', 'Apply the replacement?'),
      description: t(`${formatNumber(preview ?? 0)} data di database akan diubah dari “${from}” menjadi “${to}”. Buat cadangan database dulu jika ragu — tindakan ini tidak bisa dibatalkan.`, `${formatNumber(preview ?? 0)} database entries will change from “${from}” to “${to}”. Take a database backup first if unsure — this cannot be undone.`),
      danger: true,
      confirmLabel: t('Ganti sekarang', 'Replace now'),
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api<{ job: { id: number } }>(`${ctx.wp}/search-replace`, { method: 'POST', body: { from, to, dry_run: false } });
      ctx.watchJob({ id: r.job.id, title: t('Mengganti teks di database', 'Replacing text in the database'), success: t('Penggantian selesai', 'Replacement finished') });
      invalidate(ctx.wp);
      setPreview(null);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title={t('Ganti alamat atau teks', 'Replace address or text')} description={t('Berguna saat pindah domain (http → https, domainlama.id → domainbaru.id). Dijalankan di seluruh database, aman untuk data serialized.', 'Handy when moving domains (http → https, oldsite.com → newsite.com). Runs across the whole database and is safe for serialized data.')}>
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Cari', 'Find')} required>
            <Input mono placeholder="http://domainlama.id" value={from} onChange={(e) => { setFrom(e.target.value); setPreview(null); }} maxLength={500} />
          </FormField>
          <FormField label={t('Ganti dengan', 'Replace with')}>
            <Input mono placeholder="https://domainbaru.id" value={to} onChange={(e) => { setTo(e.target.value); setPreview(null); }} maxLength={500} />
          </FormField>
        </div>
        {err && <Alert tone="danger">{err}</Alert>}
        {preview !== null && (
          <Alert tone={preview > 0 ? 'info' : 'neutral'} icon={Search}>
            {preview > 0 ? t(`Simulasi: ${formatNumber(preview)} bagian akan diganti. Belum ada yang diubah.`, `Preview: ${formatNumber(preview)} places would be replaced. Nothing changed yet.`) : t('Simulasi: tidak ada yang cocok dengan teks itu.', 'Preview: nothing matches that text.')}
          </Alert>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" icon={Search} loading={busy} disabled={!valid} onClick={dry}>{t('Simulasi dulu', 'Preview first')}</Button>
          <Button icon={Replace} disabled={!valid || !preview || busy} onClick={real}>{t('Ganti sekarang', 'Replace now')}</Button>
        </div>
      </div>
    </Section>
  );
}

function ResetPassword({ ctx }: { ctx: WpCtx }) {
  const { data } = useWpOverview(ctx.wp);
  const [user, setUser] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ username: string; email: string; password: string; generated: boolean } | null>(null);
  const admins = data?.admins ?? [];
  const selected = user || admins[0]?.username || '';

  async function submit() {
    setBusy(true);
    setResult(null);
    try {
      const r = await api<{ username: string; email: string; password: string; generated: boolean }>(`${ctx.wp}/reset-password`, { method: 'POST', body: { username: selected, ...(pw ? { password: pw } : {}) } });
      setResult(r);
      setPw('');
      toast.success(t(`Berhasil mengganti kata sandi ${r.username}`, `Password for ${r.username} changed`));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title={t('Reset kata sandi admin', 'Reset admin password')} description={t('Lupa kata sandi? Buat yang baru tanpa email reset.', 'Forgot the password? Set a new one without a reset email.')}>
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Pengguna', 'User')}>
            <Select value={selected} onChange={(e) => setUser(e.target.value)} options={admins.map((a) => ({ value: a.username, label: `${a.username} (${a.email})` }))} />
          </FormField>
          <FormField label={t('Kata sandi baru', 'New password')} optional hint={t('Kosongkan agar dibuatkan kata sandi kuat.', 'Leave empty to generate a strong password.')}>
            <PasswordInput generate showStrength autoComplete="new-password" value={pw} onValueChange={setPw} />
          </FormField>
        </div>
        <div>
          <Button variant="outline" icon={KeyRound} loading={busy} disabled={!selected} onClick={submit}>{t('Ganti kata sandi', 'Change password')}</Button>
        </div>
        {result && (
          <Alert tone="success" title={t(`Kata sandi baru untuk ${result.username}`, `New password for ${result.username}`)}>
            <p className="mb-2">{t('Catat sekarang — kata sandi ini hanya ditampilkan sekali.', 'Note it down now — this password is shown only once.')}</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="rounded bg-surface px-2 py-1 font-mono text-sm text-fg">{result.password}</code>
              <CopyButton value={result.password} label={t('Salin', 'Copy')} />
            </div>
          </Alert>
        )}
      </div>
    </Section>
  );
}
