import { AlertTriangle, CheckCircle2, Info, Loader2, ShieldCheck, ShieldOff, XCircle } from 'lucide-react';
import { Alert, Badge, Button, KeyValueList } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import type { Probe } from '../api';

export function isServed(p: Probe) {
  return p.served && p.dns.points_here !== false;
}

export function ServedBadge({ probe }: { probe: Probe }) {
  if (isServed(probe)) return <Badge tone="success" icon={CheckCircle2}>{t('Tersaji', 'Served')}</Badge>;
  return <Badge tone={probe.state === 'error' ? 'danger' : 'warning'} icon={probe.state === 'error' ? XCircle : AlertTriangle}>{t('Belum tersaji', 'Not served')}</Badge>;
}

const STATE_TEXT: Record<Probe['state'], [string, string]> = {
  ok: ['Website menjawab dengan normal', 'The website answers normally'],
  redirect: ['Pengunjung dialihkan ke alamat lain', 'Visitors are redirected to another address'],
  maintenance: ['Mode perawatan aktif (pengunjung melihat halaman perawatan)', 'Maintenance mode is on (visitors see the maintenance page)'],
  suspended: ['Akun ditangguhkan', 'The account is suspended'],
  error: ['Website tidak menjawab dengan benar', 'The website is not answering properly'],
};

/** Panel with the result of POST /domains/:id/check. */
export function CheckResult({ probe, onRecheck, checking }: { probe: Probe | null | undefined; onRecheck: () => void; checking: boolean }) {
  if (!probe) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-fg-muted">{t('Cek apakah domain ini sudah mengarah ke server dan website-nya bisa dibuka.', 'Check that this domain points to the server and the website opens.')}</p>
        <Button variant="outline" icon={ShieldCheck} loading={checking} onClick={onRecheck}>{t('Cek sekarang', 'Check now')}</Button>
      </div>
    );
  }
  const [id, en] = STATE_TEXT[probe.state];
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <ServedBadge probe={probe} />
        <span className="text-sm text-fg-muted">{t(id, en)}</span>
        <span className="ml-auto flex items-center gap-2 text-xs text-fg-subtle">
          {checking && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
          {formatDateTime(probe.checked_at)}
          <Button size="xs" variant="outline" loading={checking} onClick={onRecheck}>{t('Cek ulang', 'Check again')}</Button>
        </span>
      </div>
      {probe.simulated && (
        <Alert tone="neutral" icon={Info}>{t('Mode simulasi: hasil ini dihitung dari aturan server, bukan dari permintaan jaringan sungguhan.', 'Simulation mode: this result is computed from the server rules, not from a real network request.')}</Alert>
      )}
      {probe.issues.map((i, idx) => (
        <Alert key={idx} tone={i.level === 'error' ? 'danger' : i.level === 'warning' ? 'warning' : 'info'}>{i.message}</Alert>
      ))}
      <KeyValueList
        columns={2}
        dense
        items={[
          { label: 'DNS', value: probe.dns.error ? probe.dns.error : probe.dns.ips.length ? probe.dns.ips.join(', ') : t('Belum ada', 'None'), mono: true,
            hint: probe.dns.points_here === false ? t(`Seharusnya ${probe.dns.expected.join(', ')}`, `Should be ${probe.dns.expected.join(', ')}`) : undefined },
          { label: 'HTTP', value: probe.http ? (probe.http.error ?? `${probe.http.status ?? '-'}${probe.http.location ? ` → ${probe.http.location}` : ''}${probe.http.time_ms != null ? ` · ${probe.http.time_ms} ms` : ''}`) : '-', mono: true },
          { label: 'HTTPS', value: probe.https ? (probe.https.error ?? `${probe.https.status ?? '-'}${probe.https.location ? ` → ${probe.https.location}` : ''}${probe.https.time_ms != null ? ` · ${probe.https.time_ms} ms` : ''}`) : t('Belum ada SSL', 'No SSL yet'), mono: true },
          { label: t('Sertifikat', 'Certificate'),
            value: probe.https?.cert ? (
              <span className="inline-flex flex-wrap items-center gap-1.5">
                {probe.https.cert.trusted ? <ShieldCheck className="size-4 text-success" aria-hidden /> : <ShieldOff className="size-4 text-danger" aria-hidden />}
                {probe.https.cert.issuer ?? '-'}{probe.https.cert.valid_to ? ` · ${t('sampai', 'until')} ${formatDateTime(probe.https.cert.valid_to)}` : ''}
              </span>
            ) : '-' },
        ]}
      />
    </div>
  );
}
