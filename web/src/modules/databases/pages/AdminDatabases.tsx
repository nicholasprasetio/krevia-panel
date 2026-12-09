import { Database as DbIcon, Globe, KeyRound, RefreshCw, Trash2, Users } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge, Button, DataTable, ErrorState, FormDialog, FormField, Input, PageHeader, StatCard, StatusBadge, Switch, Tabs, TabsContent, TabsList, TabsTrigger, type Column } from '@/components/ui';
import { formatBytes, formatDate, formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath, hasPage } from '@/lib/modules';
import { invalidate, useApiMutation, useListQuery } from '@/lib/query';
import { ENGINE_LABEL, type Engine } from '../api';

const BASE = '/api/admin/databases';

interface AdminDb {
  id: number; engine: Engine; name: string; charset: string; collation: string | null; size_bytes: number; tables_count: number;
  size_updated_at: string | null; created_at: string; account_id: number; account_username: string; primary_domain: string | null; owner_username: string | null;
}
interface AdminUser { id: number; engine: Engine; username: string; locked: boolean; created_at: string; password_changed_at: string | null; account_id: number; account_username: string; databases: number | unknown[] }
interface AdminHost { id: number; engine: Engine; host: string; note: string | null; created_at: string; account_id: number; account_username: string }
interface Totals { mysql?: { databases: number; size_bytes: number }; postgresql?: { databases: number; size_bytes: number } }

function AccountLink({ id, name }: { id: number; name: string }) {
  if (!hasPage('admin', `accounts/${id}`)) return <span className="font-medium">{name}</span>;
  return <Link to={adminPath(`accounts/${id}`)} className="font-medium text-primary-text hover:underline">{name}</Link>;
}

const EngineBadge = ({ e }: { e: Engine }) => <Badge tone={e === 'mysql' ? 'info' : 'primary'} size="sm">{ENGINE_LABEL[e]}</Badge>;

const engineFilter = (value: string, onChange: (v: string) => void) => (
  <div className="flex gap-1" role="group" aria-label={t('Jenis database', 'Database engine')}>
    {[['', t('Semua', 'All')], ['mysql', 'MariaDB'], ['postgresql', 'PostgreSQL']].map(([v, l]) => (
      <Button key={v} size="sm" variant={value === v ? 'secondary' : 'ghost'} aria-pressed={value === v} onClick={() => onChange(v)}>{l}</Button>
    ))}
  </div>
);

export default function AdminDatabases() {
  const [tab, setTab] = useState('databases');
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={DbIcon}
        title={t('Database pelanggan', 'Customer databases')}
        description={t('Semua database MariaDB dan PostgreSQL milik akun hosting yang Anda kelola.', 'All MariaDB and PostgreSQL databases of the hosting accounts you manage.')}
      />
      <Tabs value={tab} onValueChange={setTab} className="min-w-0">
        <TabsList>
          <TabsTrigger value="databases" icon={DbIcon}>{t('Database', 'Databases')}</TabsTrigger>
          <TabsTrigger value="users" icon={Users}>{t('Pengguna database', 'Database users')}</TabsTrigger>
          <TabsTrigger value="remote" icon={Globe}>{t('Akses jarak jauh', 'Remote access')}</TabsTrigger>
        </TabsList>
        <TabsContent value="databases" className="pt-6"><DatabasesTab /></TabsContent>
        <TabsContent value="users" className="pt-6"><UsersTab /></TabsContent>
        <TabsContent value="remote" className="pt-6"><RemoteTab /></TabsContent>
      </Tabs>
    </div>
  );
}

function DatabasesTab() {
  const list = useListQuery<AdminDb>(BASE, { perPage: 20, sort: 'created', order: 'desc', engine: '' });
  const totals = (list.data as { totals?: Totals } | undefined)?.totals;
  const [deleting, setDeleting] = useState<AdminDb | null>(null);

  const columns: Column<AdminDb>[] = [
    { key: 'name', header: t('Database', 'Database'), sortable: true, primary: true, render: (d) => (
      <div className="min-w-0"><span className="font-medium font-mono text-sm">{d.name}</span><div className="text-xs text-fg-muted">{d.charset}{d.collation ? ` · ${d.collation}` : ''}</div></div>
    ) },
    { key: 'engine', header: t('Jenis', 'Engine'), sortable: true, render: (d) => <EngineBadge e={d.engine} /> },
    { key: 'account', header: t('Akun hosting', 'Hosting account'), sortable: true, render: (d) => (
      <div className="min-w-0"><AccountLink id={d.account_id} name={d.account_username} /><div className="text-xs text-fg-muted">{d.primary_domain ?? ''}</div></div>
    ) },
    { key: 'size', header: t('Ukuran', 'Size'), sortable: 'size', align: 'right', render: (d) => formatBytes(d.size_bytes) },
    { key: 'tables_count', header: t('Tabel', 'Tables'), align: 'right', hideBelowLg: true, render: (d) => formatNumber(d.tables_count) },
    { key: 'created', header: t('Dibuat', 'Created'), sortable: 'created', hideBelowLg: true, render: (d) => formatDate(d.created_at) },
  ];

  if (list.error && !list.data) return <ErrorState error={list.error} onRetry={list.refetch} />;
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="MariaDB" icon={DbIcon} value={totals?.mysql ? formatNumber(totals.mysql.databases) : '-'} hint={totals?.mysql ? formatBytes(totals.mysql.size_bytes) : undefined} loading={list.isLoading} />
        <StatCard label="PostgreSQL" icon={DbIcon} value={totals?.postgresql ? formatNumber(totals.postgresql.databases) : '-'} hint={totals?.postgresql ? formatBytes(totals.postgresql.size_bytes) : undefined} loading={list.isLoading} />
      </div>
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari database, akun, atau domain…', 'Search database, account or domain…')}
        toolbar={engineFilter(String(list.params.engine ?? ''), (v) => list.setParams({ engine: v } as never))}
        rowActions={(d) => [{ label: t('Hapus database', 'Delete database'), icon: Trash2, danger: true, onSelect: () => setDeleting(d) }]}
        empty={{ icon: DbIcon, title: t('Belum ada database', 'No databases yet'), description: t('Database yang dibuat pelanggan akan muncul di sini.', 'Databases created by customers will show up here.') }}
      />
      <AdminDeleteDialog db={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}

function AdminDeleteDialog({ db, onClose }: { db: AdminDb | null; onClose: () => void }) {
  const [typed, setTyped] = useState('');
  const [dropUsers, setDropUsers] = useState(false);
  const del = useApiMutation<AdminDb, { dropped_users?: string[] }>({
    method: 'DELETE',
    url: (d) => `${BASE}/${d.id}${dropUsers ? '?drop_users=1' : ''}`,
    invalidate: [BASE],
    success: (res) => res.dropped_users?.length
      ? { id: `Berhasil menghapus database dan ${res.dropped_users.length} pengguna`, en: `Database and ${res.dropped_users.length} user(s) deleted` }
      : { id: 'Berhasil menghapus database', en: 'Database deleted' },
  });
  return (
    <FormDialog
      open={!!db}
      onOpenChange={(v) => { if (!v) { onClose(); setTyped(''); setDropUsers(false); } }}
      danger
      title={db ? t(`Hapus ${db.name}?`, `Delete ${db.name}?`) : ''}
      description={db ? t(`Seluruh data di database milik akun ${db.account_username} terhapus permanen dan tidak bisa dikembalikan.`, `All data in this database of account ${db.account_username} is permanently deleted and cannot be recovered.`) : undefined}
      submitLabel={t('Hapus database', 'Delete database')}
      submitDisabled={!db || typed !== db.name}
      submitting={del.isPending}
      onSubmit={async () => { if (!db) return; await del.mutateAsync(db); onClose(); setTyped(''); setDropUsers(false); }}
    >
      <div className="grid gap-4">
        <Switch checked={dropUsers} onCheckedChange={setDropUsers} label={t('Hapus juga pengguna yang tidak punya database lain', 'Also delete users left without any database')} />
        <FormField label={t(`Ketik ${db?.name ?? ''} untuk melanjutkan`, `Type ${db?.name ?? ''} to continue`)} required>
          <Input mono autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </FormField>
      </div>
    </FormDialog>
  );
}

function UsersTab() {
  const list = useListQuery<AdminUser>(`${BASE}/users`, { perPage: 20, engine: '' });
  const columns: Column<AdminUser>[] = [
    { key: 'username', header: t('Pengguna', 'User'), primary: true, render: (u) => <span className="font-mono text-sm font-medium">{u.username}</span> },
    { key: 'engine', header: t('Jenis', 'Engine'), render: (u) => <EngineBadge e={u.engine} /> },
    { key: 'account', header: t('Akun hosting', 'Hosting account'), render: (u) => <AccountLink id={u.account_id} name={u.account_username} /> },
    { key: 'databases', header: t('Database', 'Databases'), align: 'right', hideOnMobile: true, render: (u) => formatNumber(Array.isArray(u.databases) ? u.databases.length : u.databases) },
    { key: 'locked', header: t('Status', 'Status'), render: (u) => u.locked ? <StatusBadge status="disabled" label={t('Dikunci', 'Locked')} /> : <StatusBadge status="active" label={t('Aktif', 'Active')} /> },
    { key: 'pw', header: t('Sandi diubah', 'Password changed'), hideBelowLg: true, render: (u) => u.password_changed_at ? formatDate(u.password_changed_at) : '-' },
  ];
  if (list.error && !list.data) return <ErrorState error={list.error} onRetry={list.refetch} />;
  return (
    <DataTable
      list={list}
      columns={columns}
      searchable
      searchPlaceholder={t('Cari pengguna atau akun…', 'Search user or account…')}
      toolbar={engineFilter(String(list.params.engine ?? ''), (v) => list.setParams({ engine: v } as never))}
      empty={{ icon: KeyRound, title: t('Belum ada pengguna database', 'No database users yet'), description: t('Pengguna yang dibuat pelanggan akan muncul di sini.', 'Users created by customers will show up here.') }}
    />
  );
}

function RemoteTab() {
  const list = useListQuery<AdminHost>(`${BASE}/remote-hosts`, { perPage: 20 });
  const columns: Column<AdminHost>[] = [
    { key: 'host', header: t('Alamat yang diizinkan', 'Allowed address'), primary: true, render: (h) => <span className="font-mono text-sm font-medium">{h.host}</span> },
    { key: 'engine', header: t('Jenis', 'Engine'), render: (h) => <EngineBadge e={h.engine} /> },
    { key: 'account', header: t('Akun hosting', 'Hosting account'), render: (h) => <AccountLink id={h.account_id} name={h.account_username} /> },
    { key: 'note', header: t('Catatan', 'Note'), hideOnMobile: true, render: (h) => h.note || '-' },
    { key: 'created', header: t('Ditambahkan', 'Added'), hideBelowLg: true, render: (h) => formatDate(h.created_at) },
  ];
  if (list.error && !list.data) return <ErrorState error={list.error} onRetry={list.refetch} />;
  const keep = () => void invalidate(`${BASE}/remote-hosts`);
  return (
    <DataTable
      list={list}
      columns={columns}
      searchable
      searchPlaceholder={t('Cari alamat, catatan, atau akun…', 'Search address, note or account…')}
      toolbar={<Button variant="ghost" size="sm" icon={RefreshCw} onClick={keep}>{t('Muat ulang', 'Refresh')}</Button>}
      empty={{ icon: Globe, title: t('Belum ada akses jarak jauh', 'No remote access yet'), description: t('Alamat IP yang diizinkan pelanggan untuk terhubung dari luar server akan tampil di sini.', 'IP addresses customers allow to connect from outside the server show up here.') }}
    />
  );
}
