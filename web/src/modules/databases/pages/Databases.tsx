import { Database as DbIcon, ExternalLink, Plus, Wand2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge, Button, Card, CardContent, CardHeader, DataTable, ErrorState, PageHeader, PageLoader, type Column } from '@/components/ui';
import { formatBytes, formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { useListQuery } from '@/lib/query';
import { dbBase, enabledEngines, ENGINE_LABEL, useDbMeta, type Database } from '../api';
import { CreateDatabaseDialog, WizardDialog } from '../components/CreateDialogs';
import { ConnectionInfo, EngineSwitch, LimitMeter, NoEngineAlert, privilegeSummary, useEngineParam } from '../components/common';
import { useDatabaseOps } from '../components/Operations';

export default function Databases() {
  const accountId = useAccountId();
  const metaQ = useDbMeta(accountId);
  const meta = metaQ.data;
  const engines = enabledEngines(meta);
  const [engine, setEngine] = useEngineParam(engines);
  const base = dbBase(accountId);
  const list = useListQuery<Database>(meta ? base : null, { perPage: 20, engine, sort: 'name', order: 'asc' });
  const [createOpen, setCreateOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const ops = useDatabaseOps(accountId, meta);

  if (metaQ.isLoading) return <PageLoader />;
  if (metaQ.error || !meta) return <ErrorState error={metaQ.error} onRetry={metaQ.refetch} />;

  const limitReached = meta.limits.max_databases > 0 && meta.limits.used >= meta.limits.max_databases;
  const privs = meta.engines.find((e) => e.engine === engine)?.privileges ?? [];
  const connection = meta.engines.find((e) => e.engine === engine);

  const columns: Column<Database>[] = [
    { key: 'name', header: t('Nama database', 'Database name'), sortable: true, primary: true, render: (d) => (
      <div className="min-w-0">
        <Link to={hostingPath(accountId, `databases/${d.id}`)} className="font-medium text-primary-text hover:underline">{d.name}</Link>
        <div className="text-xs text-fg-muted">{d.charset}{d.collation ? ` · ${d.collation}` : ''}</div>
      </div>
    ) },
    { key: 'size', header: t('Ukuran', 'Size'), sortable: 'size', align: 'right', render: (d) => <span title={d.size_updated_at ? t(`Diperbarui ${d.size_updated_at}`, `Updated ${d.size_updated_at}`) : undefined}>{formatBytes(d.size_bytes)}</span> },
    { key: 'tables_count', header: t('Tabel', 'Tables'), align: 'right', hideBelowLg: true, render: (d) => formatNumber(d.tables_count) },
    { key: 'users', header: t('Pengguna & akses', 'Users & access'), hideOnMobile: true, render: (d) => d.users.length ? (
      <div className="flex flex-wrap gap-1">
        {d.users.slice(0, 3).map((u) => <Badge key={u.user_id} tone="neutral" size="sm" title={privilegeSummary(u.privileges, privs)}>{u.username}</Badge>)}
        {d.users.length > 3 && <Badge tone="neutral" size="sm">+{d.users.length - 3}</Badge>}
      </div>
    ) : <span className="text-xs text-warning">{t('Belum ada pengguna', 'No users yet')}</span> },
    { key: 'created', header: t('Dibuat', 'Created'), sortable: 'created', hideBelowLg: true, render: (d) => d.created_at.slice(0, 10) },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={DbIcon}
        title={t('Database', 'Databases')}
        description={t('Simpan data website dan aplikasi Anda di MariaDB atau PostgreSQL.', 'Store your website and app data in MariaDB or PostgreSQL.')}
        actions={engines.length ? (
          <>
            {meta.phpmyadmin_url && engine === 'mysql' && <Button variant="ghost" icon={ExternalLink} href={meta.phpmyadmin_url}>phpMyAdmin</Button>}
            <Button variant="outline" icon={Plus} disabled={limitReached} onClick={() => setCreateOpen(true)}>{t('Buat database', 'Create database')}</Button>
            <Button icon={Wand2} disabled={limitReached} onClick={() => setWizardOpen(true)}>{t('Wizard database', 'Database wizard')}</Button>
          </>
        ) : undefined}
      />
      {!engines.length ? <NoEngineAlert /> : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <EngineSwitch engines={engines} value={engine} onChange={setEngine} />
            <div className="w-full sm:w-72"><LimitMeter meta={meta} /></div>
          </div>
          <DataTable
            list={list}
            columns={columns}
            searchable
            searchPlaceholder={t('Cari database…', 'Search databases…')}
            rowHref={(d) => hostingPath(accountId, `databases/${d.id}`)}
            rowActions={ops.actionsFor}
            empty={{
              icon: DbIcon,
              title: t(`Belum ada database ${ENGINE_LABEL[engine]}`, `No ${ENGINE_LABEL[engine]} databases yet`),
              description: t('Wizard membuat database, pengguna, dan hak aksesnya sekaligus, jadi website Anda langsung bisa terhubung.', 'The wizard creates a database, a user and its access at once, so your site can connect right away.'),
              action: <Button icon={Wand2} onClick={() => setWizardOpen(true)}>{t('Mulai wizard database', 'Start the database wizard')}</Button>,
              secondary: <Button variant="outline" icon={Plus} onClick={() => setCreateOpen(true)}>{t('Buat database kosong', 'Create an empty database')}</Button>,
            }}
          />
          {connection && (
            <Card>
              <CardHeader title={t('Cara menghubungkan website Anda', 'How to connect your site')} description={t('Masukkan data ini ke pengaturan database aplikasi Anda.', 'Put these details into your app database settings.')} />
              <CardContent>
                <ConnectionInfo engine={engine} connection={{ host: connection.host, port: connection.port, remote_host: connection.remote_host, remote_port: connection.remote_port }} showRemote={meta.features.remote_mysql} />
              </CardContent>
            </Card>
          )}
        </>
      )}
      <CreateDatabaseDialog accountId={accountId} meta={meta} engines={engines} engine={engine} open={createOpen} onOpenChange={setCreateOpen} />
      <WizardDialog accountId={accountId} meta={meta} engines={engines} engine={engine} open={wizardOpen} onOpenChange={setWizardOpen} onDone={setEngine} />
      {ops.dialogs}
    </div>
  );
}
