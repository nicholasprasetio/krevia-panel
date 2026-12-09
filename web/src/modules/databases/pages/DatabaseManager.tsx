import { Database as DbIcon, ExternalLink, ListTree, Table2, Terminal } from 'lucide-react';
import { useSearchParams, useParams } from 'react-router';
import { Badge, Button, Card, CardContent, EmptyState, ErrorState, PageHeader, PageLoader, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { formatBytes } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { useApi, useListQuery } from '@/lib/query';
import { dbBase, enabledEngines, ENGINE_LABEL, useDbMeta, type Database } from '../api';
import { EngineSwitch, NoEngineAlert, useEngineParam } from '../components/common';
import { DataView, mgrBase, SqlConsole, StructureView, TableList, type MgrTable } from '../components/manager';

export default function DatabaseManager() {
  const { dbId } = useParams();
  return dbId ? <Workspace dbId={dbId} /> : <Picker />;
}

function Picker() {
  const accountId = useAccountId();
  const metaQ = useDbMeta(accountId);
  const meta = metaQ.data;
  const engines = enabledEngines(meta);
  const [engine, setEngine] = useEngineParam(engines);
  const list = useListQuery<Database>(meta ? dbBase(accountId) : null, { perPage: 50, engine, sort: 'name', order: 'asc' });
  if (metaQ.isLoading) return <PageLoader />;
  if (metaQ.error || !meta) return <ErrorState error={metaQ.error} onRetry={metaQ.refetch} />;
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Table2}
        title={t('Pengelola database', 'Database manager')}
        description={t('Lihat tabel, jalankan SQL, dan ekspor data langsung dari panel, tanpa perlu phpMyAdmin.', 'Browse tables, run SQL and export data right from the panel, no phpMyAdmin needed.')}
        actions={meta.phpmyadmin_url ? <Button variant="ghost" icon={ExternalLink} href={meta.phpmyadmin_url}>phpMyAdmin</Button> : undefined}
      />
      {!engines.length ? <NoEngineAlert /> : (
        <>
          <EngineSwitch engines={engines} value={engine} onChange={setEngine} />
          {list.error ? <ErrorState error={list.error} onRetry={list.refetch} /> : !list.items.length && !list.isLoading ? (
            <Card><CardContent>
              <EmptyState icon={DbIcon} title={t(`Belum ada database ${ENGINE_LABEL[engine]}`, `No ${ENGINE_LABEL[engine]} databases yet`)}
                description={t('Buat database dulu, lalu buka di sini untuk melihat isinya.', 'Create a database first, then open it here to see what is inside.')}
                action={<Button to={hostingPath(accountId, 'databases')}>{t('Ke halaman Database', 'Go to Databases')}</Button>} />
            </CardContent></Card>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {list.items.map((d) => (
                <Card key={d.id} interactive>
                  <CardContent className="grid gap-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0"><div className="truncate font-semibold text-fg">{d.name}</div><div className="text-xs text-fg-muted">{formatBytes(d.size_bytes)} · {t(`${d.tables_count} tabel`, `${d.tables_count} tables`)}</div></div>
                      <Badge tone="info" size="sm">{ENGINE_LABEL[d.engine]}</Badge>
                    </div>
                    <Button variant="outline" size="sm" icon={Table2} to={hostingPath(accountId, `databases/manager/${d.id}`)} aria-label={t(`Buka ${d.name}`, `Open ${d.name}`)}>{t('Buka', 'Open')}</Button>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Workspace({ dbId }: { dbId: string }) {
  const accountId = useAccountId();
  const metaQ = useDbMeta(accountId);
  const [sp, setSp] = useSearchParams();
  const base = mgrBase(accountId, dbId);
  const db = useApi<Database>(`${dbBase(accountId)}/${dbId}`);
  const tables = useApi<{ items: MgrTable[] }>(`${base}/tables`);
  const table = sp.get('table');
  const view = sp.get('view') ?? (table ? 'data' : 'sql');
  const setParam = (patch: Record<string, string | null>) => setSp((p) => {
    const n = new URLSearchParams(p);
    for (const [k, v] of Object.entries(patch)) v === null ? n.delete(k) : n.set(k, v);
    return n;
  }, { replace: true });

  if (db.isLoading) return <PageLoader />;
  if (db.error || !db.data) return <ErrorState error={db.error} onRetry={db.refetch} />;
  const d = db.data;
  const items = tables.data?.items ?? [];
  const current = items.find((x) => x.name === table);

  return (
    <div className="grid gap-6">
      <PageHeader
        back={{ to: hostingPath(accountId, 'databases/manager'), label: t('Semua database', 'All databases') }}
        icon={Table2}
        title={d.name}
        badge={<Badge tone="info">{ENGINE_LABEL[d.engine]}</Badge>}
        description={t('Pengelola database bawaan panel.', 'Built-in database manager.')}
        actions={<Button variant="outline" icon={ListTree} to={hostingPath(accountId, `databases/${d.id}`)}>{t('Pengaturan database', 'Database settings')}</Button>}
      />
      <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <TableList tables={items} loading={tables.isLoading} error={tables.error} onRetry={tables.refetch} selected={table} onSelect={(n) => setParam({ table: n, view: view === 'sql' ? 'data' : view })} />
        <Card className="min-w-0">
          <CardContent>
            <Tabs value={view} onValueChange={(v) => setParam({ view: v })} className="min-w-0">
              <TabsList>
                <TabsTrigger value="data" icon={Table2}>{t('Data', 'Data')}</TabsTrigger>
                <TabsTrigger value="structure" icon={ListTree}>{t('Struktur', 'Structure')}</TabsTrigger>
                <TabsTrigger value="sql" icon={Terminal}>{t('Konsol SQL', 'SQL console')}</TabsTrigger>
              </TabsList>
              <TabsContent value="data" className="pt-4">
                {table && (current || tables.isLoading) ? <DataView base={base} table={table} /> : <PickTable />}
              </TabsContent>
              <TabsContent value="structure" className="pt-4">
                {table && (current || tables.isLoading) ? <StructureView base={base} table={table} /> : <PickTable />}
              </TabsContent>
              <TabsContent value="sql" className="pt-4">
                <SqlConsole base={base} accountId={accountId} initialSql={table && d.engine === 'mysql' ? `SELECT * FROM \`${table}\` LIMIT 50;` : table ? `SELECT * FROM "${table}" LIMIT 50;` : ''} maxRows={metaQ.data?.policy.manager_max_rows} />
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function PickTable() {
  return <EmptyState icon={Table2} compact title={t('Pilih tabel', 'Pick a table')} description={t('Pilih tabel di daftar untuk melihat isinya, atau buka Konsol SQL untuk menjalankan perintah.', 'Pick a table from the list to see its content, or open the SQL console to run statements.')} />;
}
