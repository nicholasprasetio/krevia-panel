import { Boxes, CircleCheck, CircleDashed, Info, Puzzle, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Alert, Badge, Callout, Card, CardContent, CardHeader, CodeBlock, ErrorState, FormField, KeyValueList, PageHeader, SearchInput, Select, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { formatDate } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { Link } from 'react-router';
import { adminPath, hasPage, useAccountId } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { GROUP_LABELS, useAccountVersion, type CatalogExtension, type DomainRow, type PhpModule } from '../api';
import { EOL_HINT, EolBadge, VersionPicker } from '../components/common';

interface ExtView { version: string; full_version: string; sapi: string; count: number; items: PhpModule[]; installable: CatalogExtension[] }
interface InfoView {
  version: string; full_version: string; label: string; eol_date: string | null; eol: boolean; eol_soon: boolean; source: string;
  domain: { id: number; name: string } | null; sapi: string; server_api: string; user: string; socket: string; php_ini: string; scan_dir: string;
  open_basedir: string; disable_functions: string; extensions: PhpModule[]; ini: { key: string; value: string; source: string }[];
}

export default function PhpExtensions() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/php`;
  const v = useAccountVersion(accountId);
  const [tab, setTab] = useState('extensions');
  const [domainId, setDomainId] = useState('');
  const [q, setQ] = useState('');
  const ext = useApi<ExtView>(v.version ? `${base}/extensions` : null, { params: { version: v.version }, keepPrevious: true });
  const domains = useApi<{ items: DomainRow[] }>(tab === 'info' ? `${base}/domains` : null, { params: { perPage: 100 } });
  const info = useApi<InfoView>(tab === 'info' && v.version ? `${base}/info` : null, { params: domainId ? { domain_id: domainId } : { version: v.version }, keepPrevious: true });

  const filtered = useMemo(() => (ext.data?.items ?? []).filter((m) => m.name.toLowerCase().includes(q.trim().toLowerCase())), [ext.data, q]);
  const missing = (ext.data?.installable ?? []).filter((e) => !e.installed);
  const superAdmin = isSuperAdmin(useMe());

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Puzzle}
        title={t('Ekstensi & info PHP', 'Extensions & PHP info')}
        description={t('Lihat ekstensi yang aktif di setiap versi PHP dan ringkasan konfigurasi server untuk akun Anda.', 'See which extensions are active on each PHP version and a summary of the server configuration for your account.')}
      />
      <FormField label={t('Versi PHP', 'PHP version')} className="w-full sm:w-80">
        <VersionPicker versions={v.versions} value={v.version} onChange={(x) => { v.setVersion(x); setDomainId(''); }} />
      </FormField>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="extensions" count={ext.data?.count}>{t('Ekstensi', 'Extensions')}</TabsTrigger>
          <TabsTrigger value="info">{t('Info PHP', 'PHP info')}</TabsTrigger>
        </TabsList>

        <TabsContent value="extensions" className="grid gap-4 pt-4">
          {ext.error ? <ErrorState error={ext.error} onRetry={ext.refetch} /> : !ext.data ? <Skeleton className="h-64" /> : (
            <>
              <Card>
                <CardHeader
                  icon={CircleCheck}
                  title={t(`Ekstensi aktif di PHP ${ext.data.version}`, `Extensions active on PHP ${ext.data.version}`)}
                  description={t(`${ext.data.count} modul dimuat (${ext.data.full_version}).`, `${ext.data.count} modules loaded (${ext.data.full_version}).`)}
                />
                <CardContent className="grid gap-4">
                  <SearchInput value={q} onValueChange={setQ} placeholder={t('Cari ekstensi, misalnya gd atau curl…', 'Search extensions, e.g. gd or curl…')} className="max-w-sm" />
                  {filtered.length === 0 ? (
                    <p className="flex items-center gap-2 text-sm text-fg-muted"><Search className="size-4" aria-hidden />{t('Tidak ada ekstensi yang cocok.', 'No matching extensions.')}</p>
                  ) : (
                    <ul className="flex flex-wrap gap-2" aria-label={t('Daftar ekstensi', 'Extension list')}>
                      {filtered.map((m) => (
                        <li key={m.name}><Badge tone={m.zend ? 'info' : 'neutral'} size="sm" className="font-mono">{m.name}{m.zend ? ' · zend' : ''}</Badge></li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader icon={Boxes} title={t('Ekstensi yang tersedia di server', 'Extensions the server can provide')} description={t('Penyedia hosting yang memasang atau mencabut ekstensi untuk semua akun.', 'Your hosting provider installs or removes extensions for all accounts.')} />
                <CardContent className="grid gap-4">
                  {Object.keys(GROUP_LABELS).filter((g) => ext.data!.installable.some((e) => e.group === g)).map((g) => (
                    <section key={g} className="grid gap-2" aria-label={tm(GROUP_LABELS[g])}>
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">{tm(GROUP_LABELS[g])}</h3>
                      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                        {ext.data!.installable.filter((e) => e.group === g).map((e) => (
                          <div key={e.key} className="flex items-start gap-3 rounded-lg border border-line bg-surface p-3">
                            <span className={e.installed ? 'mt-0.5 text-success' : 'mt-0.5 text-fg-subtle'} aria-hidden>{e.installed ? <CircleCheck className="size-4" /> : <CircleDashed className="size-4" />}</span>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-medium">{tm(e.label)}</span>
                                <Badge tone={e.installed ? 'success' : 'neutral'} size="sm">{e.installed ? t('Terpasang', 'Installed') : t('Belum dipasang', 'Not installed')}</Badge>
                              </div>
                              <p className="mt-0.5 text-xs text-fg-muted">{tm(e.description)}</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  ))}
                  {missing.length > 0 && (
                    <Callout tone="info" title={t('Butuh ekstensi yang belum terpasang?', 'Need an extension that is not installed?')}>
                      {t('Hubungi penyedia hosting Anda agar ekstensi tersebut dipasang. Setelah dipasang, ekstensi langsung tersedia untuk akun Anda.', 'Ask your hosting provider to install it. Once installed, the extension is available to your account right away.')}
                      {superAdmin && hasPage('admin', 'php') && <> <Link className="font-medium text-primary-text underline" to={adminPath(`php/versions/${ext.data.version}`)}>{t('Buka pengelola PHP', 'Open the PHP manager')}</Link></>}
                    </Callout>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </TabsContent>

        <TabsContent value="info" className="grid gap-4 pt-4">
          <FormField label={t('Lihat untuk domain', 'Show for domain')} hint={t('Pilih domain untuk melihat versi PHP yang dipakainya.', 'Pick a domain to see the PHP version it uses.')} className="w-full sm:w-80">
            <Select value={domainId} onChange={(e) => setDomainId(e.target.value)} placeholder={t('Seluruh akun', 'Whole account')} options={(domains.data?.items ?? []).map((d) => ({ value: String(d.id), label: `${d.name} (PHP ${d.effective_version})` }))} />
          </FormField>
          {info.error ? <ErrorState error={info.error} onRetry={info.refetch} /> : !info.data ? <Skeleton className="h-64" /> : <InfoPanel info={info.data} />}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function InfoPanel({ info }: { info: InfoView }) {
  return (
    <div className="grid gap-4">
      {(info.eol || info.eol_soon) && <Alert tone={info.eol ? 'danger' : 'warning'} title={info.eol ? t('Versi ini sudah tidak didukung', 'This version is end-of-life') : t('Versi ini segera tidak didukung', 'This version ends support soon')}>{EOL_HINT()}</Alert>}
      <Card>
        <CardHeader icon={Info} title={`${info.label}${info.domain ? ' · ' + info.domain.name : ''}`} actions={<EolBadge eol={info.eol} eol_soon={info.eol_soon} date={info.eol_date} />} />
        <CardContent>
          <KeyValueList columns={2} items={[
            { label: t('Versi lengkap', 'Full version'), value: info.full_version, mono: true },
            { label: t('Dukungan keamanan sampai', 'Security support until'), value: info.eol_date ? formatDate(info.eol_date) : '-' },
            { label: 'SAPI', value: info.sapi, mono: true },
            { label: 'Server API', value: info.server_api, mono: true },
            { label: t('Pengguna proses', 'Process user'), value: info.user, mono: true },
            { label: 'Socket', value: info.socket, mono: true, copy: info.socket },
            { label: 'php.ini', value: info.php_ini, mono: true, copy: info.php_ini },
            { label: t('Folder konfigurasi tambahan', 'Extra config folder'), value: info.scan_dir, mono: true },
          ]} />
        </CardContent>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('Pembatasan keamanan', 'Security restrictions')} description={t('Diatur oleh server agar akun Anda terisolasi dari akun lain.', 'Set by the server so your account stays isolated from others.')} />
          <CardContent className="grid gap-3">
            <div><div className="mb-1 text-xs font-medium text-fg-muted">open_basedir</div><CodeBlock code={info.open_basedir || '-'} wrap copy={false} /></div>
            <div><div className="mb-1 text-xs font-medium text-fg-muted">disable_functions</div><CodeBlock code={info.disable_functions || '-'} wrap copy={false} /></div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader title={t('Nilai pengaturan yang berlaku', 'Effective settings')} description={t('Nilai yang benar-benar dipakai PHP untuk akun Anda.', 'The values PHP actually uses for your account.')} />
          <CardContent>
            <div className="max-h-72 overflow-auto rounded-lg border border-line">
              <table className="w-full text-sm">
                <thead className="bg-surface-2 text-left text-xs text-fg-muted"><tr><th className="px-3 py-2 font-medium">{t('Pengaturan', 'Setting')}</th><th className="px-3 py-2 font-medium">{t('Nilai', 'Value')}</th><th className="px-3 py-2 font-medium">{t('Sumber', 'Source')}</th></tr></thead>
                <tbody>
                  {info.ini.map((r) => (
                    <tr key={r.key} className="border-t border-line">
                      <td className="px-3 py-1.5 font-mono text-xs">{r.key}</td>
                      <td className="px-3 py-1.5 font-mono text-xs">{r.value}</td>
                      <td className="px-3 py-1.5 text-xs text-fg-muted">{r.source === 'account' ? t('Akun Anda', 'Your account') : r.source === 'server' ? t('Server', 'Server') : t('Bawaan PHP', 'PHP default')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
