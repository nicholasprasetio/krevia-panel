import { Hammer, Server } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, confirm, ErrorState, FormField, Input, JobProgressDialog, PageHeader, PageLoader, Section, SectionStack, SaveBar } from '@/components/ui';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { t } from '@/lib/i18n';
import { useForm } from '@/lib/useForm';
import { checkDomain, checkIp, checkRange, type GlueHint } from '../api';

interface Settings {
  default_ttl: number;
  ns1: string;
  ns2: string;
  ns1_ip: string;
  ns2_ip: string;
  server_ip: string;
  hostname: string;
  max_records_per_zone: number;
  ddns_max_per_account: number;
  ddns_ttl: number;
  rebuild_pending: boolean;
  glue: GlueHint[];
  defaults: { max_records_per_zone: number; ddns_max_per_account: number; ddns_ttl: number };
}

/** Admin (super admin): nameservers, glue hints, DNS defaults, rebuild job. */
export default function AdminNameservers() {
  const { data, isLoading, error, refetch } = useApi<Settings>('/api/admin/dns/settings');
  if (isLoading) return <PageLoader />;
  if (error || !data) return <ErrorState error={error} onRetry={refetch} />;
  return <SettingsForm s={data} />;
}

const num = (v: unknown) => Number(v);

function SettingsForm({ s }: { s: Settings }) {
  const init = {
    ns1: s.ns1,
    ns2: s.ns2,
    ns1_ip: s.ns1_ip ?? '',
    ns2_ip: s.ns2_ip ?? '',
    default_ttl: s.default_ttl,
    max_records_per_zone: s.max_records_per_zone,
    ddns_max_per_account: s.ddns_max_per_account,
    ddns_ttl: s.ddns_ttl,
  };
  const form = useForm(init, {
    validate: (v) => ({
      ns1: checkDomain(String(v.ns1)),
      ns2: checkDomain(String(v.ns2)) ?? (String(v.ns2).trim().toLowerCase() === String(v.ns1).trim().toLowerCase() ? t('ns2 harus berbeda dari ns1', 'ns2 must differ from ns1') : undefined),
      ns1_ip: checkIp(String(v.ns1_ip)),
      ns2_ip: checkIp(String(v.ns2_ip)),
      default_ttl: checkRange(v.default_ttl, 60, 604800),
      max_records_per_zone: checkRange(v.max_records_per_zone, 0, 100000),
      ddns_max_per_account: checkRange(v.ddns_max_per_account, 0, 1000),
      ddns_ttl: checkRange(v.ddns_ttl, 30, 86400),
    }),
  });
  const [warnings, setWarnings] = useState<string[]>([]);
  const [jobId, setJobId] = useState<number | null>(null);
  const save = useApiMutation<any, Settings & { warnings?: string[] }>({
    method: 'PUT',
    url: '/api/admin/dns/settings',
    invalidate: ['/api/admin/dns'],
    errorToast: false,
    success: { id: 'Berhasil menyimpan pengaturan DNS', en: 'DNS settings saved' },
  });
  const glue = useApiMutation<{}, { created: string[] }>({
    url: '/api/admin/dns/nameservers/glue',
    invalidate: ['/api/admin/dns/settings', '/api/admin/dns/zones'],
    success: (r) => ({ id: r.created.length ? `Berhasil membuat ${r.created.length} record glue` : 'Semua record glue sudah ada', en: r.created.length ? `Created ${r.created.length} glue records` : 'All glue records already exist' }),
  });
  const rebuild = useApiMutation<{}, { job: { id: number } }>({ url: '/api/admin/dns/rebuild', onSuccess: (r) => setJobId(r.job.id) });

  const nsChanged = form.values.ns1 !== s.ns1 || form.values.ns2 !== s.ns2;

  async function startRebuild() {
    await confirm({
      title: t('Perbarui semua zona sekarang?', 'Rebuild all zones now?'),
      description: t(
        'Record NS di setiap zona yang masih memakai nameserver lama diganti ke nameserver baru, lalu semua file zona dibuat ulang dan diperiksa. Zona yang gagal dikembalikan ke kondisi semula. Prosesnya berjalan di latar belakang.',
        'Apex NS records still naming a replaced nameserver are swapped to the new ones, then every zone file is regenerated and validated. A zone that fails is restored. It runs in the background.',
      ),
      confirmLabel: t('Mulai pembaruan', 'Start rebuild'),
      onConfirm: () => rebuild.mutateAsync({}),
    });
  }

  return (
    <div className="grid min-w-0 grid-cols-1 gap-6 pb-24">
      <PageHeader icon={Server} title={t('Nameserver & Pengaturan DNS', 'Nameservers & DNS Settings')} description={t('Nama nameserver Anda, batas bawaan, dan petunjuk glue record untuk registrar.', 'Your nameserver names, default limits and glue record hints for the registrar.')} />
      {s.rebuild_pending && (
        <Alert
          tone="warning"
          title={t('Zona lama belum memakai nameserver baru', 'Existing zones still use the old nameservers')}
          action={
            <Button size="sm" icon={Hammer} loading={rebuild.isPending} onClick={startRebuild}>
              {t('Perbarui semua zona', 'Rebuild all zones')}
            </Button>
          }
        >
          {t('Nameserver sudah diganti. Jalankan pembaruan agar record NS di semua zona ikut berubah.', 'The nameservers were changed. Run the rebuild so the NS records in all zones follow.')}
        </Alert>
      )}
      {warnings.length > 0 && (
        <Alert tone="warning" onDismiss={() => setWarnings([])}>
          <ul className="list-disc pl-5">
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </Alert>
      )}
      <SectionStack>
        <Section title={t('Nameserver', 'Nameservers')} description={t('Nama yang diberikan ke pelanggan untuk diatur di registrar domain mereka.', 'The names customers set at their domain registrar.')}>
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <FormField label="ns1" error={form.errors.ns1} required>
              <Input mono placeholder="ns1.contoh.com" {...form.bind('ns1')} />
            </FormField>
            <FormField label={t('IP ns1', 'ns1 IP')} hint={t('Kosong = IP server ini', 'Empty = this server’s IP')} error={form.errors.ns1_ip}>
              <Input mono placeholder={s.server_ip} {...form.bind('ns1_ip')} />
            </FormField>
            <FormField label="ns2" error={form.errors.ns2} required>
              <Input mono placeholder="ns2.contoh.com" {...form.bind('ns2')} />
            </FormField>
            <FormField label={t('IP ns2', 'ns2 IP')} hint={t('Isi IP server kedua jika ada', 'Fill in the second server’s IP if you have one')} error={form.errors.ns2_ip}>
              <Input mono placeholder={s.server_ip} {...form.bind('ns2_ip')} />
            </FormField>
          </div>
          {nsChanged && <p className="text-sm text-warning">{t('Setelah menyimpan, jalankan “Perbarui semua zona” agar zona lama ikut berganti.', 'After saving, run “Rebuild all zones” so existing zones follow.')}</p>}
        </Section>
        <Section title={t('Bawaan & batas', 'Defaults & limits')} description={t('0 berarti tak terbatas untuk batas jumlah.', '0 means unlimited for counts.')}>
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <FormField label={t('TTL bawaan', 'Default TTL')} hint={t('Detik; hanya untuk zona/record baru', 'Seconds; new zones/records only')} error={form.errors.default_ttl}>
              <Input type="number" min={60} max={604800} {...form.bind('default_ttl')} />
            </FormField>
            <FormField label={t('Maks. record per zona', 'Max records per zone')} error={form.errors.max_records_per_zone}>
              <Input type="number" min={0} {...form.bind('max_records_per_zone')} />
            </FormField>
            <FormField label={t('Maks. host Dynamic DNS per akun', 'Max Dynamic DNS hosts per account')} error={form.errors.ddns_max_per_account}>
              <Input type="number" min={0} max={1000} {...form.bind('ddns_max_per_account')} />
            </FormField>
            <FormField label={t('TTL Dynamic DNS', 'Dynamic DNS TTL')} hint={t('30–86400 detik', '30–86400 seconds')} error={form.errors.ddns_ttl}>
              <Input type="number" min={30} max={86400} {...form.bind('ddns_ttl')} />
            </FormField>
          </div>
        </Section>
      </SectionStack>

      <Card>
        <CardHeader
          title={t('Glue record & registrar', 'Glue records & registrar')}
          description={t('Jika nameserver berada di domain yang dihosting di sini, registrar domain induk perlu “child nameserver”.', 'If a nameserver lives in a domain hosted here, the parent domain’s registrar needs a “child nameserver”.')}
          actions={
            <Button variant="outline" loading={glue.isPending} onClick={() => glue.mutate({})}>
              {t('Buat record glue yang kurang', 'Create missing glue records')}
            </Button>
          }
        />
        <CardContent className="grid gap-3">
          {s.glue.map((g) => (
            <div key={g.role} className="grid gap-1 rounded-lg border border-line p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-medium">{g.nameserver}</span>
                <Badge outline className="font-mono">
                  {g.ip}
                </Badge>
                {g.hosted_zone && (
                  <Badge tone={g.has_record ? 'success' : 'warning'} dot>
                    {g.has_record ? t('Record A ada', 'A record present') : t('Record A belum ada', 'A record missing')}
                  </Badge>
                )}
                {g.needs_registrar_glue && <Badge tone="warning">{t('Perlu glue di registrar', 'Registrar glue needed')}</Badge>}
              </div>
              <p className="text-sm text-fg-muted">{g.hint}</p>
            </div>
          ))}
        </CardContent>
      </Card>

      {!s.rebuild_pending && (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-4">
            <div className="grid min-w-0 flex-1 gap-1">
              <h2 className="text-base font-semibold text-fg">{t('Bangun ulang semua zona', 'Rebuild all zones')}</h2>
              <p className="text-sm text-fg-muted">{t('Membuat ulang semua file zona dan daftar zona, lalu memeriksanya. Aman dijalankan kapan saja.', 'Regenerates every zone file and the zone list, then validates them. Safe to run any time.')}</p>
            </div>
            <Button variant="outline" icon={Hammer} loading={rebuild.isPending} onClick={startRebuild}>
              {t('Bangun ulang', 'Rebuild')}
            </Button>
          </CardContent>
        </Card>
      )}

      <SaveBar
        dirty={form.dirty}
        saving={form.submitting}
        onReset={() => form.reset()}
        onSave={form.handleSubmit(async (v) => {
          const res = await save.mutateAsync({ ns1: v.ns1.trim(), ns2: v.ns2.trim(), ns1_ip: v.ns1_ip.trim(), ns2_ip: v.ns2_ip.trim(), default_ttl: num(v.default_ttl), max_records_per_zone: num(v.max_records_per_zone), ddns_max_per_account: num(v.ddns_max_per_account), ddns_ttl: num(v.ddns_ttl) });
          setWarnings(res.warnings ?? []);
          form.reset({ ...v });
        })}
      />
      <JobProgressDialog
        jobId={jobId}
        onClose={() => setJobId(null)}
        title={t('Membangun ulang zona', 'Rebuilding zones')}
        successMessage={t('Semua zona berhasil diperbarui', 'All zones rebuilt successfully')}
        onDone={() => invalidate('/api/admin/dns')}
      />
    </div>
  );
}
