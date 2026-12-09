import { KeyRound, Lock, LockOpen, Plus, ShieldCheck, Trash2, UserRound, Users } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge, Button, confirm, DataTable, ErrorState, PageHeader, PageLoader, StatusBadge, type Column } from '@/components/ui';
import { formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { useApiMutation, useListQuery } from '@/lib/query';
import { dbBase, enabledEngines, ENGINE_LABEL, useDbMeta, type DbUser } from '../api';
import { GrantDialog, type GrantTarget } from '../components/AccessDialogs';
import { CreateUserDialog, PasswordDialog } from '../components/CreateDialogs';
import { EngineSwitch, NoEngineAlert, privilegeSummary, useEngineParam } from '../components/common';

export default function DatabaseUsers() {
  const accountId = useAccountId();
  const metaQ = useDbMeta(accountId);
  const meta = metaQ.data;
  const engines = enabledEngines(meta);
  const [engine, setEngine] = useEngineParam(engines);
  const base = dbBase(accountId);
  const list = useListQuery<DbUser>(meta ? `${base}/users` : null, { perPage: 20, engine });
  const [createOpen, setCreateOpen] = useState(false);
  const [pwUser, setPwUser] = useState<DbUser | null>(null);
  const [grant, setGrant] = useState<GrantTarget | null>(null);

  const lock = useApiMutation<{ u: DbUser; locked: boolean }>({
    url: (v) => `${base}/users/${v.u.id}/lock`,
    body: (v) => ({ locked: v.locked }),
    invalidate: [base],
    success: (_r, v) => v.locked ? { id: 'Berhasil mengunci pengguna', en: 'User locked' } : { id: 'Berhasil membuka kunci pengguna', en: 'User unlocked' },
  });
  const del = useApiMutation<DbUser>({ method: 'DELETE', url: (u) => `${base}/users/${u.id}`, invalidate: [base], success: { id: 'Berhasil menghapus pengguna database', en: 'Database user deleted' } });

  if (metaQ.isLoading) return <PageLoader />;
  if (metaQ.error || !meta) return <ErrorState error={metaQ.error} onRetry={metaQ.refetch} />;
  const privs = meta.engines.find((e) => e.engine === engine)?.privileges ?? [];

  const columns: Column<DbUser>[] = [
    { key: 'username', header: t('Nama pengguna', 'Username'), sortable: true, primary: true, render: (u) => <span className="inline-flex items-center gap-2 font-medium"><UserRound className="size-4 text-fg-muted" aria-hidden />{u.username}</span> },
    { key: 'databases', header: t('Akses ke database', 'Database access'), hideOnMobile: false, render: (u) => u.databases.length ? (
      <div className="flex flex-wrap gap-1">
        {u.databases.map((d) => (
          <Link key={d.database_id} to={hostingPath(accountId, `databases/${d.database_id}`)} onClick={(e) => e.stopPropagation()} title={privilegeSummary(d.privileges, privs)}>
            <Badge tone="neutral" size="sm">{d.name}: {privilegeSummary(d.privileges, privs)}</Badge>
          </Link>
        ))}
      </div>
    ) : <span className="text-xs text-warning">{t('Belum punya akses', 'No access yet')}</span> },
    { key: 'locked', header: t('Status', 'Status'), render: (u) => u.locked ? <StatusBadge status="suspended" label={t('Terkunci', 'Locked')} /> : <StatusBadge status="active" label={t('Aktif', 'Active')} /> },
    { key: 'password_changed_at', header: t('Kata sandi diganti', 'Password changed'), hideBelowLg: true, render: (u) => u.password_changed_at ? formatRelative(u.password_changed_at) : '-' },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Users}
        title={t('Pengguna database', 'Database users')}
        description={t('Akun yang dipakai aplikasi Anda untuk masuk ke database.', 'The accounts your apps use to sign in to a database.')}
        actions={engines.length ? <Button icon={Plus} onClick={() => setCreateOpen(true)}>{t('Buat pengguna', 'Create user')}</Button> : undefined}
      />
      {!engines.length ? <NoEngineAlert /> : (
        <>
          <EngineSwitch engines={engines} value={engine} onChange={setEngine} />
          <DataTable
            list={list}
            columns={columns}
            searchable
            searchPlaceholder={t('Cari pengguna…', 'Search users…')}
            rowActions={(u) => [
              { label: t('Atur hak akses', 'Set access'), icon: ShieldCheck, onSelect: () => setGrant({ engine: u.engine, user: { id: u.id, username: u.username } }) },
              { label: t('Ganti kata sandi', 'Change password'), icon: KeyRound, onSelect: () => setPwUser(u) },
              u.locked
                ? { label: t('Buka kunci', 'Unlock'), icon: LockOpen, onSelect: () => lock.mutate({ u, locked: false }) }
                : { label: t('Kunci sementara', 'Lock temporarily'), icon: Lock, onSelect: () => void confirm({
                    title: t(`Kunci ${u.username}?`, `Lock ${u.username}?`),
                    description: t('Pengguna tidak bisa masuk ke database sampai kuncinya dibuka. Website yang memakainya akan gagal terhubung.', 'The user cannot sign in until unlocked. Sites that use it will fail to connect.'),
                    confirmLabel: t('Kunci', 'Lock'), onConfirm: () => lock.mutateAsync({ u, locked: true }),
                  }) },
              { label: t('Hapus pengguna', 'Delete user'), icon: Trash2, danger: true, separator: true, onSelect: () => void confirm({
                  title: t(`Hapus pengguna ${u.username}?`, `Delete user ${u.username}?`),
                  description: t('Semua hak akses pengguna ini dicabut. Database tidak ikut terhapus, tetapi aplikasi yang memakainya tidak bisa terhubung lagi.', 'All its access is revoked. Databases are kept, but apps using this user can no longer connect.'),
                  danger: true, typeToConfirm: u.username, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => del.mutateAsync(u),
                }) },
            ]}
            empty={{
              icon: UserRound,
              title: t(`Belum ada pengguna ${ENGINE_LABEL[engine]}`, `No ${ENGINE_LABEL[engine]} users yet`),
              description: t('Aplikasi tidak bisa memakai database tanpa pengguna. Buat satu, lalu beri akses ke database.', 'An app cannot use a database without a user. Create one, then grant it access to a database.'),
              action: <Button icon={Plus} onClick={() => setCreateOpen(true)}>{t('Buat pengguna', 'Create user')}</Button>,
            }}
          />
        </>
      )}
      <CreateUserDialog accountId={accountId} meta={meta} engines={engines} engine={engine} open={createOpen} onOpenChange={setCreateOpen} />
      <PasswordDialog accountId={accountId} user={pwUser} onClose={() => setPwUser(null)} />
      <GrantDialog accountId={accountId} meta={meta} target={grant} onClose={() => setGrant(null)} />
    </div>
  );
}
