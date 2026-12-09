import { KeyRound, ShieldCheck } from 'lucide-react';
import { useEffect } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, CodeBlock, confirm, CopyButton, ErrorState, Skeleton } from '@/components/ui';
import { t } from '@/lib/i18n';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { dnssecLabel, type DnsZone, type DnssecInfo } from '../api';

const DIGEST: Record<number, string> = { 1: 'SHA-1', 2: 'SHA-256', 4: 'SHA-384' };

/** DNSSEC: customers see the DS record to paste at their registrar; staff can switch it on/off. */
export default function DnssecPanel({ zone, base, staff }: { zone: DnsZone; base: string; staff: boolean }) {
  const url = `${base}/zones/${zone.id}/dnssec`;
  const { data, isLoading, error, refetch } = useApi<DnssecInfo>(url, {
    refetchInterval: (q: any) => (q.state?.data?.state === 'pending' ? 3000 : false),
  });
  useEffect(() => {
    // keep the zone list badge in sync when the state changes
    if (data) invalidate(`${base}/zones`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.state]);

  const toggle = useApiMutation<{ enabled: boolean; remove_now?: boolean }, { changed: boolean; warnings: string[] }>({
    method: 'PUT',
    url,
    invalidate: [url, `${base}/zones`],
    success: (_r, v) => (v.enabled ? { id: 'Berhasil mengaktifkan DNSSEC', en: 'DNSSEC enabled' } : v.remove_now ? { id: 'Berhasil mematikan DNSSEC', en: 'DNSSEC turned off' } : { id: 'DNSSEC mulai dimatikan', en: 'DNSSEC is being turned off' }),
  });

  if (isLoading) return <Skeleton className="h-48" />;
  if (error || !data) return <ErrorState error={error} onRetry={refetch} />;

  const state = data.state;

  async function enable() {
    await confirm({
      title: t(`Aktifkan DNSSEC untuk ${zone.name}?`, `Enable DNSSEC for ${zone.name}?`),
      description: t(
        'Zona akan ditandatangani otomatis. Setelah itu DS record harus dipasang di registrar domain; sebelum dipasang, DNSSEC belum melindungi apa pun, tetapi jangan matikan sebelum DS dicabut.',
        'The zone is signed automatically. Afterwards the DS record must be published at the domain registrar. Do not turn it off before the DS is removed.',
      ),
      confirmLabel: t('Aktifkan', 'Enable'),
      onConfirm: () => toggle.mutateAsync({ enabled: true }),
    });
  }
  async function disable() {
    await confirm({
      title: t(`Matikan DNSSEC untuk ${zone.name}?`, `Turn off DNSSEC for ${zone.name}?`),
      description: t(
        'Hapus dulu DS record di registrar. Panel akan menyiapkan fase “unsigning” dan Anda baru bisa mematikan sepenuhnya setelah minimal 24 jam. Jika DS masih ada saat zona tak bertanda tangan, domain bisa tidak terjangkau.',
        'Remove the DS record at the registrar first. The panel enters an “unsigning” phase and you can finish after at least 24 hours. If the DS stays while the zone is unsigned, the domain can become unreachable.',
      ),
      danger: true,
      confirmLabel: t('Mulai matikan', 'Start turning off'),
      onConfirm: () => toggle.mutateAsync({ enabled: false }),
    });
  }
  async function removeNow() {
    await confirm({
      title: t('Matikan sekarang?', 'Turn off right now?'),
      description: t('Hanya lakukan jika DS record sudah dicabut dari registrar lebih dari 24 jam lalu.', 'Only do this if the DS record was removed from the registrar more than 24 hours ago.'),
      danger: true,
      typeToConfirm: zone.name,
      confirmLabel: t('Matikan sekarang', 'Turn off now'),
      onConfirm: () => toggle.mutateAsync({ enabled: false, remove_now: true }),
    });
  }

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader
          icon={ShieldCheck}
          title={
            <span className="flex flex-wrap items-center gap-2">
              DNSSEC
              <Badge tone={state === 'active' ? 'success' : state === 'off' ? 'neutral' : 'warning'} dot>
                {dnssecLabel(state)}
              </Badge>
            </span>
          }
          description={t('Tanda tangan digital yang mencegah jawaban DNS dipalsukan. Opsional, tetapi menambah keamanan.', 'A digital signature that stops DNS answers from being forged. Optional, but adds safety.')}
          actions={
            staff ? (
              state === 'off' ? (
                <Button icon={ShieldCheck} loading={toggle.isPending} onClick={enable}>
                  {t('Aktifkan DNSSEC', 'Enable DNSSEC')}
                </Button>
              ) : state === 'unsigning' ? (
                <Button variant="danger" loading={toggle.isPending} onClick={removeNow}>
                  {t('Selesaikan sekarang', 'Finish now')}
                </Button>
              ) : (
                <Button variant="danger-outline" loading={toggle.isPending} onClick={disable}>
                  {t('Matikan', 'Turn off')}
                </Button>
              )
            ) : undefined
          }
        />
        <CardContent className="grid gap-4">
          {state === 'off' && (
            <p className="text-sm text-fg-muted">
              {staff ? t('DNSSEC belum aktif untuk zona ini.', 'DNSSEC is not active for this zone.') : t('DNSSEC belum aktif untuk domain ini. Hubungi penyedia hosting jika Anda ingin mengaktifkannya.', 'DNSSEC is not active for this domain. Contact your host if you want it enabled.')}
            </p>
          )}
          {state === 'pending' && <Alert tone="info">{t('Kunci sedang dibuat, halaman ini memperbarui diri otomatis…', 'Keys are being generated; this page refreshes by itself…')}</Alert>}
          {state === 'unsigning' && (
            <Alert tone="warning" title={t('Menunggu DS dicabut', 'Waiting for DS removal')}>
              {t('Cabut DS record di registrar, tunggu minimal 24 jam, lalu pilih “Selesaikan sekarang”.', 'Remove the DS record at your registrar, wait at least 24 hours, then choose “Finish now”.')}
            </Alert>
          )}
          {data.ds.length > 0 && (
            <div className="grid gap-3">
              <div>
                <h3 className="text-sm font-semibold text-fg">{t('DS record untuk registrar', 'DS record for your registrar')}</h3>
                <p className="text-sm text-fg-muted">{data.instructions || t('Salin nilai ini ke pengaturan DNSSEC di registrar domain Anda (tempat Anda membeli domain).', 'Copy these values into the DNSSEC settings at your domain registrar (where you bought the domain).')}</p>
              </div>
              {data.ds.map((d) => (
                <div key={`${d.key_tag}-${d.digest_type}`} className="grid gap-3 rounded-lg border border-line p-3">
                  <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                    <div>
                      <dt className="text-xs text-fg-subtle">Key tag</dt>
                      <dd className="font-mono">{d.key_tag}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-fg-subtle">{t('Algoritma', 'Algorithm')}</dt>
                      <dd className="font-mono">{String(d.algorithm)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-fg-subtle">Digest type</dt>
                      <dd className="font-mono">
                        {d.digest_type} ({DIGEST[d.digest_type] ?? '?'})
                      </dd>
                    </div>
                    <div className="col-span-2 sm:col-span-4">
                      <dt className="flex items-center gap-2 text-xs text-fg-subtle">
                        Digest <CopyButton value={d.digest} />
                      </dt>
                      <dd className="break-all font-mono text-xs">{d.digest}</dd>
                    </div>
                  </dl>
                  <CodeBlock code={d.record} title={t('Format lengkap', 'Full record')} wrap />
                </div>
              ))}
            </div>
          )}
          {data.keys.length > 0 && (
            <details className="rounded-lg border border-line p-3 text-sm">
              <summary className="cursor-pointer font-medium text-fg">
                <KeyRound className="mr-1 inline size-4" aria-hidden />
                {t(`Kunci publik (${data.keys.length})`, `Public keys (${data.keys.length})`)}
              </summary>
              <div className="mt-3 grid gap-3">
                {data.keys.map((k) => (
                  <div key={k.key_tag} className="grid gap-1">
                    <span className="text-xs text-fg-subtle">
                      key tag {k.key_tag} · flags {k.flags} · protocol {k.protocol} · algo {String(k.algorithm)}
                    </span>
                    <code className="break-all font-mono text-xs text-fg-muted">{k.public_key}</code>
                  </div>
                ))}
              </div>
            </details>
          )}
          {staff && data.bind_status && <CodeBlock code={data.bind_status} title={t('Status BIND (rndc dnssec -status)', 'BIND status (rndc dnssec -status)')} maxHeight="12rem" />}
        </CardContent>
      </Card>
    </div>
  );
}

