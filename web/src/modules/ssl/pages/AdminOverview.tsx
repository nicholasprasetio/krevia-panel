import { AlertTriangle, CircleCheck, FileBadge, FlaskConical, History, ServerCog, ShieldAlert, ShieldCheck, ShieldOff, Timer, Users, Zap } from 'lucide-react';
import { Link } from 'react-router';
import { Alert, Button, Card, CardContent, CardHeader, ErrorState, PageHeader, StatCard } from '@/components/ui';
import { formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath, hasPage } from '@/lib/modules';
import { can } from '@/lib/auth';
import { useApi } from '@/lib/query';
import { useSslJob } from '../components/JobRunner';

interface Overview {
  counts: Record<'total' | 'valid' | 'expiring' | 'expired' | 'selfsigned' | 'autossl' | 'custom' | 'simulated' | 'sites_without_certificate' | 'failed_last_7_days', number>;
  autossl: { enabled: boolean; provider: string; provider_label: string; acme_sh_installed: boolean; last_run_at: string | null; last_run_summary: any };
}

export default function AdminOverview() {
  const q = useApi<Overview>('/api/admin/ssl/overview');
  const run = useSslJob({
    url: '/api/admin/ssl/autossl/run',
    title: t('Menjalankan AutoSSL', 'Running AutoSSL'),
    successMessage: t('AutoSSL selesai', 'AutoSSL finished'),
    refresh: ['/api/admin/ssl'],
  });
  const d = q.data;
  const c = d?.counts;
  const lastSummary = d?.autossl.last_run_summary;

  const links = [
    { to: 'ssl/certificates', icon: FileBadge, title: t('Semua sertifikat', 'All certificates'), desc: t('Cari, perbarui atau hapus sertifikat pelanggan.', 'Search, renew or delete customer certificates.') },
    { to: 'ssl/accounts', icon: Users, title: t('AutoSSL per akun', 'AutoSSL per account'), desc: t('Nyalakan atau matikan AutoSSL untuk akun tertentu.', 'Turn AutoSSL on or off for specific accounts.') },
    { to: 'ssl/history', icon: History, title: t('Riwayat penerbitan', 'Issuance history'), desc: t('Lihat hasil dan penyebab kegagalan.', 'See outcomes and failure causes.') },
    { to: 'ssl/settings', icon: ServerCog, title: t('Pengaturan AutoSSL', 'AutoSSL settings'), desc: t('Penyedia, jendela perpanjangan, notifikasi.', 'Provider, renewal window, notifications.'), superOnly: true },
    { to: 'ssl/services', icon: ShieldCheck, title: t('Sertifikat layanan', 'Service certificates'), desc: t('Sertifikat panel, email (Postfix/Dovecot).', 'Panel and mail (Postfix/Dovecot) certificates.'), superOnly: true },
  ].filter((l) => hasPage('admin', l.to));

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={ShieldCheck}
        title={t('SSL/TLS', 'SSL/TLS')}
        description={t('Pantau sertifikat seluruh pelanggan: yang aktif, hampir habis, dan yang gagal diperbarui.', 'Monitor every customer certificate: valid, nearly expired, and failed renewals.')}
        actions={
          can('ssl.manage') && (
            <Button icon={Zap} loading={run.running} disabled={d && !d.autossl.enabled} onClick={() => run.start.mutate({})}>
              {t('Jalankan AutoSSL', 'Run AutoSSL')}
            </Button>
          )
        }
      />
      {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      {d && !d.autossl.enabled && (
        <Alert tone="warning" title={t('AutoSSL dimatikan secara global', 'AutoSSL is disabled globally')} action={hasPage('admin', 'ssl/settings') ? <Button size="sm" variant="outline" to={adminPath('ssl/settings')}>{t('Buka pengaturan', 'Open settings')}</Button> : undefined}>
          {t('Sertifikat baru tidak diterbitkan dan yang ada tidak diperpanjang otomatis.', 'New certificates are not issued and existing ones are not renewed automatically.')}
        </Alert>
      )}
      {c && c.failed_last_7_days > 0 && (
        <Alert tone="danger" title={t(`${c.failed_last_7_days} kegagalan dalam 7 hari terakhir`, `${c.failed_last_7_days} failures in the last 7 days`)} action={hasPage('admin', 'ssl/history') ? <Button size="sm" variant="outline" to={adminPath('ssl/history')}>{t('Lihat riwayat', 'View history')}</Button> : undefined}>
          {t('Penyebab paling umum: DNS domain belum mengarah ke server ini.', 'The most common cause: the domain DNS does not point to this server yet.')}
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard loading={!c} label={t('Sertifikat aktif', 'Valid certificates')} value={c?.valid ?? 0} icon={ShieldCheck} tone="success" hint={t(`dari ${c?.total ?? 0} total`, `of ${c?.total ?? 0} total`)} to={adminPath('ssl/certificates')} />
        <StatCard loading={!c} label={t('Segera berakhir', 'Expiring soon')} value={c?.expiring ?? 0} icon={Timer} tone="warning" />
        <StatCard loading={!c} label={t('Kedaluwarsa', 'Expired')} value={c?.expired ?? 0} icon={ShieldAlert} tone="danger" />
        <StatCard loading={!c} label={t('Situs tanpa SSL', 'Sites without SSL')} value={c?.sites_without_certificate ?? 0} icon={ShieldOff} tone="info" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard loading={!c} label="AutoSSL" value={c?.autossl ?? 0} icon={Zap} tone="primary" />
        <StatCard loading={!c} label={t('Sertifikat kustom', 'Custom certificates')} value={c?.custom ?? 0} icon={FileBadge} tone="neutral" />
        <StatCard loading={!c} label="Self-signed" value={c?.selfsigned ?? 0} icon={AlertTriangle} tone="warning" />
        <StatCard loading={!c} label={t('Simulasi', 'Simulated')} value={c?.simulated ?? 0} icon={FlaskConical} tone="neutral" />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <CardHeader title={t('Status AutoSSL', 'AutoSSL status')} icon={CircleCheck} />
          <CardContent className="grid gap-3 text-sm">
            <Row label={t('Penyedia', 'Provider')} value={d?.autossl.provider_label ?? '-'} />
            <Row label="acme.sh" value={d ? (d.autossl.acme_sh_installed ? t('Terpasang', 'Installed') : t('Tidak ditemukan', 'Not found')) : '-'} />
            <Row label={t('Terakhir berjalan', 'Last run')} value={d?.autossl.last_run_at ? formatRelative(d.autossl.last_run_at) : t('Belum pernah', 'Never')} />
            {lastSummary && typeof lastSummary === 'object' && (
              <Row label={t('Hasil', 'Result')} value={t(`${lastSummary.issued ?? 0} terbit, ${lastSummary.renewed ?? 0} diperbarui, ${lastSummary.failed ?? 0} gagal`, `${lastSummary.issued ?? 0} issued, ${lastSummary.renewed ?? 0} renewed, ${lastSummary.failed ?? 0} failed`)} />
            )}
            <p className="text-xs text-fg-subtle">{t('Siklus harian berjalan otomatis; tombol di atas menjalankannya sekarang.', 'The daily cycle runs automatically; the button above runs it now.')}</p>
          </CardContent>
        </Card>
        <div className="grid gap-4 sm:grid-cols-2 lg:col-span-2">
          {links.map((l) => (
            <Link key={l.to} to={adminPath(l.to)} className="kp-focus block rounded-xl">
              <Card interactive className="h-full p-4">
                <div className="flex items-start gap-3">
                  <l.icon className="mt-0.5 size-5 text-primary-text" aria-hidden />
                  <div>
                    <p className="font-semibold">{l.title}</p>
                    <p className="text-sm text-fg-muted">{l.desc}</p>
                  </div>
                </div>
              </Card>
            </Link>
          ))}
        </div>
      </div>
      {run.node}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="text-fg-muted">{label}</span>
      <span className="text-right font-medium">{value}</span>
    </div>
  );
}
