import { useNavigate } from 'react-router';
import { Filter, Gauge, Globe, Inbox, KeyRound, Mail, MailOpen, Plus, Reply, Smartphone, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Alert, Badge, Button, DataTable, PageHeader, Select, UsageMeter, type Column } from '@/components/ui';
import { formatNumber } from '@/lib/format';
import { StorageCell } from '../components/StorageCell';
import { t } from '@/lib/i18n';
import { hostingPath } from '@/lib/modules';
import { useListQuery } from '@/lib/query';
import { errorMessage } from '@/lib/api';
import { AccessDialog, ConnectDialog, CreateMailboxDialog, DeleteMailboxDialog, PasswordDialog } from '../components/MailboxDialogs';
import { openWebmail, useEmailBase, useOverview, type Mailbox } from '../api';

export default function EmailAccounts() {
  const navigate = useNavigate();
  const { accountId, base } = useEmailBase();
  const overview = useOverview();
  const ov = overview.data;
  const list = useListQuery<Mailbox>(`${base}/mailboxes`, { perPage: 20, domain: '' });
  const [creating, setCreating] = useState(false);
  const [pw, setPw] = useState<Mailbox | null>(null);
  const [access, setAccess] = useState<Mailbox | null>(null);
  const [connect, setConnect] = useState<Mailbox | null>(null);
  const [del, setDel] = useState<Mailbox | null>(null);
  const limitReached = !!ov && ov.mailboxes.limit > 0 && ov.mailboxes.used >= ov.mailboxes.limit;
  const remoteDomains = (ov?.domains ?? []).filter((d) => d.effective_routing === 'remote' && d.mailboxes > 0);

  const columns: Column<Mailbox>[] = [
    {
      key: 'address', header: t('Alamat email', 'Email address'), sortable: 'address', primary: true,
      render: (m) => (
        <div className="min-w-0">
          <div className="truncate font-medium">{m.address}</div>
          <div className="mt-0.5 flex flex-wrap gap-1">
            {!m.login_enabled && <Badge tone="warning" size="sm">{t('Login dimatikan', 'Login off')}</Badge>}
            {!m.incoming_enabled && <Badge tone="warning" size="sm">{t('Tidak menerima', 'Not receiving')}</Badge>}
            {!m.outgoing_enabled && <Badge tone="warning" size="sm">{t('Tidak mengirim', 'Not sending')}</Badge>}
            {m.has_autoresponder && <Badge tone="info" size="sm">{t('Balasan otomatis', 'Autoresponder')}</Badge>}
          </div>
        </div>
      ),
    },
    {
      key: 'usage', header: t('Penyimpanan', 'Storage'), sortable: 'usage', width: '260px',
      render: (m) => <StorageCell used={m.usage_mb} quota={m.quota_mb} percent={m.usage_percent} />,
    },
    { key: 'message_count', header: t('Pesan', 'Messages'), align: 'right', hideOnMobile: true, render: (m) => formatNumber(m.message_count) },
    {
      key: 'open', header: '', align: 'right', hideOnMobile: true, width: '140px',
      render: (m) => (
        <Button size="xs" variant="outline" icon={MailOpen} disabled={!m.login_enabled}
          onClick={(e) => { e.stopPropagation(); openWebmail(base, m.id).catch((err) => toast.error(errorMessage(err))); }}>
          {t('Buka webmail', 'Open webmail')}
        </Button>
      ),
    },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Mail}
        title={t('Akun Email', 'Email Accounts')}
        description={t('Buat alamat email profesional untuk domain Anda, atur kuota, dan hubungkan ke HP atau komputer.', 'Create professional email addresses for your domains, set quotas and connect them to your phone or computer.')}
        actions={<Button icon={Plus} disabled={limitReached} onClick={() => setCreating(true)}>{t('Buat akun email', 'Create email account')}</Button>}
      />
      {ov && (
        <div className="grid gap-4 sm:grid-cols-2">
          <UsageMeter label={t('Akun email', 'Email accounts')} value={ov.mailboxes.used} limit={ov.mailboxes.limit} unit="count" icon={Mail} />
          <UsageMeter label={t('Penyimpanan terpakai', 'Storage used')} value={ov.disk_used_mb} limit={ov.disk_allocated_mb} unit="mb" icon={Inbox} to={hostingPath(accountId, 'email/usage')} />
        </div>
      )}
      {limitReached && (
        <Alert tone="warning" title={t('Batas akun email tercapai', 'Email account limit reached')}>
          {t('Paket Anda tidak bisa menambah akun email lagi. Hapus akun yang tidak terpakai atau tingkatkan paket.', 'Your package cannot add more email accounts. Delete unused ones or upgrade your package.')}
        </Alert>
      )}
      {remoteDomains.length > 0 && (
        <Alert tone="info" title={t('Email diterima di server lain', 'Mail is received on another server')}>
          {t(`Domain ${remoteDomains.map((d) => d.domain).join(', ')} diatur memakai server email lain, jadi email tidak masuk ke sini. Cek di Perutean Email.`, `${remoteDomains.map((d) => d.domain).join(', ')} uses another mail server, so mail does not arrive here. Check Email Routing.`)}
        </Alert>
      )}
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari alamat…', 'Search addresses…')}
        caption={t('Daftar akun email', 'Email accounts')}
        toolbar={(ov?.domains.length ?? 0) > 1 ? (
          <Select aria-label={t('Filter domain', 'Filter by domain')} className="w-40 sm:w-52" value={String(list.params.domain ?? '')} onChange={(e) => list.setParams({ domain: e.target.value })}
            placeholder={t('Semua domain', 'All domains')} options={ov!.domains.map((d) => ({ value: d.domain, label: d.domain }))} />
        ) : undefined}
        onRowClick={(m) => setConnect(m)}
        rowActions={(m) => [
          { label: t('Buka webmail', 'Open webmail'), icon: MailOpen, disabled: !m.login_enabled, onSelect: () => openWebmail(base, m.id).catch((err) => toast.error(errorMessage(err))) },
          { label: t('Hubungkan perangkat', 'Connect devices'), icon: Smartphone, onSelect: () => setConnect(m) },
          { label: t('Ganti kata sandi', 'Change password'), icon: KeyRound, onSelect: () => setPw(m), separator: true },
          { label: t('Kuota & akses', 'Quota & access'), icon: Gauge, onSelect: () => setAccess(m) },
          // Shortcuts only when the package includes the feature (otherwise the page says "not in your package").
          ...(ov?.features.filters !== false ? [{ label: t('Filter email', 'Email filters'), icon: Filter, onSelect: () => navigate(`${hostingPath(accountId, 'email/filters')}?mailbox=${m.id}`) }] : []),
          ...(ov?.features.autoresponders !== false ? [{ label: t('Balasan otomatis', 'Autoresponder'), icon: Reply, onSelect: () => navigate(`${hostingPath(accountId, 'email/autoresponders')}?mailbox=${m.id}`) }] : []),
          { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, onSelect: () => setDel(m) },
        ]}
        empty={{
          icon: Inbox,
          title: t('Belum ada akun email', 'No email accounts yet'),
          description: t('Alamat seperti info@domainanda.id membuat bisnis Anda terlihat lebih profesional dan dipercaya pelanggan.', 'An address like info@yourdomain.id makes your business look more professional and trustworthy.'),
          action: <Button icon={Plus} onClick={() => setCreating(true)}>{t('Buat akun email', 'Create email account')}</Button>,
          secondary: (ov?.domains.length ?? 1) === 0 ? <Button variant="outline" icon={Globe} to={hostingPath(accountId, 'domains')}>{t('Tambah domain dulu', 'Add a domain first')}</Button> : undefined,
        }}
      />
      <CreateMailboxDialog open={creating} onOpenChange={setCreating} overview={ov} />
      <PasswordDialog mailbox={pw} onClose={() => setPw(null)} />
      <AccessDialog mailbox={access} onClose={() => setAccess(null)} cap={ov?.quota_per_mailbox_max_mb ?? 0} />
      <ConnectDialog mailbox={connect} onClose={() => setConnect(null)} />
      <DeleteMailboxDialog mailbox={del} onClose={() => setDel(null)} />
    </div>
  );
}
