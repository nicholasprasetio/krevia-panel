import { useNavigate } from 'react-router';
import { ExternalLink, Mail, Users } from 'lucide-react';
import { useState } from 'react';
import { Badge, DataTable, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, type Column } from '@/components/ui';
import { formatNumber } from '@/lib/format';
import { StorageCell } from '../components/StorageCell';
import { t } from '@/lib/i18n';
import { hostingPath } from '@/lib/modules';
import { useListQuery } from '@/lib/query';
import type { AdminMailbox } from '../api';

interface AccountRow { account_id: number; username: string; primary_domain: string; mailboxes: number; forwarders: number; lists: number; usage_mb: number; quota_mb: number; usage_percent: number }

export default function AdminMailboxes() {
  const [tab, setTab] = useState('mailboxes');
  return (
    <div className="grid gap-6">
      <PageHeader icon={Mail} title={t('Email Pelanggan', 'Customer Email')} description={t('Cari semua kotak surat dan lihat pemakaian email per akun hosting.', 'Search every mailbox and see email usage per hosting account.')} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="mailboxes" icon={Mail}>{t('Semua kotak surat', 'All mailboxes')}</TabsTrigger>
          <TabsTrigger value="accounts" icon={Users}>{t('Per akun hosting', 'Per hosting account')}</TabsTrigger>
        </TabsList>
        <TabsContent value="mailboxes" className="pt-6"><Mailboxes /></TabsContent>
        <TabsContent value="accounts" className="pt-6"><Accounts /></TabsContent>
      </Tabs>
    </div>
  );
}

function Mailboxes() {
  const navigate = useNavigate();
  const list = useListQuery<AdminMailbox>('/api/admin/email/mailboxes', { perPage: 20 });
  const columns: Column<AdminMailbox>[] = [
    { key: 'address', header: t('Alamat email', 'Email address'), sortable: 'address', primary: true, render: (m) => <span className="font-medium">{m.address}</span> },
    { key: 'account', header: t('Akun hosting', 'Hosting account'), sortable: 'account', render: (m) => <span className="font-mono text-xs">{m.account_username}</span> },
    { key: 'usage', header: t('Penyimpanan', 'Storage'), sortable: 'usage', render: (m) => <StorageCell used={m.usage_mb} quota={m.quota_mb} percent={m.usage_percent} /> },
    { key: 'status', header: t('Status', 'Status'), hideOnMobile: true, render: (m) => (!m.login_enabled ? <Badge tone="warning" size="sm">{t('Login mati', 'Login off')}</Badge> : <Badge tone="success" size="sm" dot>{t('Aktif', 'Active')}</Badge>) },
  ];
  return (
    <DataTable list={list} columns={columns} searchable searchPlaceholder={t('Cari alamat atau akun…', 'Search address or account…')}
      rowHref={(m) => hostingPath(m.account_id, 'email')}
      rowActions={(m) => [{ label: t('Buka di area hosting', 'Open in hosting area'), icon: ExternalLink, onSelect: () => navigate(hostingPath(m.account_id, 'email')) }]}
      empty={{ icon: Mail, title: t('Belum ada kotak surat', 'No mailboxes yet'), description: t('Kotak surat yang dibuat pelanggan akan tampil di sini.', 'Mailboxes customers create will show up here.') }} />
  );
}

function Accounts() {
  const list = useListQuery<AccountRow>('/api/admin/email/accounts', { perPage: 20 });
  const columns: Column<AccountRow>[] = [
    { key: 'username', header: t('Akun hosting', 'Hosting account'), sortable: 'username', primary: true, render: (a) => <div><div className="font-medium">{a.username}</div><div className="text-xs text-fg-muted">{a.primary_domain}</div></div> },
    { key: 'mailboxes', header: t('Kotak surat', 'Mailboxes'), sortable: 'mailboxes', align: 'right', render: (a) => formatNumber(a.mailboxes) },
    { key: 'forwarders', header: t('Penerusan', 'Forwarders'), align: 'right', hideOnMobile: true, render: (a) => formatNumber(a.forwarders) },
    { key: 'lists', header: t('Milis', 'Lists'), align: 'right', hideOnMobile: true, render: (a) => formatNumber(a.lists) },
    { key: 'usage', header: t('Penyimpanan', 'Storage'), sortable: 'usage', render: (a) => <StorageCell used={a.usage_mb} quota={a.quota_mb} percent={a.usage_percent} /> },
  ];
  return (
    <DataTable list={list} columns={columns} searchable searchPlaceholder={t('Cari akun…', 'Search accounts…')} rowHref={(a) => hostingPath(a.account_id, 'email')}
      empty={{ icon: Users, title: t('Belum ada akun', 'No accounts yet'), description: t('Akun hosting yang punya email akan tampil di sini.', 'Hosting accounts with email will show up here.') }} />
  );
}
