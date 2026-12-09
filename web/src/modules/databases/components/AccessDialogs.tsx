import { ShieldCheck, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, confirm, FormDialog, FormField, Input, Select, Skeleton } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { dbBase, type Database, type DbMeta, type DbUser, type Engine } from '../api';
import { PrivilegeEditor } from './common';

export interface GrantTarget {
  engine: Engine;
  database?: { id: number; name: string };
  user?: { id: number; username: string };
  privileges?: string[];
}

/** Grant / change / revoke the privileges of one user on one database. */
export function GrantDialog({ accountId, meta, target, onClose }: { accountId: number; meta?: DbMeta; target: GrantTarget | null; onClose: () => void }) {
  const base = dbBase(accountId);
  const engine = target?.engine ?? 'mysql';
  const all = meta?.engines.find((e) => e.engine === engine)?.privileges ?? [];
  const [dbId, setDbId] = useState<number | null>(null);
  const [userId, setUserId] = useState<number | null>(null);
  const [privs, setPrivs] = useState<string[]>(['ALL']);

  const dbs = useApi<{ items: Database[] }>(target && !target.database ? base : null, { params: { engine, perPage: 100 } });
  const users = useApi<{ items: DbUser[] }>(target && !target.user ? `${base}/users` : null, { params: { engine, perPage: 100 } });

  useEffect(() => {
    if (!target) return;
    setDbId(target.database?.id ?? null);
    setUserId(target.user?.id ?? null);
    setPrivs(target.privileges?.length ? target.privileges : ['ALL']);
  }, [target]);

  // When the pair changes, preload the existing privileges.
  const existing = (() => {
    if (target?.privileges) return target.privileges;
    if (!dbId || !userId) return undefined;
    const db = dbs.data?.items.find((d) => d.id === dbId);
    return db?.users.find((u) => u.user_id === userId)?.privileges;
  })();
  useEffect(() => { if (existing?.length) setPrivs(existing); }, [dbId, userId]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useApiMutation<{ privileges: string[] }>({
    method: 'PUT',
    url: () => `${base}/${dbId}/privileges`,
    body: (v) => ({ user_id: userId, privileges: v.privileges }),
    invalidate: [base],
    success: { id: 'Berhasil menyimpan hak akses', en: 'Access saved' },
  });

  const revokeM = useApiMutation<void>({
    method: 'DELETE',
    url: () => `${base}/${dbId}/privileges/${userId}`,
    invalidate: [base],
    success: { id: 'Berhasil mencabut hak akses', en: 'Access revoked' },
  });
  const revoke = () => void confirm({
    title: t('Cabut akses pengguna ini?', 'Revoke this user’s access?'),
    description: t(`${userName ?? ''} tidak bisa lagi membaca atau mengubah ${dbName ?? 'database ini'}. Aplikasi yang memakainya akan gagal terhubung.`, `${userName ?? ''} can no longer read or change ${dbName ?? 'this database'}. Apps using it will fail to connect.`),
    danger: true,
    confirmLabel: t('Cabut akses', 'Revoke access'),
    onConfirm: async () => { await revokeM.mutateAsync(); onClose(); },
  });

  const loadingLists = dbs.isLoading || users.isLoading;
  const dbName = target?.database?.name ?? dbs.data?.items.find((d) => d.id === dbId)?.name;
  const userName = target?.user?.username ?? users.data?.items.find((u) => u.id === userId)?.username;

  return (
    <FormDialog
      open={!!target}
      onOpenChange={(v) => { if (!v) onClose(); }}
      icon={ShieldCheck}
      size="lg"
      title={t('Atur hak akses', 'Set access')}
      description={dbName && userName ? t(`Pengguna ${userName} pada database ${dbName}.`, `User ${userName} on database ${dbName}.`) : t('Pilih pengguna dan database, lalu tentukan hak aksesnya.', 'Pick a user and a database, then choose their access.')}
      submitLabel={t('Simpan hak akses', 'Save access')}
      submitting={save.isPending}
      submitDisabled={!dbId || !userId || !privs.length || loadingLists}
      footerStart={existing !== undefined && dbId && userId ? (
        <Button type="button" variant="danger-outline" icon={Trash2} loading={revokeM.isPending} onClick={revoke}>{t('Cabut akses', 'Revoke access')}</Button>
      ) : undefined}
      onSubmit={async (e) => {
        e?.preventDefault?.();
        if (!dbId || !userId) return;
        await save.mutateAsync({ privileges: privs });
        onClose();
      }}
    >
      <div className="grid gap-4">
        {loadingLists && <Skeleton className="h-10 w-full" />}
        {target && !target.user && users.data && (
          <FormField label={t('Pengguna', 'User')} required>
            {users.data.items.length ? (
              <Select value={userId ?? ''} onChange={(e) => setUserId(Number(e.target.value) || null)} placeholder={t('Pilih pengguna', 'Pick a user')} options={users.data.items.map((u) => ({ value: u.id, label: u.username }))} />
            ) : <Input disabled value={t('Belum ada pengguna. Buat pengguna dulu.', 'No users yet. Create a user first.')} readOnly />}
          </FormField>
        )}
        {target && !target.database && dbs.data && (
          <FormField label={t('Database', 'Database')} required>
            {dbs.data.items.length ? (
              <Select value={dbId ?? ''} onChange={(e) => setDbId(Number(e.target.value) || null)} placeholder={t('Pilih database', 'Pick a database')} options={dbs.data.items.map((d) => ({ value: d.id, label: d.name }))} />
            ) : <Input disabled value={t('Belum ada database. Buat database dulu.', 'No databases yet. Create a database first.')} readOnly />}
          </FormField>
        )}
        <PrivilegeEditor engine={engine} all={all} value={privs} onChange={setPrivs} />
        {!privs.length && <p className="text-xs text-warning" role="status">{t('Pilih minimal satu hak akses, atau cabut akses.', 'Pick at least one privilege, or revoke access.')}</p>}
      </div>
    </FormDialog>
  );
}
