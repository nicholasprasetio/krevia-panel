import { RefreshCw, Route as RouteIcon } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, confirm, Dialog, EmptyState, ErrorState, FormField, PageHeader, Select, Skeleton } from '@/components/ui';
import { formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { api, errorMessage } from '@/lib/api';
import { toast } from 'sonner';
import { useApi, useApiMutation } from '@/lib/query';
import { routingLabel, useEmailBase, type Routing as R, type RoutingDetect, type RoutingMode } from '../api';

const HELP: Record<RoutingMode, { id: string; en: string }> = {
  auto: { id: 'Panel membaca pengaturan MX domain dan memilih sendiri. Dicek ulang tiap 15 menit.', en: 'The panel reads the domain MX records and decides. Re-checked every 15 minutes.' },
  local: { id: 'Email domain ini diterima dan disimpan di server ini.', en: 'Mail for this domain is received and stored on this server.' },
  remote: { id: 'Email domain ini dikelola di tempat lain (mis. Google Workspace). Kotak surat di sini tidak menerima email.', en: 'Mail for this domain is hosted elsewhere (e.g. Google Workspace). Mailboxes here receive nothing.' },
  backup: { id: 'Server ini jadi cadangan: email ditampung sementara lalu diteruskan ke server utama.', en: 'This server is a backup: mail is queued and relayed to the main server.' },
};

const tone = (e: string) => (e === 'local' ? 'success' : e === 'backup' ? 'info' : 'warning') as 'success' | 'info' | 'warning';

export default function Routing() {
  const { base } = useEmailBase();
  const q = useApi<{ items: R[] }>(`${base}/routing`);
  const [detect, setDetect] = useState<RoutingDetect | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const set = useApiMutation<{ row: R; routing: RoutingMode }>({
    method: 'PUT',
    url: (v) => `${base}/routing/${v.row.domain_id}`,
    body: (v) => ({ routing: v.routing }),
    invalidate: [base],
    success: { id: 'Berhasil menyimpan perutean email', en: 'Email routing saved' },
  });
  const change = async (row: R, routing: RoutingMode) => {
    if (routing === row.routing) return;
    if (routing === 'remote' && row.mailboxes > 0) {
      const ok = await confirm({
        title: t(`Pindahkan email ${row.domain} ke server lain?`, `Move ${row.domain} mail to another server?`),
        description: t(`${row.mailboxes} kotak surat di sini berhenti menerima email baru. Email lama tetap tersimpan.`, `${row.mailboxes} mailbox(es) here will stop receiving new mail. Existing mail stays stored.`),
        danger: true, confirmLabel: t('Ya, pindahkan', 'Yes, move it'),
      });
      if (!ok) return;
    }
    await set.mutateAsync({ row, routing });
  };
  const runDetect = async (row: R) => {
    setBusy(row.domain_id);
    try {
      const res = await api<RoutingDetect>(`${base}/routing/${row.domain_id}/detect`, { method: 'POST', body: {} });
      setDetect(res);
      await q.refetch();
    } finally { setBusy(null); }
  };

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={RouteIcon}
        title={t('Perutean Email', 'Email Routing')}
        description={t('Pilih di mana email setiap domain Anda diterima: di server ini, di layanan lain, atau sebagai cadangan.', 'Choose where each domain receives mail: on this server, at another provider, or as a backup.')}
      />
      <Alert tone="info">{t('Biarkan "Otomatis" kecuali Anda tahu pasti. Perutean mengikuti record MX di DNS domain Anda.', 'Leave it on "Automatic" unless you are sure. Routing follows the MX records in your domain DNS.')}</Alert>
      {q.isLoading ? (
        <div className="grid gap-4"><Skeleton className="h-32 w-full" /><Skeleton className="h-32 w-full" /></div>
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data?.items.length ? (
        <EmptyState icon={RouteIcon} title={t('Belum ada domain', 'No domains yet')} description={t('Tambahkan domain untuk mengatur perutean email.', 'Add a domain to configure email routing.')} />
      ) : (
        <div className="grid gap-4">
          {q.data.items.map((r) => (
            <Card key={r.domain_id}>
              <CardContent className="grid gap-4 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] md:items-start">
                <div className="grid min-w-0 gap-1">
                  <span className="truncate font-semibold">{r.domain}</span>
                  <span className="text-xs text-fg-muted">{t(`${r.mailboxes} akun email`, `${r.mailboxes} mailbox${r.mailboxes === 1 ? '' : 'es'}`)}</span>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Badge tone={tone(r.effective)} dot size="sm">{t('Berlaku:', 'In effect:')} {routingLabel(r.effective)}</Badge>
                    {r.detected_at && <span className="text-xs text-fg-subtle">{t('dicek', 'checked')} {formatRelative(r.detected_at)}</span>}
                  </div>
                </div>
                <FormField label={t('Email domain ini diterima di', 'Mail for this domain is received on')} hint={t(HELP[r.routing].id, HELP[r.routing].en)}>
                  <Select value={r.routing} disabled={set.isPending}
                    onChange={(e) => void change(r, e.target.value as RoutingMode).catch(() => undefined)}
                    options={(['auto', 'local', 'remote', 'backup'] as RoutingMode[]).map((m) => ({ value: m, label: routingLabel(m) }))} />
                </FormField>
                <div className="md:pt-7">
                  <Button size="sm" variant="outline" icon={RefreshCw} loading={busy === r.domain_id} onClick={() => void runDetect(r).catch((err) => toast.error(errorMessage(err)))}>{t('Deteksi ulang', 'Detect again')}</Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      <Dialog open={!!detect} onOpenChange={(v) => { if (!v) setDetect(null); }} icon={RefreshCw} size="lg"
        title={t(`Hasil deteksi ${detect?.domain ?? ''}`, `Detection result for ${detect?.domain ?? ''}`)}
        description={detect ? t(`Terdeteksi: ${routingLabel(detect.detected)}. Sumber: ${detect.source === 'zone' ? 'zona DNS panel' : detect.source === 'dns' ? 'DNS publik' : 'bawaan'}.`, `Detected: ${routingLabel(detect.detected)}. Source: ${detect.source === 'zone' ? 'panel DNS zone' : detect.source === 'dns' ? 'public DNS' : 'default'}.`) : undefined}
        footer={<Button variant="outline" onClick={() => setDetect(null)}>{t('Tutup', 'Close')}</Button>}>
        {detect && detect.mx.length > 0 ? (
          <ul className="grid gap-2">
            {detect.mx.map((m) => (
              <li key={`${m.host}-${m.priority}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line p-3 text-sm">
                <span className="font-mono">{m.host}</span>
                <span className="flex items-center gap-2 text-fg-muted">{t('prioritas', 'priority')} {m.priority}{m.ip && <span className="font-mono">{m.ip}</span>}<Badge tone={m.local ? 'success' : 'neutral'} size="sm">{m.local ? t('server ini', 'this server') : t('server lain', 'other server')}</Badge></span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-fg-muted">{t('Tidak ada record MX. Server memakai record A domain.', 'No MX records found. The domain A record is used.')}</p>}
      </Dialog>
    </div>
  );
}
