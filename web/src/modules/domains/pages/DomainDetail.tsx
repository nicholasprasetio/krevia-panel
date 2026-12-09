import { AlertTriangle, ArrowRightLeft, ExternalLink, FileCode2, Lock, ShieldCheck, Trash2, Wrench } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  Alert, Badge, Button, Card, CardContent, CardHeader, CodeBlock, ErrorState, FormField, KeyValueList, PageHeader, PageLoader, RadioGroup,
  SaveBar, Section, SectionStack, Select, Switch, Tabs, TabsContent, TabsList, TabsTrigger,
} from '@/components/ui';
import { api } from '@/lib/api';
import { isStaff, useMe } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { hasPage, hostingPath, useAccount, useAccountId } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { base, showWarnings, TYPE_META, WWW_OPTIONS, type DomainDetail as Detail, type DomainListResponse, type Probe, type WwwMode } from '../api';
import { CheckResult } from '../components/CheckResult';
import { DeleteDomainDialog } from '../components/DeleteDomainDialog';
import { DocRootPicker } from '../components/DocRootPicker';
import { StateBadge, TypeBadge } from '../components/DomainBadges';

export default function DomainDetail() {
  const accountId = useAccountId();
  const { domainId } = useParams();
  const url = `${base(accountId)}/domains/${domainId}`;
  const { data, isLoading, error, refetch } = useApi<Detail>(url);
  const back = { to: hostingPath(accountId, 'domains'), label: t('Semua domain', 'All domains') };
  if (isLoading) return <PageLoader />;
  if (error || !data) return <div className="grid grid-cols-1 gap-6"><PageHeader back={back} title={t('Domain', 'Domain')} /><ErrorState error={error} onRetry={() => void refetch()} /></div>;
  return <DetailView d={data} url={url} back={back} />;
}

/** One name per line, so long hostnames wrap between names rather than mid-word. */
function nameList(names?: string[] | null) {
  if (!names?.length) return '–';
  return (
    <ul className="grid gap-0.5">
      {names.map((n) => <li key={n} className="[overflow-wrap:anywhere]">{n}</li>)}
    </ul>
  );
}

function DetailView({ d, url, back }: { d: Detail; url: string; back: { to: string; label: string } }) {
  const accountId = useAccountId();
  const navigate = useNavigate();
  const me = useMe();
  const staff = isStaff(me);
  const { account } = useAccount();
  const [deleting, setDeleting] = useState(false);
  const isAlias = d.type === 'alias';
  const canRedirect = !account?.features || account.features.includes('redirects');

  const check = useApiMutation<void, Probe>({ fn: () => api<Probe>(`${url}/check`, { method: 'POST', body: {} }) });
  useEffect(() => { check.mutate(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [d.id]);

  return (
    <div className="grid grid-cols-1 gap-6">
      <PageHeader
        back={back}
        icon={TYPE_META[d.type].icon}
        title={d.name}
        badge={<span className="flex items-center gap-2"><TypeBadge type={d.type} /><StateBadge state={d.state} /></span>}
        description={isAlias ? t(`Alias dari ${d.parent_name ?? d.site_name ?? ''}. Pengaturan website mengikuti situs utamanya.`, `Alias of ${d.parent_name ?? d.site_name ?? ''}. Website settings follow its main site.`) : tm(TYPE_META[d.type].short)}
        actions={
          <>
            <Button variant="outline" icon={ExternalLink} href={d.url}>{t('Buka website', 'Open website')}</Button>
            {d.type !== 'primary' && <Button variant="danger-outline" icon={Trash2} onClick={() => setDeleting(true)}>{t('Hapus', 'Delete')}</Button>}
          </>
        }
      />
      <Tabs defaultValue="settings">
        <TabsList>
          <TabsTrigger value="settings">{t('Pengaturan', 'Settings')}</TabsTrigger>
          <TabsTrigger value="check" icon={ShieldCheck}>{t('Status & cek', 'Status & check')}</TabsTrigger>
          {staff && !isAlias && <TabsTrigger value="nginx" icon={FileCode2}>{t('Konfigurasi server', 'Server config')}</TabsTrigger>}
        </TabsList>

        <TabsContent value="settings" className="grid gap-6 pt-6">
          {isAlias ? (
            <Alert tone="info" title={t('Alias mengikuti situs utamanya', 'Alias follows its main site')}>
              {t('Folder, PHP, HTTPS dan mode perawatan diatur di domain ', 'Folder, PHP, HTTPS and maintenance mode are set on the domain ')}
              {d.parent_id ? <Link className="font-semibold text-primary-text hover:underline" to={hostingPath(accountId, `domains/${d.parent_id}`)}>{d.parent_name ?? d.site_name}</Link> : <strong>{d.parent_name ?? d.site_name}</strong>}.
            </Alert>
          ) : (
            <SettingsForm key={`${d.id}-${d.updated_at}`} d={d} url={url} accountId={accountId} />
          )}
          <Card>
            <CardHeader title={t('Ringkasan', 'Overview')} />
            <CardContent>
              <KeyValueList
                columns={2}
                items={[
                  { label: t('Alamat', 'Address'), value: d.url, mono: true, copy: d.url },
                  { label: t('Jenis', 'Type'), value: tm(TYPE_META[d.type].label) },
                  { label: t('Folder dokumen', 'Document root'), value: `~/${d.document_root}`, mono: true, copy: `~/${d.document_root}` },
                  { label: 'SSL', value: d.ssl_enabled ? <Badge tone="success" icon={Lock}>{t('Aktif', 'Active')}</Badge> : <Badge tone="neutral">{t('Belum ada', 'None yet')}</Badge> },
                  { label: t('Situs induk', 'Parent site'), value: d.parent_name ?? '–', hidden: d.type === 'primary' || d.type === 'addon' },
                  { label: t('Subdomain', 'Subdomains'), value: nameList(d.subdomains), hidden: isAlias },
                  { label: t('Alias', 'Aliases'), value: nameList(d.aliases), hidden: isAlias },
                  { label: t('Dibuat', 'Created'), value: formatDateTime(d.created_at) },
                ]}
              />
            </CardContent>
          </Card>
          <div className="grid gap-4 sm:grid-cols-2">
            {!isAlias && (
              <Card interactive>
                <CardContent className="flex flex-wrap items-center gap-3">
                  <Wrench className="size-5 text-warning" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{t('Mode perawatan', 'Maintenance mode')}</p>
                    <p className="text-sm text-fg-muted">{d.maintenance?.enabled ? t('Sedang aktif', 'Currently on') : t('Tampilkan halaman “sedang dirawat” saat Anda memperbarui website.', 'Show a “back soon” page while you update the website.')}</p>
                  </div>
                  <Button variant="outline" size="sm" to={`${hostingPath(accountId, 'maintenance')}?domain=${d.id}`}>{t('Atur', 'Set up')}</Button>
                </CardContent>
              </Card>
            )}
            {canRedirect && hasPage('hosting', 'redirects') && (
              <Card interactive>
                <CardContent className="flex flex-wrap items-center gap-3">
                  <ArrowRightLeft className="size-5 text-info" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{t('Pengalihan', 'Redirects')}</p>
                    <p className="text-sm text-fg-muted">{d.redirect_count ? t(`${d.redirect_count} aturan pengalihan di domain ini.`, `${d.redirect_count} redirect rules on this domain.`) : t('Belum ada aturan pengalihan.', 'No redirect rules yet.')}</p>
                  </div>
                  <Button variant="outline" size="sm" to={`${hostingPath(accountId, 'redirects')}?domain=${d.id}`}>{t('Kelola', 'Manage')}</Button>
                </CardContent>
              </Card>
            )}
          </div>
        </TabsContent>

        <TabsContent value="check" className="pt-6">
          <Card>
            <CardHeader title={t('Apakah domain ini tersaji?', 'Is this domain served?')} description={t('Memeriksa apakah domain mengarah ke server ini dan website-nya menjawab.', 'Checks whether the domain points to this server and the website answers.')} />
            <CardContent>
              <CheckResult probe={check.data} checking={check.isPending} onRecheck={() => check.mutate()} />
            </CardContent>
          </Card>
        </TabsContent>

        {staff && !isAlias && (
          <TabsContent value="nginx" className="pt-6"><NginxView url={url} /></TabsContent>
        )}
      </Tabs>
      <DeleteDomainDialog
        domain={deleting ? d : null}
        accountId={accountId}
        children={[...(d.subdomains ?? []), ...(d.aliases ?? [])]}
        onClose={() => setDeleting(false)}
        onDeleted={() => navigate(back.to)}
      />
    </div>
  );
}

function SettingsForm({ d, url, accountId }: { d: Detail; url: string; accountId: number }) {
  const summaryQ = useApi<DomainListResponse>(`${base(accountId)}/domains`, { params: { perPage: 1 } });
  const summary = summaryQ.data?.summary;
  const form = useForm({
    document_root: d.document_root,
    php_version: d.php_version ?? '',
    force_https: d.force_https,
    www_mode: d.www_mode as WwwMode,
  });
  const save = useApiMutation<Record<string, unknown>, Detail & { warnings?: string[] }>({
    method: 'PATCH',
    url,
    invalidate: [`${base(accountId)}/domains`],
    errorToast: false,
    success: { id: 'Berhasil menyimpan pengaturan domain', en: 'Domain settings saved' },
  });
  const v = form.values;
  const sslPage = hasPage('hosting', 'ssl');
  const php = summary?.php_versions ?? [];
  const phpOptions = [
    { value: '', label: t(`Ikuti akun (PHP ${summary?.account_php_version ?? d.effective_php_version ?? ''})`, `Follow account (PHP ${summary?.account_php_version ?? d.effective_php_version ?? ''})`) },
    ...php.map((p) => ({ value: p, label: `PHP ${p}` })),
  ];
  if (v.php_version && !php.includes(v.php_version)) phpOptions.push({ value: v.php_version, label: `PHP ${v.php_version}` });

  return (
    <>
      <SectionStack>
        <Section title={t('Folder website', 'Website folder')} description={t('Tempat file website ini disimpan di akun hosting Anda.', 'Where this website’s files are stored in your hosting account.')}>
          <FormField label={t('Folder dokumen', 'Document root')} hint={t('Relatif terhadap folder utama akun. Jika folder belum ada, akan dibuat.', 'Relative to your account home. Created if it does not exist.')} error={form.errors.document_root}>
            <DocRootPicker accountId={accountId} value={v.document_root} invalid={!!form.errors.document_root} onChange={(x) => form.setValue('document_root', x)} />
          </FormField>
        </Section>
        <Section title="PHP" description={t('Versi PHP yang menjalankan website ini.', 'The PHP version that runs this website.')}>
          <FormField label={t('Versi PHP', 'PHP version')} error={form.errors.php_version}>
            <Select value={v.php_version} onChange={(e) => form.setValue('php_version', e.target.value)} options={phpOptions} />
          </FormField>
        </Section>
        <Section title={t('Alamat & keamanan', 'Address & security')} description={t('Atur bagaimana pengunjung diarahkan ke website Anda.', 'Control how visitors are routed to your website.')}>
          <div className="grid gap-5">
            <div className="grid gap-2">
              <Switch
                {...form.bindCheck('force_https')}
                label={t('Selalu gunakan HTTPS', 'Always use HTTPS')}
                description={t('Pengunjung yang membuka http:// otomatis dialihkan ke https:// yang aman.', 'Visitors opening http:// are automatically sent to the secure https://.')}
              />
              {!d.ssl_enabled && (
                <Alert tone="warning" icon={AlertTriangle}>
                  {t('Domain ini belum punya sertifikat SSL, jadi pengaturan ini baru berlaku setelah sertifikat terpasang. ', 'This domain has no SSL certificate yet, so this setting only takes effect once one is installed. ')}
                  {sslPage && <Button variant="link" size="sm" to={hostingPath(accountId, 'ssl')}>{t('Buka pengaturan SSL', 'Open SSL settings')}</Button>}
                </Alert>
              )}
            </div>
            {d.type !== 'subdomain' && (
              <FormField label={t('www atau tanpa www', 'www or non-www')} hint={t('Pilih satu alamat utama agar tidak ada dua versi website di mesin pencari.', 'Pick one canonical address so search engines do not see two versions of the site.')} error={form.errors.www_mode}>
                <RadioGroup
                  variant="cards"
                  columns={3}
                  value={v.www_mode}
                  onValueChange={(x) => form.setValue('www_mode', x as WwwMode)}
                  options={WWW_OPTIONS.map((o) => ({ value: o.value, label: o.label, description: { id: o.description.id.replace(/domain\.id/g, d.name), en: o.description.en.replace(/domain\.id/g, d.name) } }))}
                />
              </FormField>
            )}
          </div>
        </Section>
      </SectionStack>
      <SaveBar
        dirty={form.dirty}
        saving={form.submitting}
        onReset={() => form.reset()}
        onSave={form.handleSubmit(async (x) => {
          const body: Record<string, unknown> = {};
          if (x.document_root !== d.document_root) body.document_root = x.document_root;
          if (x.php_version !== (d.php_version ?? '')) body.php_version = x.php_version || null;
          if (x.force_https !== d.force_https) body.force_https = x.force_https;
          if (d.type !== 'subdomain' && x.www_mode !== d.www_mode) body.www_mode = x.www_mode;
          const res = await save.mutateAsync(body);
          showWarnings(res);
        })}
      />
    </>
  );
}

function NginxView({ url }: { url: string }) {
  const q = useApi<{ domain: string; site: string; path: string; config: string }>(`${url}/nginx`);
  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <Card>
      <CardHeader title={t('Konfigurasi nginx', 'nginx configuration')} description={t('Hanya untuk staf. Hasil render otomatis, jangan diedit manual.', 'Staff only. Rendered automatically, do not edit by hand.')} />
      <CardContent className="grid gap-3">
        <p className="font-mono text-xs text-fg-muted">{q.data.path}</p>
        <CodeBlock code={q.data.config} maxHeight="30rem" />
      </CardContent>
    </Card>
  );
}
