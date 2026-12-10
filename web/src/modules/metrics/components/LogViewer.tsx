import { Download, FileSearch, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge, Button, Card, CardContent, EmptyState, ErrorState, FormField, Input, Select, Skeleton, Switch } from '@/components/ui';
import { formatBytes, formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useDebouncedValue } from '@/lib/query';

interface AccessItem { raw: string; ip?: string; time?: string; method?: string; target?: string; status?: number; bytes?: number; referrer?: string | null; user_agent?: string | null }
interface ErrorItem { raw: string; time?: string; level?: string; message?: string }
interface LogRes<T> { domain: string; exists: boolean; size: number; truncated: boolean; items: T[] }

function statusTone(s?: number): 'success' | 'info' | 'warning' | 'danger' | 'neutral' {
  if (!s) return 'neutral';
  if (s >= 500) return 'danger';
  if (s >= 400) return 'warning';
  if (s >= 300) return 'info';
  return 'success';
}
function levelTone(l?: string): 'success' | 'info' | 'warning' | 'danger' | 'neutral' {
  if (!l) return 'neutral';
  if (['crit', 'alert', 'emerg', 'error'].includes(l)) return 'danger';
  if (l === 'warn') return 'warning';
  if (l === 'notice' || l === 'info') return 'info';
  return 'neutral';
}

/** Access or error log of one domain: filters, live refresh, raw download. Log text comes from visitors, React escapes it. */
export default function LogViewer({ base, domain, kind }: { base: string; domain: string; kind: 'access' | 'error' }) {
  const [lines, setLines] = useState('200');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [ip, setIp] = useState('');
  const [level, setLevel] = useState('');
  const [live, setLive] = useState(false);
  const dSearch = useDebouncedValue(search, 350);
  const dStatus = useDebouncedValue(status, 350);
  const dIp = useDebouncedValue(ip, 350);

  const params: Record<string, string> = { domain, lines };
  if (dSearch) params.search = dSearch;
  if (kind === 'access') {
    if (/^\d{3}$/.test(dStatus)) params.status = dStatus;
    if (dIp) params.ip = dIp;
  } else if (level) params.level = level;

  const q = useApi<LogRes<AccessItem & ErrorItem>>(`${base}/logs/${kind}`, { params, keepPrevious: true, staleTime: 0, refetchInterval: live ? 5000 : false });
  const box = useRef<HTMLDivElement>(null);
  const d = q.data;
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [d]);

  const statusInvalid = status !== '' && !/^\d{3}$/.test(status);
  const downloadUrl = `${base}/logs/download?domain=${encodeURIComponent(domain)}&file=${encodeURIComponent(`${domain}.${kind}.log`)}`;

  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_9rem_9rem_9rem_auto]">
        <FormField label={t('Cari teks', 'Search text')}>
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={kind === 'access' ? t('Alamat, browser, kata kunci…', 'URL, browser, keyword…')  : t('Pesan error…', 'Error message…')} />
        </FormField>
        {kind === 'access' ? (
          <>
            <FormField label={t('Kode status', 'Status code')} error={statusInvalid ? t('Isi 3 angka, contoh 404', 'Enter 3 digits, e.g. 404') : undefined}>
              <Input inputMode="numeric" maxLength={3} value={status} onChange={(e) => setStatus(e.target.value.replace(/\D/g, ''))} placeholder="404" mono />
            </FormField>
            <FormField label={t('Alamat IP', 'IP address')}>
              <Input value={ip} onChange={(e) => setIp(e.target.value)} placeholder="198.51.100.23" mono />
            </FormField>
          </>
        ) : (
          <FormField label={t('Tingkat', 'Level')}>
            <Select value={level} onChange={(e) => setLevel(e.target.value)} options={[
              { value: '', label: t('Semua tingkat', 'All levels') }, { value: 'debug', label: 'debug' }, { value: 'info', label: 'info' }, { value: 'notice', label: 'notice' },
              { value: 'warn', label: 'warn' }, { value: 'error', label: 'error' }, { value: 'crit', label: 'crit' }, { value: 'alert', label: 'alert' }, { value: 'emerg', label: 'emerg' },
            ]} />
          </FormField>
        )}
        <FormField label={t('Jumlah baris', 'Lines')}>
          <Select value={lines} onChange={(e) => setLines(e.target.value)} options={['50', '100', '200', '500', '1000'].map((n) => ({ value: n, label: n }))} />
        </FormField>
        <div className="flex flex-wrap items-end gap-2">
          <Button variant="outline" icon={RefreshCw} loading={q.isFetching && !q.isLoading} onClick={() => void q.refetch()}>{t('Muat ulang', 'Reload')}</Button>
          <Button variant="outline" icon={Download} href={downloadUrl}>{t('Unduh', 'Download')}</Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Switch size="sm" checked={live} onCheckedChange={setLive} label={t('Perbarui otomatis tiap 5 detik', 'Auto-refresh every 5 seconds')} />
        {d && <span className="text-xs text-fg-muted">{t(`Ukuran file ${formatBytes(d.size)}`, `File size ${formatBytes(d.size)}`)}</span>}
      </div>

      {q.error && !d ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.isLoading ? (
        <Skeleton className="h-72 w-full" />
      ) : !d || !d.exists ? (
        <EmptyState icon={FileSearch} title={t('Belum ada file log', 'No log file yet')} description={t('File log dibuat setelah situs ini menerima kunjungan pertama.', 'The log file is created once this site gets its first visit.')} />
      ) : d.items.length === 0 ? (
        <EmptyState icon={FileSearch} title={t('Tidak ada baris yang cocok', 'No matching lines')} description={t('Ubah atau kosongkan filter untuk melihat lebih banyak baris.', 'Change or clear the filters to see more lines.')} />
      ) : (
        <Card>
          <CardContent className="p-0">
            <div ref={box} className="max-h-[60vh] overflow-auto" tabIndex={0} role="log" aria-label={kind === 'access' ? t('Log akses', 'Access log') : t('Log error', 'Error log')}>
              <ul className="divide-y divide-line text-xs">
                {d.items.map((it, i) => (
                  <li key={i} className="grid gap-1 px-3 py-2 font-mono">
                    {kind === 'access' && it.method ? (
                      <>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="text-fg-muted">{formatDateTime(it.time, { year: undefined })}</span>
                          <Badge tone={statusTone(it.status)} size="sm">{it.status}</Badge>
                          <span className="font-semibold">{it.method}</span>
                          <span className="min-w-0 break-all">{it.target}</span>
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-fg-muted">
                          <span>{it.ip}</span>
                          <span>{formatBytes(it.bytes ?? 0)}</span>
                          {it.referrer && <span className="break-all">{t('dari', 'from')} {it.referrer}</span>}
                          {it.user_agent && <span className="break-all">{it.user_agent}</span>}
                        </div>
                      </>
                    ) : kind === 'error' && it.level ? (
                      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                        <span className="text-fg-muted">{formatDateTime(it.time, { year: undefined })}</span>
                        <Badge tone={levelTone(it.level)} size="sm">{it.level}</Badge>
                        <span className="min-w-0 break-all">{it.message}</span>
                      </div>
                    ) : (
                      <span className="break-all text-fg-muted">{it.raw}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </CardContent>
        </Card>
      )}
      {d?.truncated && (
        <p className="text-xs text-fg-muted">{t('Hanya bagian terbaru dari file yang dibaca. Unduh log mentah untuk seluruh isinya.', 'Only the latest part of the file was read. Download the raw log for everything.')}</p>
      )}
    </div>
  );
}
