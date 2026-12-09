import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Alert, Dialog, ErrorState, FormDialog, FormField, Input, JobProgressDialog, RadioGroup, Select, Skeleton } from '@/components/ui';
import { t } from '@/lib/i18n';
import { api } from '@/lib/api';
import { useApi, type Job } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { base, invalidateLists, personName } from '../api';
import { showWarnings } from './UserForms';

interface Preview {
  reseller: { id: number; username: string; name: string | null };
  accounts: number;
  owned_accounts: number;
  customers: number;
  packages: number;
  account_list: { id: number; username: string; primary_domain: string }[];
  targets: { id: number; username: string; name: string | null }[];
}

export function DeleteResellerDialog({ user, onClose, onDeleted }: {
  user: { id: number; username: string; name?: string | null };
  onClose: () => void;
  onDeleted: () => void;
}) {
  const preview = useApi<Preview>(`${base('resellers')}/${user.id}/delete-preview`, { staleTime: 0 });
  const [jobId, setJobId] = useState<number | null>(null);
  const form = useForm({ mode: 'move' as 'move' | 'terminate', target: '', confirm: '' });
  const p = preview.data;
  const { mode } = form.values;
  const blockedMove = !!p && p.owned_accounts > 0;
  const effectiveMode = blockedMove && mode === 'move' ? 'terminate' : mode;

  if (jobId) {
    return (
      <JobProgressDialog
        jobId={jobId}
        onClose={() => { setJobId(null); void invalidateLists(base('resellers'), '/api/admin/customers', '/api/admin/accounts'); onDeleted(); }}
        title={t(`Menghapus reseller ${personName(user)}`, `Deleting reseller ${personName(user)}`)}
        description={t('Setiap akun hosting dihapus satu per satu. Ini bisa memakan waktu beberapa menit.', 'Every hosting account is removed one by one. This can take a few minutes.')}
        successMessage={t('Reseller dan akun hostingnya sudah dihapus', 'The reseller and their hosting accounts have been deleted')}
        onDone={(job: Job) => showWarnings(job.result)}
      />
    );
  }

  if (!p) {
    return (
      <Dialog open onOpenChange={(v) => !v && onClose()} icon={Trash2} title={t(`Hapus reseller ${personName(user)}?`, `Delete reseller ${personName(user)}?`)}>
        {preview.error ? <ErrorState error={preview.error} onRetry={() => preview.refetch()} /> : <div className="grid gap-3"><Skeleton className="h-5 w-3/4" /><Skeleton className="h-20 w-full" /></div>}
      </Dialog>
    );
  }

  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={Trash2}
      danger
      size="lg"
      title={t(`Hapus reseller ${personName(user)}?`, `Delete reseller ${personName(user)}?`)}
      description={t('Pilih apa yang terjadi pada pelanggan dan akun hosting milik reseller ini.', 'Choose what happens to this reseller\'s customers and hosting accounts.')}
      submitLabel={effectiveMode === 'terminate' ? t('Hapus reseller dan semua akunnya', 'Delete reseller and all accounts') : t('Pindahkan lalu hapus', 'Move, then delete')}
      submitDisabled={form.values.confirm !== user.username}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        if (effectiveMode === 'move') {
          const res = await api.del<any>(`${base('resellers')}/${user.id}`, { mode: 'move', target_reseller_id: v.target ? Number(v.target) : null, confirm: v.confirm });
          showWarnings(res);
          toast.success(res.moved_customers || res.moved_accounts
            ? t(`Berhasil memindahkan ${res.moved_customers} pelanggan dan ${res.moved_accounts} akun, lalu menghapus reseller`, `Moved ${res.moved_customers} customers and ${res.moved_accounts} accounts, reseller deleted successfully`)
            : t('Berhasil menghapus reseller', 'Reseller deleted successfully'));
          void invalidateLists(base('resellers'), '/api/admin/customers', '/api/admin/accounts');
          onDeleted();
        } else {
          const res = await api.del<{ job: { id: number } }>(`${base('resellers')}/${user.id}`, { mode: 'terminate', confirm: v.confirm });
          setJobId(res.job.id);
        }
      })}
    >
      <div className="grid gap-4">
        <div className="grid grid-cols-3 gap-2 text-center">
          {[
            [t('Pelanggan', 'Customers'), p.customers],
            [t('Akun hosting', 'Hosting accounts'), p.accounts],
            [t('Paket sendiri', 'Own packages'), p.packages],
          ].map(([label, n]) => (
            <div key={String(label)} className="rounded-md border border-line bg-surface-2 px-2 py-3">
              <div className="text-xl font-semibold text-fg">{n}</div>
              <div className="text-xs text-fg-muted">{label}</div>
            </div>
          ))}
        </div>
        {p.account_list.length > 0 && (
          <p className="text-sm text-fg-muted">
            {t('Akun: ', 'Accounts: ')}
            <span className="font-mono">{p.account_list.map((a) => a.primary_domain).join(', ')}</span>
            {p.accounts > p.account_list.length && t(` dan ${p.accounts - p.account_list.length} lainnya`, ` and ${p.accounts - p.account_list.length} more`)}
          </p>
        )}
        {blockedMove && (
          <Alert tone="warning">
            {t(
              `Reseller ini memiliki ${p.owned_accounts} akun hosting atas namanya sendiri, jadi tidak bisa dipindahkan begitu saja. Ubah pemilik akun tersebut dulu, atau hapus semuanya.`,
              `This reseller personally owns ${p.owned_accounts} hosting account(s), so they cannot simply be moved. Change those owners first, or delete everything.`,
            )}
          </Alert>
        )}
        <RadioGroup
          value={effectiveMode}
          onValueChange={(v) => form.setValue('mode', v as 'move' | 'terminate')}
          options={[
            {
              value: 'move',
              disabled: blockedMove,
              label: t('Pindahkan pelanggan dan akun (disarankan)', 'Move customers and accounts (recommended)'),
              description: t('Tidak ada yang hilang. Website pelanggan tetap berjalan.', 'Nothing is lost. Customer websites keep running.'),
            },
            {
              value: 'terminate',
              label: t('Hapus semuanya', 'Delete everything'),
              description: t('Semua akun hosting beserta file, email dan database dihapus permanen. Tidak bisa dibatalkan.', 'Every hosting account with its files, email and databases is deleted permanently. This cannot be undone.'),
            },
          ]}
        />
        {effectiveMode === 'move' && (
          <FormField label={t('Pindahkan ke', 'Move to')} hint={t('Reseller tujuan harus aktif. Jika tidak dipilih, dipindahkan ke super admin.', 'The target reseller must be active. If none is chosen, they move to the super admin.')} error={form.errors.target_reseller_id}>
            <Select
              value={form.values.target}
              onChange={(e) => form.setValue('target', e.target.value)}
              options={[{ value: '', label: t('Super admin (tanpa reseller)', 'Super admin (no reseller)') }, ...p.targets.map((x) => ({ value: String(x.id), label: `${x.name || x.username} (${x.username})` }))]}
            />
          </FormField>
        )}
        {effectiveMode === 'terminate' && (
          <Alert tone="danger">
            {t('Pelanggan yang tidak punya akun lagi ikut dihapus. Jika satu akun gagal dihapus, prosesnya berhenti dan tidak ada lagi yang dihapus.', 'Customers left without accounts are deleted too. If one account fails to delete, the process stops and nothing more is removed.')}
          </Alert>
        )}
        <FormField label={t(`Ketik "${user.username}" untuk melanjutkan`, `Type "${user.username}" to continue`)} error={form.errors.confirm}>
          <Input mono autoComplete="off" spellCheck={false} {...form.bind('confirm')} />
        </FormField>
      </div>
    </FormDialog>
  );
}
