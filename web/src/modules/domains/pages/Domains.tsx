import { ArrowRightLeft, ExternalLink, Globe, Lock, Plus, ShieldCheck, Trash2, Wrench, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Alert, Badge, Button, DataTable, PageHeader, Tabs, TabsList, TabsTrigger, UsageMeter, type Column } from '@/components/ui';
import { t, tm } from '@/lib/i18n';
import { hostingPath, useAccount, useAccountId } from '@/lib/modules';
import { useListQuery } from '@/lib/query';
import { base, TYPE_META, type Domain, type DomainListResponse, type DomainType } from '../api';
import { CheckDialog } from '../components/CheckDialog';
import { CreateDomainDialog } from '../components/CreateDomainDialog';
import { DeleteDomainDialog } from '../components/DeleteDomainDialog';
import { StateBadge, TypeBadge } from '../components/DomainBadges';

const TYPES: ('' | DomainType)[] = ['', 'primary', 'addon', 'subdomain', 'alias'];

export default function Domains() {
  const accountId = useAccountId();
  const { account } = useAccount();
  const navigate = useNavigate();
  const list = useListQuery<Domain>(`${base(accountId)}/domains`, { perPage: 25, type: '', status: '' });
  const all = useListQuery<Domain>(`${base(accountId)}/domains`, { perPage: 200 });
  const summary = (list.data as DomainListResponse | undefined)?.summary ?? (all.data as DomainListResponse | undefined)?.summary;
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Domain | null>(null);
  const [checking, setChecking] = useState<Domain | null>(null);
  const type = String(list.params.type ?? '');
  const detail = (d: Domain) => hostingPath(accountId, `domains/${d.id}`);

  const columns: Column<Domain>[] = [
    {
      key: 'name', header: t('Domain', 'Domain'), sortable: true, primary: true,
      render: (d) => (
        <div className="grid gap-1">
          <span className="font-medium text-fg">{d.name}</span>
          <span className="flex flex-wrap items-center gap-1.5"><TypeBadge type={d.type} />{d.parent_name && d.type !== 'primary' && <span className="text-xs text-fg-subtle">→ {d.parent_name}</span>}</span>
        </div>
      ),
    },
    { key: 'document_root', header: t('Folder dokumen', 'Document root'), mono: true, hideBelowLg: true, render: (d) => <span className="text-xs">~/{d.document_root}</span> },
    { key: 'php', header: 'PHP', hideBelowLg: true, render: (d) => (d.type === 'alias' ? <span className="text-fg-subtle">–</span> : <span>{d.effective_php_version ?? '–'}{d.php_version === null && <span className="ml-1 text-xs text-fg-subtle">{t('(akun)', '(account)')}</span>}</span>) },
    {
      key: 'ssl', header: 'HTTPS',
      render: (d) => d.ssl_enabled
        ? <Badge tone="success" icon={Lock}>{d.force_https ? t('Paksa HTTPS', 'Forced') : 'SSL'}</Badge>
        : <Badge tone="neutral">{t('Belum ada SSL', 'No SSL')}</Badge>,
    },
    { key: 'redirects', header: t('Pengalihan', 'Redirects'), sortable: true, align: 'right', hideBelowLg: true, render: (d) => d.redirect_count || <span className="text-fg-subtle">0</span> },
    { key: 'state', header: t('Status', 'Status'), render: (d) => <StateBadge state={d.state} /> },
  ];

  const used = summary?.used;
  const limits = summary?.limits;
  const features = account?.features;
  const hasAnyFeature = !features || ['domains', 'subdomains', 'aliases'].some((f) => features.includes(f));
  const has = (f: string) => !features || features.includes(f);
  // Only show a usage meter for domain kinds the package actually allows.
  const meters = used && limits ? [
    { key: 'addon', feature: 'domains', label: t('Domain tambahan', 'Addon domains'), value: used.addon, limit: limits.addon },
    { key: 'subdomain', feature: 'subdomains', label: t('Subdomain', 'Subdomains'), value: used.subdomain, limit: limits.subdomain },
    { key: 'alias', feature: 'aliases', label: t('Alias', 'Aliases'), value: used.alias, limit: limits.alias },
  ].filter((m) => has(m.feature)) : [];

  return (
    <div className="grid grid-cols-1 gap-6">
      <PageHeader
        icon={Globe}
        title={t('Domain', 'Domains')}
        description={t('Semua nama domain, subdomain dan alias di akun hosting Anda dalam satu daftar.', 'All domain names, subdomains and aliases of your hosting account in one list.')}
        actions={hasAnyFeature && <Button icon={Plus} onClick={() => setCreating(true)}>{t('Tambah domain', 'Add domain')}</Button>}
      />
      {meters.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-3">
          {meters.map((m) => (
            <UsageMeter key={m.key} className="rounded-xl border border-line bg-surface p-4 shadow-xs" unit="count" label={m.label} value={m.value} limit={m.limit} />
          ))}
        </div>
      )}
      {summary && summary.server_ip && (
        <Alert tone="info" title={t('Mengarahkan domain ke hosting ini', 'Pointing a domain to this hosting')}>
          {t('Di tempat Anda membeli domain, arahkan ', 'Where you bought the domain, point the ')}
          <strong>A record</strong>{t(' ke ', ' to ')}<span className="font-mono">{summary.server_ip}</span>
          {summary.nameservers?.length ? <>{t(', atau ganti nameserver menjadi ', ', or change the nameservers to ')}<span className="font-mono">{summary.nameservers.join(', ')}</span></> : null}.
        </Alert>
      )}
      <Tabs value={type} onValueChange={(v) => list.setParams({ type: v })}>
        <TabsList variant="pills" className="max-w-full overflow-x-auto">
          {TYPES.map((x) => (
            <TabsTrigger key={x || 'all'} value={x}>{x ? tm(TYPE_META[x].label) : t('Semua', 'All')}</TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <DataTable
        list={list}
        columns={columns.filter((c) => c.key !== 'redirects' || has('redirects'))}
        searchable
        searchPlaceholder={t('Cari domain…', 'Search domains…')}
        rowHref={detail}
        rowActions={(d) => [
          { label: t('Kelola', 'Manage'), icon: Settings2, onSelect: () => navigate(detail(d)) },
          { label: t('Cek apakah tersaji', 'Check if served'), icon: ShieldCheck, onSelect: () => setChecking(d) },
          { label: t('Buka website', 'Open website'), icon: ExternalLink, onSelect: () => window.open(d.url, '_blank', 'noopener') },
          { label: t('Mode perawatan', 'Maintenance mode'), icon: Wrench, hidden: d.type === 'alias', onSelect: () => navigate(`${hostingPath(accountId, 'maintenance')}?domain=${d.id}`) },
          { label: t('Pengalihan', 'Redirects'), icon: ArrowRightLeft, hidden: !!features && !features.includes('redirects'), onSelect: () => navigate(`${hostingPath(accountId, 'redirects')}?domain=${d.id}`) },
          { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, hidden: d.type === 'primary', onSelect: () => setDeleting(d) },
        ]}
        empty={{
          icon: Globe,
          title: t('Belum ada domain', 'No domains yet'),
          description: t('Tambahkan domain tambahan, subdomain atau alias untuk menjalankan lebih dari satu website di akun ini.', 'Add an addon domain, subdomain or alias to run more than one website on this account.'),
          action: <Button icon={Plus} onClick={() => setCreating(true)}>{t('Tambah domain', 'Add domain')}</Button>,
        }}
      />
      <CreateDomainDialog
        open={creating}
        onOpenChange={setCreating}
        accountId={accountId}
        summary={summary}
        sites={all.items}
        features={features}
        onCreated={(d) => navigate(detail(d))}
      />
      <DeleteDomainDialog domain={deleting} accountId={accountId} onClose={() => setDeleting(null)} />
      <CheckDialog domain={checking} accountId={accountId} onClose={() => setChecking(null)} />
    </div>
  );
}
