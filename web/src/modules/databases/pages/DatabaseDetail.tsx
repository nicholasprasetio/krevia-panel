import { Archive, Database as DbIcon, DatabaseBackup, FileUp, Plus, ShieldCheck, Table2, UserRound } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ActionMenu, Badge, Button, Card, CardContent, CardHeader, DataTable, EmptyState, ErrorState, KeyValueList, PageHeader, PageLoader, Tabs, TabsContent, TabsList, TabsTrigger, type Column } from '@/components/ui';
import { formatBytes, formatDateTime, formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { dbBase, ENGINE_LABEL, useDbMeta, type DatabaseDetailData, type DbGrantRef } from '../api';
import { GrantDialog, type GrantTarget } from '../components/AccessDialogs';
import { ConnectionInfo, privilegeSummary } from '../components/common';
import { BackupsTable, useDatabaseOps } from '../components/Operations';

export default function DatabaseDetail() {
  const accountId = useAccountId();
  const { dbId } = useParams();
  const navigate = useNavigate();
  const base = dbBase(accountId);
  const metaQ = useDbMeta(accountId);
  const meta = metaQ.data;
  const { data: db, isLoading, error, refetch } = useApi<DatabaseDetailData>(`${base}/${dbId}`);
  const ops = useDatabaseOps(accountId, meta, { onDeleted: () => navigate(hostingPath(accountId, 'databases')) });
  const [grant, setGrant] = useState<GrantTarget | null>(null);

  if (isLoading || metaQ.isLoading) return <PageLoader />;
  if (error || !db) return <ErrorState error={error} onRetry={refetch} />;

  const all = meta?.engines.find((e) => e.engine === db.engine)?.privileges ?? [];

  const columns: Column<DbGrantRef>[] = [
    { key: 'username', header: t('Pengguna', 'User'), primary: true, render: (u) => <span className="inline-flex items-center gap-2 font-medium"><UserRound className="size-4 text-fg-muted" aria-hidden />{u.username}</span> },
    { key: 'privileges', header: t('Hak akses', 'Access'), render: (u) => (
      <div className="flex flex-wrap items-center gap-1">
        <Badge tone={u.privileges.includes('ALL') ? 'primary' : 'neutral'} size="sm">{privilegeSummary(u.privileges, all)}</Badge>
        {!u.privileges.includes('ALL') && u.privileges.slice(0, 6).map((p) => <span key={p} className="hidden rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-fg-muted md:inline">{p}</span>)}
      </div>
    ) },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        back={{ to: hostingPath(accountId, 'databases'), label: t('Semua database', 'All databases') }}
        icon={DbIcon}
        title={db.name}
        badge={<Badge tone="info">{ENGINE_LABEL[db.engine]}</Badge>}
        description={t(`${formatBytes(db.size_bytes)} · ${formatNumber(db.tables_count)} tabel`, `${formatBytes(db.size_bytes)} · ${formatNumber(db.tables_count)} tables`)}
        actions={
          <>
            {meta?.features.db_manager && <Button variant="outline" icon={Table2} to={hostingPath(accountId, `databases/manager/${db.id}`)}>{t('Buka pengelola', 'Open manager')}</Button>}
            <Button icon={DatabaseBackup} onClick={() => ops.openBackup(db)}>{t('Buat cadangan', 'Create backup')}</Button>
            <ActionMenu items={ops.actionsFor(db)} label={t('Aksi lainnya', 'More actions')} />
          </>
        }
      />
      <Tabs defaultValue="overview" className="min-w-0">
        <TabsList>
          <TabsTrigger value="overview" icon={DbIcon}>{t('Ringkasan', 'Overview')}</TabsTrigger>
          <TabsTrigger value="access" icon={ShieldCheck} count={db.users.length}>{t('Hak akses', 'Access')}</TabsTrigger>
          <TabsTrigger value="backups" icon={Archive}>{t('Cadangan', 'Backups')}</TabsTrigger>
          <TabsTrigger value="import" icon={FileUp}>{t('Impor', 'Import')}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="grid gap-6 pt-6">
          <Card>
            <CardHeader title={t('Informasi database', 'Database details')} />
            <CardContent>
              <KeyValueList
                columns={2}
                items={[
                  { label: t('Nama', 'Name'), value: db.name, copy: db.name, mono: true },
                  { label: t('Ukuran', 'Size'), value: formatBytes(db.size_bytes), hint: db.size_updated_at ? t(`Dihitung ${formatDateTime(db.size_updated_at)}`, `Measured ${formatDateTime(db.size_updated_at)}`) : undefined },
                  { label: t('Jumlah tabel', 'Tables'), value: formatNumber(db.tables_count) },
                  { label: t('Set karakter', 'Character set'), value: db.collation ? `${db.charset} / ${db.collation}` : db.charset },
                  { label: t('Dibuat', 'Created'), value: formatDateTime(db.created_at) },
                ]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader title={t('Data koneksi', 'Connection details')} description={t('Dipakai di pengaturan aplikasi Anda.', 'Use these in your app settings.')} />
            <CardContent><ConnectionInfo engine={db.engine} connection={db.connection} showRemote={!!meta?.features.remote_mysql} /></CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="access" className="pt-6">
          <DataTable
            rows={db.users}
            rowKey={(u) => u.user_id}
            columns={columns}
            hidePagination
            toolbar={<Button icon={Plus} size="sm" onClick={() => setGrant({ engine: db.engine, database: { id: db.id, name: db.name } })}>{t('Beri akses pengguna', 'Grant a user access')}</Button>}
            rowActions={(u) => [
              { label: t('Ubah hak akses', 'Change access'), icon: ShieldCheck, onSelect: () => setGrant({ engine: db.engine, database: { id: db.id, name: db.name }, user: { id: u.user_id, username: u.username }, privileges: u.privileges }) },
            ]}
            empty={{
              icon: ShieldCheck,
              title: t('Belum ada pengguna yang punya akses', 'No user has access yet'),
              description: t('Aplikasi Anda butuh pengguna database untuk masuk. Beri akses pengguna yang sudah ada, atau buat yang baru di halaman Pengguna.', 'Your app needs a database user to sign in. Grant an existing user access, or create a new one on the Users page.'),
              action: <Button icon={Plus} onClick={() => setGrant({ engine: db.engine, database: { id: db.id, name: db.name } })}>{t('Beri akses pengguna', 'Grant a user access')}</Button>,
              secondary: <Button variant="outline" to={hostingPath(accountId, `databases/users?engine=${db.engine}`)}>{t('Buat pengguna', 'Create a user')}</Button>,
            }}
          />
          <p className="mt-3 text-xs text-fg-muted">
            {t('Pengguna dikelola di ', 'Users are managed on the ')}
            <Link className="text-primary-text hover:underline" to={hostingPath(accountId, `databases/users?engine=${db.engine}`)}>{t('halaman Pengguna database', 'Database users page')}</Link>.
          </p>
        </TabsContent>

        <TabsContent value="backups" className="pt-6">
          <BackupsTable accountId={accountId} meta={meta} databaseId={db.id} toolbar={<Button size="sm" icon={DatabaseBackup} onClick={() => ops.openBackup(db)}>{t('Cadangkan sekarang', 'Back up now')}</Button>} />
        </TabsContent>

        <TabsContent value="import" className="pt-6">
          <Card>
            <CardContent>
              <EmptyState
                icon={FileUp}
                title={t('Impor data dari file SQL', 'Import data from an SQL file')}
                description={t(`Pindahkan database dari hosting lama. Mendukung .sql dan .sql.gz hingga ${meta?.policy.max_upload_mb ?? 64} MB. Cadangan pengaman dibuat otomatis.`, `Move a database from your old host. Supports .sql and .sql.gz up to ${meta?.policy.max_upload_mb ?? 64} MB. A safety backup is created automatically.`)}
                action={<Button icon={FileUp} onClick={() => ops.openImport(db)}>{t('Pilih file untuk diimpor', 'Choose a file to import')}</Button>}
              />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
      <GrantDialog accountId={accountId} meta={meta} target={grant} onClose={() => setGrant(null)} />
      {ops.dialogs}
    </div>
  );
}
