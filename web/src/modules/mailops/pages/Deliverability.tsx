import { ArrowRight, MailCheck, RefreshCw, Wand2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, Card, CardContent, EmptyState, ErrorState, PageHeader, Skeleton, Switch } from '@/components/ui';
import { t, tm } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import type { DeliverabilityReport, Health, RepairResult } from '../api';
import { HealthBadge, msgText } from '../components/common';

function itemName(i: string) {
  return i === 'dkim' ? 'DKIM' : i === 'spf' ? 'SPF' : 'DMARC';
}

function whatItDoes(kind: 'dkim' | 'spf' | 'dmarc'): string {
  if (kind === 'dkim') return t('Tanda tangan digital', 'Digital signature');
  if (kind === 'spf') return t('Daftar server pengirim', 'Allowed senders');
  return t('Aturan jika gagal', 'Failure policy');
}

export function StatusLine({ kind, status }: { kind: 'dkim' | 'spf' | 'dmarc'; status: Health }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <div className="min-w-0">
        <span className="font-semibold text-fg">{itemName(kind)}</span>
        <span className="ml-2 text-xs text-fg-subtle">{whatItDoes(kind)}</span>
      </div>
      <HealthBadge status={status} size="sm" />
    </div>
  );
}

export default function Deliverability() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/deliverability`;
  const [live, setLive] = useState(false);
  const q = useApi<{ items: DeliverabilityReport[] }>(base, { params: live ? { live: 1 } : undefined, staleTime: 0 });
  const [busy, setBusy] = useState<number | null>(null);

  const repair = useApiMutation<{ domainId: number }, RepairResult>({
    url: (v) => `${base}/${v.domainId}/repair`,
    body: () => ({}),
    invalidate: [base],
    success: (r) => (r.fixed.length
      ? { id: `Berhasil memperbaiki ${r.fixed.map((f) => itemName(f.item)).join(', ')}`, en: `Fixed ${r.fixed.map((f) => itemName(f.item)).join(', ')} successfully` }
      : { id: 'Semuanya sudah benar, tidak ada yang perlu diperbaiki', en: 'Everything is already correct, nothing to fix' }),
  });

  const items = q.data?.items ?? [];
  const problems = items.filter((r) => r.overall !== 'ok').length;

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={MailCheck}
        title={t('Keandalan email', 'Email deliverability')}
        description={t('Pastikan email Anda masuk ke kotak masuk penerima, bukan folder spam. Kami cek DKIM, SPF dan DMARC tiap domain.', 'Make sure your mail lands in the inbox, not in spam. We check DKIM, SPF and DMARC for every domain.')}
        actions={
          <Button variant="outline" icon={RefreshCw} loading={q.isFetching && !q.isLoading} onClick={() => void q.refetch()}>
            {t('Periksa ulang', 'Check again')}
          </Button>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3">
        <Switch
          checked={live}
          onCheckedChange={setLive}
          label={t('Cek lewat DNS publik', 'Check through public DNS')}
          description={t('Lebih akurat jika DNS domain Anda ada di luar panel. Bisa lebih lambat.', 'More accurate when your DNS lives outside the panel. May be slower.')}
        />
        {!q.isLoading && items.length > 0 && (
          <span className="text-sm text-fg-muted">
            {problems === 0 ? t('Semua domain sehat.', 'All domains are healthy.') : t(`${problems} dari ${items.length} domain perlu perhatian.`, `${problems} of ${items.length} domains need attention.`)}
          </span>
        )}
      </div>

      {q.isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-56 rounded-xl" />)}</div>
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={MailCheck}
          title={t('Belum ada domain untuk dicek', 'No domains to check yet')}
          description={t('Tambahkan domain ke akun hosting Anda, lalu kami siapkan DKIM, SPF dan DMARC-nya.', 'Add a domain to your hosting account and we will set up DKIM, SPF and DMARC for it.')}
          action={<Button to={hostingPath(accountId, 'domains')}>{t('Kelola domain', 'Manage domains')}</Button>}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {items.map((r) => (
            <Card key={r.domain_id}>
              <CardContent className="grid gap-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate text-base font-semibold text-fg">{r.domain}</h3>
                    <p className="text-xs text-fg-subtle">{r.zone?.local === false ? t('DNS di luar panel', 'DNS outside the panel') : t('DNS dikelola panel', 'DNS managed by the panel')}</p>
                  </div>
                  <HealthBadge status={r.overall} />
                </div>
                <div className="divide-y divide-line">
                  <StatusLine kind="dkim" status={r.dkim.status} />
                  <StatusLine kind="spf" status={r.spf.status} />
                  <StatusLine kind="dmarc" status={r.dmarc.status} />
                </div>
                {r.overall !== 'ok' && (() => {
                  const first = [...r.dkim.issues, ...r.spf.issues, ...r.dmarc.issues].find((i) => i.level !== 'info');
                  return first ? <p className="text-sm text-fg-muted">{msgText(first.message)}</p> : null;
                })()}
                <div className="flex flex-wrap gap-2 pt-1">
                  {r.overall !== 'ok' && (
                    <Button
                      size="sm"
                      icon={Wand2}
                      loading={busy === r.domain_id && repair.isPending}
                      onClick={() => { setBusy(r.domain_id); repair.mutate({ domainId: r.domain_id }); }}
                    >
                      {t('Perbaiki otomatis', 'Fix automatically')}
                    </Button>
                  )}
                  <Button size="sm" variant="outline" iconRight={ArrowRight} to={hostingPath(accountId, `deliverability/${r.domain_id}`)}>
                    {t('Lihat detail', 'View details')}
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {repair.data?.note && (
        <Alert tone="info" title={t('DNS domain ini ada di luar panel', 'This domain’s DNS is outside the panel')}>
          {tm(repair.data.note)}
        </Alert>
      )}
    </div>
  );
}
