import { UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { FormDialog, FormField, Input, PasswordInput, Select } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ADMIN, itemsOf, type Backup } from '../api';

interface Owner { id: number; username: string; name: string; email: string }
interface Pkg { id: number; name: string }

export function useOwners(search: string, enabled = true) {
  const q = useApi<any>(enabled ? '/api/admin/accounts/owners' : null, { params: { search: search || undefined }, keepPrevious: true });
  return itemsOf<Owner>(q.data);
}

/** Re-create a terminated account from an orphan backup (POST /admin/backups/:id/restore-account). */
export function RestoreAccountDialog({ backup, onClose, onStarted }: { backup: Backup | null; onClose: () => void; onStarted: (jobId: number) => void }) {
  const open = !!backup;
  const [search, setSearch] = useState('');
  const owners = useOwners(search, open);
  const meta = useApi<{ packages: Pkg[] }>(open ? '/api/admin/accounts/meta' : null);
  const form = useForm({ owner_id: '', package_id: '', username: '', domain: '', password: '' });
  const go = useApiMutation<any, { job: { id: number } }>({ url: `${ADMIN}/backups/${backup?.id}/restore-account`, invalidate: [ADMIN], errorToast: false });
  useEffect(() => { if (backup) form.reset({ owner_id: '', package_id: '', username: backup.username ?? '', domain: backup.primary_domain ?? '', password: '' }); /* eslint-disable-next-line */ }, [backup?.id]);

  return (
    <FormDialog open={open} onOpenChange={(v) => !v && onClose()} icon={UserPlus} size="lg" title={t('Buat ulang akun dari cadangan', 'Recreate account from backup')}
      description={t('Akun baru dibuat, lalu domain, file, email, database, dan DNS dipulihkan. Pengguna database dibuat ulang dengan kata sandi baru.', 'A new account is created, then domains, files, email, databases and DNS are restored. Database users get new passwords.')}
      submitLabel={t('Buat ulang akun', 'Recreate account')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body: any = { owner_id: Number(v.owner_id), package_id: Number(v.package_id) };
        if (v.username.trim()) body.username = v.username.trim();
        if (v.domain.trim()) body.domain = v.domain.trim();
        if (v.password) body.password = v.password;
        const res = await go.mutateAsync(body);
        onClose();
        onStarted(res.job.id);
      })}>
      <div className="grid gap-4">
        <FormField label={t('Pemilik', 'Owner')} error={form.errors.owner_id} required hint={t('Pelanggan yang akan memiliki akun ini.', 'The customer who will own the account.')}>
          <div className="grid gap-2">
            <Input placeholder={t('Cari pelanggan…', 'Search customers…')} aria-label={t('Cari pelanggan', 'Search customers')} value={search} onChange={(e) => setSearch(e.target.value)} />
            <Select value={form.values.owner_id} onChange={(e) => form.setValue('owner_id', e.target.value)} placeholder={t('Pilih pelanggan', 'Choose a customer')}
              aria-label={t('Pemilik', 'Owner')} options={owners.map((o) => ({ value: String(o.id), label: `${o.name || o.username} (${o.email})` }))} />
          </div>
        </FormField>
        <FormField label={t('Paket', 'Package')} error={form.errors.package_id} required>
          <Select value={form.values.package_id} onChange={(e) => form.setValue('package_id', e.target.value)} placeholder={t('Pilih paket', 'Choose a package')}
            options={(meta.data?.packages ?? []).map((p) => ({ value: String(p.id), label: p.name }))} />
        </FormField>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Nama pengguna', 'Username')} error={form.errors.username} hint={t('Bawaan: nama lama.', 'Default: the old name.')}><Input mono {...form.bind('username')} /></FormField>
          <FormField label={t('Domain utama', 'Main domain')} error={form.errors.domain} hint={t('Bawaan: domain lama.', 'Default: the old domain.')}><Input mono {...form.bind('domain')} /></FormField>
        </div>
        <FormField label={t('Kata sandi akun', 'Account password')} optional error={form.errors.password} hint={t('Kosongkan agar dibuat acak. Akan tersedia di rincian pemulihan.', 'Leave empty for a random one. It will be available in the restore details.')}>
          <PasswordInput generate value={form.values.password} onValueChange={(v) => form.setValue('password', v)} />
        </FormField>
      </div>
    </FormDialog>
  );
}
