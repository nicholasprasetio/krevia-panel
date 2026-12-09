import { CircleCheck, CircleDashed, Eye, FileUp, Mail, MonitorCog, RefreshCw, ShieldAlert, ShieldCheck, Trash2, Zap } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Alert, Badge, Button, Card, CardContent, CardHeader, CodeBlock, confirm, Dialog, EmptyState, ErrorState, FormDialog, FormField, Input, KeyValueList, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, errorMessage } from '@/lib/api';
import { t, tm, type Text } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import type { Certificate } from '../api';
import { CertStatusBadge, ExpiryCell, KindBadge, NamesList } from '../components/common';
import { useSslJob } from '../components/JobRunner';
import { PemField } from '../components/PemField';

const BASE = '/api/admin/ssl';

type ServiceKey = 'panel' | 'mail';
interface ServiceItem {
  service: ServiceKey;
  label: string;
  hostname: string;
  configured_hostname: string;
  directory: string;
  files: { fullchain: string; privkey: string } | null;
  certificate: Certificate | null;
}
interface ServicesResponse {
  items: ServiceItem[];
  wiring: { acme_snippet: boolean; acme_catchall: boolean; dovecot_sni_conf: boolean; postfix_sni_map: boolean; postfix_sni_configured: boolean | null };
}

const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;
const hostError = (h: string) => h.trim() && !HOST_RE.test(h.trim()) && { id: 'Isi nama host biasa, tanpa https://, jalur, atau *.', en: 'Enter a plain host name, no https://, path or *.' };

export default function AdminServices() {
  const q = useApi<ServicesResponse>(`${BASE}/services`);
  const [issueFor, setIssueFor] = useState<ServiceItem | null>(null);
  const [installFor, setInstallFor] = useState<ServiceItem | null>(null);
  const [selfFor, setSelfFor] = useState<ServiceItem | null>(null);
  const [sniOpen, setSniOpen] = useState(false);

  const issue = useSslJob<{ service: ServiceKey; hostname?: string }>({
    url: (v) => `${BASE}/services/${v.service}/issue`,
    body: (v) => (v.hostname ? { hostname: v.hostname } : {}),
    title: t('Menerbitkan sertifikat layanan', 'Issuing service certificate'),
    successMessage: t('Sertifikat layanan terpasang', 'Service certificate installed'),
    refresh: [`${BASE}/services`, `${BASE}/overview`],
  });
  const del = useApiMutation<ServiceKey>({
    method: 'DELETE',
    url: (s) => `${BASE}/services/${s}`,
    invalidate: [`${BASE}/services`, `${BASE}/overview`],
    success: { id: 'Sertifikat dihapus, diganti sertifikat sementara', en: 'Certificate removed, replaced by a placeholder' },
  });
  const apply = useApiMutation<void, { mail_hosts: number; changed: boolean }>({
    url: `${BASE}/services/apply`,
    body: () => ({}),
    invalidate: [`${BASE}/services`],
    success: (r) => (r.changed ? { id: 'Konfigurasi diterapkan dan layanan dimuat ulang', en: 'Configuration applied and services reloaded' } : { id: 'Konfigurasi sudah terbaru, tidak ada perubahan', en: 'Configuration is already up to date, nothing changed' }),
  });

  const confirmDelete = (s: ServiceItem) =>
    void confirm({
      title: t(`Hapus sertifikat ${s.label}?`, `Delete the ${s.label} certificate?`),
      description: t(
        'File sertifikat diganti sertifikat self-signed sementara (10 tahun) karena Nginx/Postfix masih memakai jalurnya. Pengunjung akan melihat peringatan keamanan sampai Anda menerbitkan yang baru.',
        'The certificate files are replaced by a temporary self-signed one (10 years) because Nginx/Postfix still use their paths. Visitors will see a security warning until you issue a new one.',
      ),
      danger: true,
      confirmLabel: t('Hapus sertifikat', 'Delete certificate'),
      typeToConfirm: s.hostname,
      onConfirm: () => del.mutateAsync(s.service),
    });

  const w = q.data?.wiring;
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={ShieldCheck}
        title={t('Sertifikat Layanan', 'Service Certificates')}
        description={t('Sertifikat untuk hostname panel dan server email (Postfix/Dovecot), terpisah dari sertifikat domain pelanggan.', 'Certificates for the panel hostname and the mail server (Postfix/Dovecot), separate from customer domain certificates.')}
        back={{ to: adminPath('ssl'), label: 'SSL/TLS' }}
        actions={
          <>
            <Button variant="outline" icon={Eye} onClick={() => setSniOpen(true)}>{t('Pratinjau SNI email', 'Preview mail SNI')}</Button>
            <Button variant="outline" icon={RefreshCw} loading={apply.isPending} onClick={() => apply.mutate()}>{t('Terapkan ke server', 'Apply to server')}</Button>
          </>
        }
      />
      {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} />}

      <div className="grid gap-4 lg:grid-cols-2">
        {q.isLoading && [0, 1].map((i) => <Card key={i}><CardContent className="grid gap-3 p-5"><Skeleton className="h-6 w-1/3" /><Skeleton className="h-4 w-2/3" /><Skeleton className="h-20 w-full" /></CardContent></Card>)}
        {(q.data?.items ?? []).map((raw) => ({ ...raw, label: tm(raw.label as unknown as Text) || raw.service })).map((s) => (
          <ServiceCard key={s.service} s={s} busy={issue.running} onIssue={() => setIssueFor(s)} onInstall={() => setInstallFor(s)} onSelf={() => setSelfFor(s)} onDelete={() => confirmDelete(s)} />
        ))}
      </div>

      {w && (
        <Card>
          <CardHeader title={t('Kesiapan server', 'Server readiness')} description={t('Berkas konfigurasi yang harus ada agar sertifikat layanan dipakai.', 'Configuration files that must exist for service certificates to be used.')} icon={MonitorCog} />
          <CardContent className="grid gap-2 sm:grid-cols-2">
            <Wiring ok={w.acme_snippet} label={t('Snippet tantangan ACME Nginx', 'Nginx ACME challenge snippet')} />
            <Wiring ok={w.acme_catchall} label={t('Server port 80 untuk host email', 'Port 80 server for mail hosts')} />
            <Wiring ok={w.dovecot_sni_conf} label={t('Konfigurasi SNI Dovecot', 'Dovecot SNI config')} />
            <Wiring ok={w.postfix_sni_map} label={t('Peta SNI Postfix', 'Postfix SNI map')} />
            <Wiring ok={w.postfix_sni_configured === true} unknown={w.postfix_sni_configured === null} label={t('Postfix memakai peta SNI', 'Postfix uses the SNI map')} />
          </CardContent>
        </Card>
      )}

      <IssueDialog item={issueFor} onClose={() => setIssueFor(null)} onSubmit={(hostname) => { if (issueFor) issue.start.mutate({ service: issueFor.service, hostname }); setIssueFor(null); }} />
      <InstallDialog item={installFor} onClose={() => setInstallFor(null)} />
      <SelfSignedServiceDialog item={selfFor} onClose={() => setSelfFor(null)} />
      <SniPreview open={sniOpen} onOpenChange={setSniOpen} />
      {issue.node}
    </div>
  );
}

function Wiring({ ok, unknown, label }: { ok: boolean; unknown?: boolean; label: string }) {
  const Icon = unknown ? CircleDashed : ok ? CircleCheck : ShieldAlert;
  return (
    <div className="flex items-center gap-2 text-sm">
      <Icon className={unknown ? 'size-4 text-fg-subtle' : ok ? 'size-4 text-success' : 'size-4 text-warning'} aria-hidden />
      <span>{label}</span>
      <span className="text-xs text-fg-subtle">{unknown ? t('belum diketahui', 'unknown') : ok ? t('siap', 'ready') : t('belum ada', 'missing')}</span>
    </div>
  );
}

function ServiceCard({ s, busy, onIssue, onInstall, onSelf, onDelete }: { s: ServiceItem; busy: boolean; onIssue: () => void; onInstall: () => void; onSelf: () => void; onDelete: () => void }) {
  const c = s.certificate;
  const Icon = s.service === 'mail' ? Mail : MonitorCog;
  const placeholder = !c;
  return (
    <Card>
      <CardHeader
        title={s.label}
        icon={Icon}
        description={<span className="font-mono">{s.hostname}</span>}
        actions={c ? <CertStatusBadge status={c.status} /> : <Badge tone="warning" dot>{t('Sertifikat sementara', 'Placeholder')}</Badge>}
      />
      <CardContent className="grid gap-4">
        {placeholder ? (
          <EmptyState compact icon={ShieldAlert} title={t('Belum ada sertifikat resmi', 'No real certificate yet')} description={t('Layanan memakai sertifikat sementara. Terbitkan sertifikat gratis agar klien tidak melihat peringatan.', 'The service uses a placeholder certificate. Issue a free certificate so clients do not see warnings.')} />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2"><KindBadge cert={c} /><ExpiryCell cert={c} /></div>
            <NamesList names={c.names} max={6} />
          </>
        )}
        {s.hostname !== s.configured_hostname && s.configured_hostname && (
          <Alert tone="info">{t(`Sertifikat dipasang untuk ${s.hostname}, sedangkan host terkonfigurasi ${s.configured_hostname}.`, `The certificate is for ${s.hostname}, while the configured host is ${s.configured_hostname}.`)}</Alert>
        )}
        {c?.last_error && <Alert tone="danger" title={t('Pembaruan terakhir gagal', 'Last renewal failed')}>{c.last_error}</Alert>}
        <KeyValueList dense items={[{ label: t('Folder', 'Directory'), value: s.directory, mono: true, copy: s.directory }]} />
        <div className="flex flex-wrap gap-2">
          <Button icon={Zap} loading={busy} onClick={onIssue}>{c ? t('Perbarui (AutoSSL)', 'Renew (AutoSSL)') : t('Terbitkan AutoSSL', 'Issue with AutoSSL')}</Button>
          <Button variant="outline" icon={FileUp} onClick={onInstall}>{t('Pasang sendiri', 'Install own')}</Button>
          <Button variant="outline" icon={ShieldAlert} onClick={onSelf}>Self-signed</Button>
          {c && <Button variant="danger-outline" icon={Trash2} onClick={onDelete}>{t('Hapus', 'Delete')}</Button>}
        </div>
      </CardContent>
    </Card>
  );
}

function IssueDialog({ item, onClose, onSubmit }: { item: ServiceItem | null; onClose: () => void; onSubmit: (hostname?: string) => void }) {
  const form = useForm({ hostname: '' }, { validate: (v) => ({ hostname: hostError(v.hostname) }) });
  return (
    <FormDialog
      open={item !== null}
      onOpenChange={(o) => { if (!o) { onClose(); form.reset(); } }}
      icon={Zap}
      title={t(`Terbitkan sertifikat ${item?.label ?? ''}`, `Issue ${item?.label ?? ''} certificate`)}
      description={t('Let\'s Encrypt/ZeroSSL memverifikasi lewat HTTP port 80, jadi DNS hostname harus sudah mengarah ke server ini.', "Let's Encrypt/ZeroSSL verifies over HTTP port 80, so the hostname's DNS must already point to this server.")}
      submitLabel={t('Terbitkan', 'Issue')}
      onSubmit={form.handleSubmit(async (v) => { onSubmit(v.hostname.trim() || undefined); form.reset(); })}
    >
      <FormField label="Hostname" hint={t(`Kosongkan untuk memakai ${item?.configured_hostname || 'hostname terkonfigurasi'}.`, `Leave empty to use ${item?.configured_hostname || 'the configured hostname'}.`)} error={form.errors.hostname} optional>
        <Input mono placeholder={item?.configured_hostname || 'panel.perusahaan.id'} {...form.bind('hostname')} />
      </FormField>
    </FormDialog>
  );
}

function InstallDialog({ item, onClose }: { item: ServiceItem | null; onClose: () => void }) {
  const [apiError, setApiError] = useState<string | null>(null);
  const form = useForm({ certificate: '', private_key: '', ca_bundle: '', hostname: '' }, {
    validate: (v) => ({
      certificate: !v.certificate.trim() && { id: 'Wajib diisi', en: 'Required' },
      private_key: !v.private_key.trim() && { id: 'Wajib diisi', en: 'Required' },
      hostname: hostError(v.hostname),
    }),
  });
  const install = useApiMutation<any, { warnings?: string[] }>({
    url: (b) => `${BASE}/services/${b.service}/install`,
    body: ({ service: _s, ...rest }) => rest,
    errorToast: false,
    invalidate: [`${BASE}/services`, `${BASE}/overview`],
    success: { id: 'Berhasil memasang sertifikat layanan', en: 'Service certificate installed' },
  });
  return (
    <FormDialog
      open={item !== null}
      onOpenChange={(o) => { if (!o) { onClose(); form.reset(); setApiError(null); } }}
      icon={FileUp}
      size="xl"
      title={t(`Pasang sertifikat ${item?.label ?? ''}`, `Install ${item?.label ?? ''} certificate`)}
      description={t('Tempel sertifikat, kunci privat, dan (opsional) rantai CA. Kunci harus cocok dengan sertifikat.', 'Paste the certificate, private key and (optionally) the CA chain. The key must match the certificate.')}
      submitLabel={t('Pasang sertifikat', 'Install certificate')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body: any = { service: item!.service, certificate: v.certificate.trim(), private_key: v.private_key.trim() };
        if (v.ca_bundle.trim()) body.ca_bundle = v.ca_bundle.trim();
        if (v.hostname.trim()) body.hostname = v.hostname.trim();
        setApiError(null);
        let res: { warnings?: string[] };
        try {
          res = await install.mutateAsync(body);
        } catch (e) {
          if (e instanceof ApiError && !Object.keys(e.fields ?? {}).length) { setApiError(errorMessage(e)); return; }
          throw e;
        }
        (res.warnings ?? []).forEach((w) => toast.warning(w));
        onClose();
        form.reset();
      })}
    >
      <div className="grid gap-4">
        {apiError && <Alert tone="danger" title={t('Sertifikat belum bisa dipasang', 'The certificate could not be installed')}>{apiError}</Alert>}
        <FormField label="Hostname" hint={t('Kosongkan untuk memakai hostname terkonfigurasi.', 'Leave empty to use the configured hostname.')} error={form.errors.hostname} optional>
          <Input mono placeholder={item?.configured_hostname} {...form.bind('hostname')} />
        </FormField>
        <PemField label={t('Sertifikat', 'Certificate')} value={form.values.certificate} onChange={(x) => form.setValue('certificate', x)} error={form.errors.certificate} required />
        <PemField label={t('Kunci privat', 'Private key')} placeholder="-----BEGIN PRIVATE KEY-----" value={form.values.private_key} onChange={(x) => form.setValue('private_key', x)} error={form.errors.private_key} required rows={5} hint={t('Tidak boleh terenkripsi (tanpa passphrase).', 'Must not be encrypted (no passphrase).')} />
        <PemField label={t('Rantai CA', 'CA bundle')} value={form.values.ca_bundle} onChange={(x) => form.setValue('ca_bundle', x)} error={form.errors.ca_bundle} optional rows={4} />
      </div>
    </FormDialog>
  );
}

function SelfSignedServiceDialog({ item, onClose }: { item: ServiceItem | null; onClose: () => void }) {
  const form = useForm({ hostname: '', days: 365 }, { validate: (v) => ({ hostname: hostError(v.hostname), days: (v.days < 1 || v.days > 3650) && { id: 'Isi 1 sampai 3650 hari', en: 'Enter 1 to 3650 days' } }) });
  const create = useApiMutation<any>({
    url: (b) => `${BASE}/services/${b.service}/selfsigned`,
    body: ({ service: _s, ...rest }) => rest,
    errorToast: false,
    invalidate: [`${BASE}/services`, `${BASE}/overview`],
    success: { id: 'Berhasil membuat sertifikat self-signed', en: 'Self-signed certificate created' },
  });
  return (
    <FormDialog
      open={item !== null}
      onOpenChange={(o) => { if (!o) { onClose(); form.reset(); } }}
      icon={ShieldAlert}
      title={t(`Self-signed untuk ${item?.label ?? ''}`, `Self-signed for ${item?.label ?? ''}`)}
      submitLabel={t('Buat sertifikat', 'Create certificate')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body: any = { service: item!.service, days: Number(v.days) };
        if (v.hostname.trim()) body.hostname = v.hostname.trim();
        await create.mutateAsync(body);
        onClose();
        form.reset();
      })}
    >
      <div className="grid gap-4">
        <Alert tone="warning" title={t('Cadangan sementara', 'Temporary fallback')}>{t('Klien email dan browser akan memperingatkan pengguna. Pakai hanya sampai sertifikat resmi terbit.', 'Mail clients and browsers will warn users. Use only until a real certificate is issued.')}</Alert>
        <FormField label="Hostname" error={form.errors.hostname} optional><Input mono placeholder={item?.configured_hostname} {...form.bind('hostname')} /></FormField>
        <FormField label={t('Masa berlaku', 'Validity')} error={form.errors.days}><Input type="number" min={1} max={3650} suffix={t('hari', 'days')} {...form.bind('days')} /></FormField>
      </div>
    </FormDialog>
  );
}

function SniPreview({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const q = useApi<{ hosts: number | string[]; dovecot_conf: string; postfix_sni_map: string }>(open ? `${BASE}/services/sni-preview` : null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="xl" title={t('Pratinjau SNI email', 'Mail SNI preview')} description={t('Teks yang akan ditulis ke Dovecot dan Postfix saat Anda menekan "Terapkan ke server".', 'The text that will be written to Dovecot and Postfix when you press "Apply to server".')}>
      {q.isLoading && <Skeleton className="h-40 w-full" />}
      {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      {q.data && (
        <div className="grid gap-4">
          {Array.isArray(q.data.hosts) ? (
            <NamesList names={q.data.hosts} max={30} />
          ) : (
            <p className="text-sm text-fg-muted">{t(`${q.data.hosts} host email memakai SNI.`, `${q.data.hosts} mail host(s) use SNI.`)}</p>
          )}
          <CodeBlock title="Dovecot" code={q.data.dovecot_conf || '-'} maxHeight="240px" />
          <CodeBlock title="Postfix sni_map" code={q.data.postfix_sni_map || '-'} maxHeight="200px" />
        </div>
      )}
    </Dialog>
  );
}
