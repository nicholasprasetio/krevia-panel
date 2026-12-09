import { Download, FileText, RefreshCw, ScrollText } from 'lucide-react';
import { useState } from 'react';
import {
  Alert, Badge, Button, Checkbox, EmptyState, ErrorState, FormField, Input, PageHeader, PageLoader, SaveBar, SearchInput, Section, SectionStack,
  Select, Switch, Tabs, TabsContent, TabsList, TabsTrigger,
} from '@/components/ui';
import { formatBytes, formatDateTime } from '@/lib/format';
import { t, tm, type Msg } from '@/lib/i18n';
import { useApi, useApiMutation, useDebouncedValue } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ADMIN } from '../api';
import { LogView } from '../components/LogView';

interface LogFile { key: string; path: string; label: Msg; group: string; exists: boolean; size: number; modified_at: string | null }
interface LogContent { key: string; path: string; exists: boolean; size: number; modified_at: string | null; lines: string[]; matched: number; scanned_bytes: number; truncated: boolean; search: string }

const GROUP_LABEL: Record<string, Msg> = {
  system: { id: 'Sistem', en: 'System' },
  web: { id: 'Web', en: 'Web' },
  php: { id: 'PHP', en: 'PHP' },
  mail: { id: 'Email', en: 'Mail' },
  database: { id: 'Database', en: 'Database' },
  security: { id: 'Keamanan', en: 'Security' },
  packages: { id: 'Paket', en: 'Packages' },
  panel: { id: 'Panel', en: 'Panel' },
};

function Viewer() {
  const files = useApi<{ items: LogFile[] }>(`${ADMIN}/logs`);
  const [key, setKey] = useState('syslog');
  const [lines, setLines] = useState('200');
  const [search, setSearch] = useState('');
  const [cs, setCs] = useState(false);
  const [inv, setInv] = useState(false);
  const [follow, setFollow] = useState(false);
  const dSearch = useDebouncedValue(search, 350);
  const items = files.data?.items ?? [];
  const active = items.find((f) => f.key === key) ?? items[0];
  const k = active?.key ?? key;
  const q = useApi<LogContent>(active ? `${ADMIN}/logs/${k}` : null, {
    params: { lines: Number(lines), search: dSearch || undefined, case_sensitive: cs || undefined, invert: inv || undefined },
    staleTime: 0,
    refetchInterval: follow ? 3000 : false,
    keepPrevious: true,
  });
  const groups = Array.from(new Set(items.map((f) => f.group)));

  if (files.error) return <ErrorState error={files.error} onRetry={() => void files.refetch()} />;
  if (!files.data) return <PageLoader />;
  const c = q.data;
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,260px)_minmax(0,1fr)]">
          <Select aria-label={t('Pilih log', 'Choose log')} value={k} onChange={(e) => setKey(e.target.value)}>
            {groups.map((g) => (
              <optgroup key={g} label={GROUP_LABEL[g] ? tm(GROUP_LABEL[g]) : g}>
                {items.filter((f) => f.group === g).map((f) => (
                  <option key={f.key} value={f.key}>{f.exists ? tm(f.label) : t(`${tm(f.label)} (belum ada)`, `${tm(f.label)} (not created yet)`)}</option>
                ))}
              </optgroup>
            ))}
          </Select>
          <SearchInput value={search} onValueChange={setSearch} placeholder={t('Cari teks di log…', 'Search text in the log…')} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label={t('Jumlah baris', 'Number of lines')} className="w-36" value={lines} onChange={(e) => setLines(e.target.value)} options={['100', '200', '500', '1000', '2000'].map((v) => ({ value: v, label: t(`${v} baris`, `${v} lines`) }))} />
          <Button variant="outline" icon={RefreshCw} loading={q.isFetching && !q.isLoading} onClick={() => void q.refetch()}>{t('Segarkan', 'Refresh')}</Button>
          <Button variant="outline" icon={Download} href={`${ADMIN}/logs/${k}/download`} disabled={!active?.exists}>{t('Unduh', 'Download')}</Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <Checkbox checked={cs} onCheckedChange={(v) => setCs(v === true)} label={t('Huruf besar/kecil berbeda', 'Match case')} />
        <Checkbox checked={inv} onCheckedChange={(v) => setInv(v === true)} label={t('Tampilkan yang TIDAK cocok', 'Show lines that do NOT match')} />
        <Switch size="sm" checked={follow} onCheckedChange={setFollow} label={t('Ikuti log langsung', 'Follow live')} />
      </div>
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : c && !c.exists ? (
        <EmptyState icon={FileText} title={t('File log belum ada', 'This log file does not exist yet')} description={t('Layanan terkait mungkin belum terpasang atau belum menulis apa pun.', 'The service may not be installed or has not written anything yet.')} />
      ) : (
        <>
          <p className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
            <span className="font-mono">{c?.path ?? active?.path}</span>
            {c && (
              <>
                <span>· {formatBytes(c.size)}</span>
                {c.modified_at && <span>· {t('diubah', 'modified')} {formatDateTime(c.modified_at)}</span>}
                <Badge tone="neutral">{dSearch ? t(`${c.matched} baris cocok`, `${c.matched} matching lines`) : t(`${c.lines.length} baris`, `${c.lines.length} lines`)}</Badge>
              </>
            )}
          </p>
          {c?.truncated && <Alert tone="info">{t('File ini besar, jadi hanya 8 MB terakhir yang dipindai.', 'This file is large, so only the last 8 MB were scanned.')}</Alert>}
          <LogView lines={c?.lines} loading={q.isLoading} label={active ? tm(active.label) : undefined} empty={dSearch ? t('Tidak ada baris yang cocok dengan pencarian.', 'No lines match the search.') : t('Log ini masih kosong.', 'This log is empty.')} />
        </>
      )}
    </div>
  );
}

interface LogrotateData { settings: { frequency: string; rotate: number; compress: boolean; maxsize_mb: number }; defaults: { frequency: string; rotate: number; compress: boolean; maxsize_mb: number }; file: string; applied: boolean }

function Rotation() {
  const q = useApi<LogrotateData>(`${ADMIN}/logrotate`);
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <PageLoader />;
  return <RotationForm data={q.data} />;
}

function RotationForm({ data }: { data: LogrotateData }) {
  const form = useForm(data.settings);
  const save = useApiMutation<typeof data.settings, LogrotateData>({
    method: 'PUT',
    url: `${ADMIN}/logrotate`,
    invalidate: [`${ADMIN}/logrotate`],
    errorToast: false,
    success: { id: 'Berhasil menyimpan rotasi log', en: 'Log rotation saved' },
  });
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 pb-24">
      <SectionStack>
        <Section
          title={t('Rotasi log', 'Log rotation')}
          description={t('Log lama diarsipkan dan dihapus otomatis agar disk tidak penuh. Berlaku untuk log domain pelanggan dan log panel.', 'Old logs are archived and deleted automatically so the disk does not fill up. Applies to customer domain logs and the panel log.')}
        >
          <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
            <FormField label={t('Seberapa sering', 'How often')} error={form.errors.frequency}>
              <Select
                options={[
                  { value: 'daily', label: t('Setiap hari', 'Daily') },
                  { value: 'weekly', label: t('Setiap minggu', 'Weekly') },
                  { value: 'monthly', label: t('Setiap bulan', 'Monthly') },
                ]}
                {...form.bind('frequency')}
              />
            </FormField>
            <FormField label={t('Simpan berapa arsip', 'Archives to keep')} error={form.errors.rotate} hint={t('1 sampai 365.', '1 to 365.')}>
              <Input type="number" min={1} max={365} {...form.bind('rotate')} />
            </FormField>
            <FormField label={t('Putar lebih awal jika lebih dari', 'Rotate earlier when larger than')} error={form.errors.maxsize_mb} hint={t('0 = tidak dipakai.', '0 = off.')}>
              <Input type="number" min={0} max={10240} suffix="MB" {...form.bind('maxsize_mb')} />
            </FormField>
            <div className="self-end pb-2">
              <Switch {...form.bindCheck('compress')} label={t('Kompres arsip (gzip)', 'Compress archives (gzip)')} />
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2 text-sm text-fg-muted">
            <Button size="sm" variant="ghost" onClick={() => form.setValues(data.defaults)}>{t('Pakai nilai bawaan', 'Use default values')}</Button>
            <span>{t('Berkas:', 'File:')} <span className="font-mono">{data.file}</span></span>
            <Badge tone={data.applied ? 'success' : 'warning'}>{data.applied ? t('Sudah diterapkan', 'Applied') : t('Belum diterapkan', 'Not applied yet')}</Badge>
          </div>
        </Section>
      </SectionStack>
      <SaveBar
        dirty={form.dirty}
        saving={form.submitting}
        onReset={() => form.reset()}
        onSave={form.handleSubmit(async (v) => {
          const res = await save.mutateAsync({ frequency: v.frequency, rotate: Number(v.rotate), compress: v.compress, maxsize_mb: Number(v.maxsize_mb) });
          form.reset(res.settings);
        })}
      />
    </div>
  );
}

export default function Logs() {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader icon={ScrollText} title={t('Log server', 'Server logs')} description={t('Baca log sistem, web, email, dan panel untuk mencari penyebab masalah. Atur juga seberapa lama log disimpan.', 'Read system, web, mail and panel logs to find the cause of problems, and set how long logs are kept.')} />
      <Tabs defaultValue="view">
        <TabsList>
          <TabsTrigger value="view" icon={ScrollText}>{t('Penampil log', 'Log viewer')}</TabsTrigger>
          <TabsTrigger value="rotate" icon={RefreshCw}>{t('Rotasi log', 'Log rotation')}</TabsTrigger>
        </TabsList>
        <TabsContent value="view"><Viewer /></TabsContent>
        <TabsContent value="rotate"><Rotation /></TabsContent>
      </Tabs>
    </div>
  );
}
