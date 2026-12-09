import { Plus, Wrench } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, ErrorState, FormDialog, FormField, Input, PageLoader, Switch, Textarea } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { base, type Domain, type MaintenanceView } from '../api';

interface Props { domain: Domain | null; accountId: number; onClose: () => void }

export function MaintenanceEditor({ domain, accountId, onClose }: Props) {
  const url = domain ? `${base(accountId)}/domains/${domain.id}/maintenance` : null;
  const q = useApi<MaintenanceView>(url, { staleTime: 0 });
  if (!domain) return null;
  return (
    <FormShell domain={domain} onClose={onClose} loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()}>
      {q.data && <EditorForm key={`${q.data.domain_id}-${q.dataUpdatedAt}`} view={q.data} url={url!} accountId={accountId} onClose={onClose} />}
    </FormShell>
  );
}

function FormShell({ domain, onClose, loading, error, onRetry, children }: { domain: Domain; onClose: () => void; loading: boolean; error: unknown; onRetry: () => void; children: React.ReactNode }) {
  if (loading || error || !children) {
    return (
      <FormDialog open onOpenChange={(v) => !v && onClose()} icon={Wrench} size="2xl" title={t(`Mode perawatan ${domain.name}`, `Maintenance mode for ${domain.name}`)} submitLabel={t('Simpan', 'Save')} submitDisabled onSubmit={(e) => e.preventDefault()}>
        {loading ? <PageLoader /> : <ErrorState error={error} onRetry={onRetry} />}
      </FormDialog>
    );
  }
  return <>{children}</>;
}

function EditorForm({ view, url, accountId, onClose }: { view: MaintenanceView; url: string; accountId: number; onClose: () => void }) {
  const form = useForm({
    enabled: view.enabled,
    title: view.title ?? '',
    message: view.message ?? '',
    allow_ips: view.allow_ips.join('\n'),
    retry_after_minutes: view.retry_after_minutes || 60,
  });
  const [previewKey, setPreviewKey] = useState(0);
  const save = useApiMutation<Record<string, unknown>, MaintenanceView>({
    method: 'PUT',
    url,
    invalidate: [`${base(accountId)}/domains`, url],
    errorToast: false,
    success: (r) => (r.enabled ? { id: 'Berhasil mengaktifkan mode perawatan', en: 'Maintenance mode turned on' } : { id: 'Berhasil menyimpan, mode perawatan nonaktif', en: 'Saved, maintenance mode is off' }),
  });
  const v = form.values;
  const ips = v.allow_ips.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  const addMyIp = () => { if (view.client_ip && !ips.includes(view.client_ip)) form.setValue('allow_ips', [...ips, view.client_ip].join('\n')); };

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      icon={Wrench}
      size="2xl"
      title={t(`Mode perawatan ${view.domain}`, `Maintenance mode for ${view.domain}`)}
      description={t('Pengunjung melihat halaman “sedang dirawat” (kode 503), sementara Anda tetap bisa membuka website dari alamat IP yang diizinkan.', 'Visitors see a “back soon” page (503), while you can still open the website from the allowed IP addresses.')}
      submitLabel={t('Simpan', 'Save')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (x) => {
        await save.mutateAsync({
          enabled: x.enabled,
          title: x.title.trim() || null,
          message: x.message.trim() || null,
          allow_ips: x.allow_ips.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean),
          retry_after_minutes: Number(x.retry_after_minutes) || 60,
        });
        setPreviewKey((k) => k + 1);
        onClose();
      })}
    >
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="grid content-start gap-4">
          <Switch {...form.bindCheck('enabled')} label={t('Aktifkan mode perawatan', 'Turn on maintenance mode')}
            description={view.enabled && view.started_at ? t(`Aktif sejak ${formatDateTime(view.started_at)}`, `On since ${formatDateTime(view.started_at)}`) : t('Website langsung menampilkan halaman perawatan.', 'The website immediately shows the maintenance page.')} />
          <FormField label={t('Judul halaman', 'Page title')} hint={t('Kosongkan untuk memakai judul bawaan.', 'Leave empty for the default title.')} error={form.errors.title}>
            <Input maxLength={100} placeholder={view.effective_title} {...form.bind('title')} />
          </FormField>
          <FormField label={t('Pesan untuk pengunjung', 'Message to visitors')} hint={t('Kosongkan untuk memakai pesan bawaan.', 'Leave empty for the default message.')} error={form.errors.message}>
            <Textarea rows={4} maxLength={1000} placeholder={view.effective_message} {...form.bind('message')} />
          </FormField>
          <FormField label={t('IP yang tetap bisa membuka website', 'IPs that can still open the website')} hint={t('Satu alamat per baris (IPv4, IPv6 atau CIDR). Cocok untuk IP kantor atau rumah Anda.', 'One address per line (IPv4, IPv6 or CIDR). Good for your office or home IP.')} error={form.errors.allow_ips}>
            <Textarea mono rows={3} spellCheck={false} {...form.bind('allow_ips')} />
          </FormField>
          {view.client_ip && !ips.includes(view.client_ip) && (
            <div>
              <Button type="button" size="sm" variant="outline" icon={Plus} onClick={addMyIp}>{t(`Tambahkan IP saya (${view.client_ip})`, `Add my IP (${view.client_ip})`)}</Button>
            </div>
          )}
          <FormField label={t('Coba lagi setelah', 'Retry after')} hint={t('Memberi tahu mesin pencari kapan harus kembali.', 'Tells search engines when to come back.')} error={form.errors.retry_after_minutes}>
            <Input type="number" min={1} max={10080} suffix={t('menit', 'minutes')} {...form.bind('retry_after_minutes')} />
          </FormField>
        </div>
        <div className="grid content-start gap-2">
          <p className="text-sm font-medium">{t('Pratinjau (versi tersimpan)', 'Preview (saved version)')}</p>
          <iframe key={previewKey} title={t('Pratinjau halaman perawatan', 'Maintenance page preview')} sandbox="" srcDoc={view.preview_html} className="h-80 w-full rounded-lg border border-line bg-white" />
          <Alert tone="info">{t('Klik Simpan lalu buka lagi untuk melihat perubahan teks pada pratinjau.', 'Save and reopen to see text changes in the preview.')}</Alert>
        </div>
      </div>
    </FormDialog>
  );
}
