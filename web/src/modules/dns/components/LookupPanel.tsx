import { Search } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, EmptyState, FormField, Input, Select } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { t } from '@/lib/i18n';
import { useDnsMeta } from '../api';

interface Answer {
  value: string;
  ttl?: number;
  priority?: number;
  exchange?: string;
  nsname?: string;
  serial?: number;
  flags?: number;
  tag?: string;
  caa_value?: string;
  target?: string;
  port?: number;
  weight?: number;
}
interface LookupResult {
  name: string;
  type: string;
  resolver: string;
  status: 'ok' | 'nodata' | 'nxdomain' | 'error';
  answers: Answer[];
  simulated: boolean;
  source: string;
  took_ms: number;
  message: string | null;
}

function show(a: Answer): string {
  if (a.exchange !== undefined) return `${a.priority} ${a.exchange}`;
  if (a.tag) return `${a.flags} ${a.tag} "${a.caa_value}"`;
  if (a.target && a.port !== undefined) return `${a.priority} ${a.weight} ${a.port} ${a.target}`;
  if (a.nsname) return `${a.nsname} (serial ${a.serial})`;
  return a.value;
}

const STATUS: Record<string, { id: string; en: string; tone: 'success' | 'neutral' | 'warning' | 'danger' }> = {
  ok: { id: 'Ditemukan', en: 'Found', tone: 'success' },
  nodata: { id: 'Tidak ada data', en: 'No data', tone: 'neutral' },
  nxdomain: { id: 'Nama tidak ada', en: 'Name does not exist', tone: 'warning' },
  error: { id: 'Gagal dicek', en: 'Lookup failed', tone: 'danger' },
};

/** Lookup tool: ask a public resolver what the world sees for a name. */
export default function LookupPanel({ base, defaultName, staff }: { base: string; defaultName?: string; staff?: boolean }) {
  const { data: meta } = useDnsMeta(base);
  const [name, setName] = useState(defaultName ?? '');
  const [type, setType] = useState('ALL');
  const [resolver, setResolver] = useState('google');
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<LookupResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ results: LookupResult[] }>(`${base}/lookup`, { query: { name: name.trim(), type, resolver } });
      setResults(r.results);
    } catch (ex) {
      setError(errorMessage(ex));
      setResults(null);
    } finally {
      setBusy(false);
    }
  }

  const resolvers = (meta?.resolvers ?? [{ key: 'google', label: 'Google (8.8.8.8)' }]).filter((r) => staff || r.key !== 'local');

  return (
    <Card>
      <CardHeader title={t('Cek DNS (lookup)', 'DNS lookup')} description={t('Lihat apa yang dilihat internet untuk sebuah nama, mis. setelah mengubah record.', 'See what the internet sees for a name, e.g. after editing a record.')} />
      <CardContent className="grid gap-4">
        <form onSubmit={run} className="grid gap-3 sm:grid-cols-[1fr_9rem_12rem_auto] sm:items-end">
          <FormField label={t('Nama domain', 'Domain name')}>
            <Input mono placeholder="contoh.com" value={name} onChange={(e) => setName(e.target.value)} />
          </FormField>
          <FormField label={t('Jenis', 'Type')}>
            <Select value={type} onChange={(e) => setType(e.target.value)} options={['ALL', ...(meta?.lookup_types ?? ['A', 'AAAA', 'MX', 'TXT', 'NS', 'CNAME', 'SOA', 'CAA'])].map((x) => ({ value: x, label: x === 'ALL' ? t('Semua', 'All') : x }))} />
          </FormField>
          <FormField label={t('Penyedia DNS', 'Resolver')}>
            <Select value={resolver} onChange={(e) => setResolver(e.target.value)} options={resolvers.map((r) => ({ value: r.key, label: r.label }))} />
          </FormField>
          <Button type="submit" icon={Search} loading={busy} disabled={!name.trim()}>
            {t('Cek', 'Look up')}
          </Button>
        </form>
        {error && <Alert tone="danger">{error}</Alert>}
        {results && results.length === 0 && <EmptyState compact title={t('Tidak ada hasil', 'No results')} />}
        {results && (
          <div className="grid gap-3">
            {results.map((r) => {
              const s = STATUS[r.status] ?? STATUS.error;
              return (
                <div key={`${r.type}`} className="rounded-lg border border-line">
                  <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2 px-3 py-2">
                    <Badge tone="primary" outline>
                      {r.type}
                    </Badge>
                    <Badge tone={s.tone}>{t(s.id, s.en)}</Badge>
                    {r.simulated && <Badge tone="info">{t('simulasi', 'simulated')}</Badge>}
                    <span className="ml-auto text-xs text-fg-subtle">{r.took_ms} ms</span>
                  </div>
                  {r.answers.length > 0 ? (
                    <ul className="divide-y divide-line">
                      {r.answers.map((a, i) => (
                        <li key={i} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2">
                          <span className="min-w-0 break-all font-mono text-sm text-fg">{show(a)}</span>
                          {a.ttl !== undefined && <span className="text-xs text-fg-subtle">TTL {a.ttl}</span>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="px-3 py-2 text-sm text-fg-muted">{r.message ?? t('Tidak ada jawaban untuk jenis ini.', 'No answer for this type.')}</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
