/**
 * Shared account actions (suspend, unsuspend, change package, reset password, terminate, log in as owner).
 * One hook returns the triggers plus a `dialogs` node to render once on the page.
 */
import { AlertTriangle, ArrowDownRight, ArrowUpRight, CheckCircle2, KeyRound, PackageOpen, PauseCircle, PlayCircle } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  Alert, Badge, Button, Checkbox, confirm, Dialog, FormDialog, FormField, PasswordInput, RadioGroup, ReadonlyField, Select, Spinner, Switch, Textarea,
} from '@/components/ui';
import { impersonate } from '@/lib/auth';
import { api } from '@/lib/api';
import { formatMB, formatNumber } from '@/lib/format';
import { t, tm } from "@/lib/i18n";
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { invalidateExcept, passwordProblem, showWarnings, useFeaturesMeta, type AccountsMeta, type BulkResult, type PackageCheck } from '../api';
import { BulkResultDialog } from './BulkResultDialog';

export interface ActionTarget {
  id: number;
  username: string;
  primary_domain: string;
  status: string;
  owner?: { id: number; username: string; name?: string | null } | null;
  package?: { id: number; name: string } | null;
  overrides?: Record<string, number>;
}

type Dlg =
  | { kind: 'suspend' | 'unsuspend'; accs: ActionTarget[] }
  | { kind: 'package'; accs: ActionTarget[] }
  | { kind: 'password'; acc: ActionTarget }
  | null;

function refresh() {
  void invalidate('/api/admin/accounts', '/api/accounts');
}

export function useAccountActions(opts: { meta?: AccountsMeta; onTerminated?: () => void; onChanged?: () => void } = {}) {
  const [dlg, setDlg] = useState<Dlg>(null);
  const [bulk, setBulk] = useState<BulkResult | null>(null);
  const changed = () => {
    refresh();
    opts.onChanged?.();
  };

  const terminate = (acc: ActionTarget) =>
    confirm({
      title: t(`Hapus akun ${acc.username} secara permanen?`, `Permanently delete account ${acc.username}?`),
      description: (
        <span className="grid gap-2">
          <span className="block">
            {t(
              `Semua file, email, database dan pengaturan DNS milik ${acc.primary_domain} akan dihapus. Tindakan ini tidak bisa dibatalkan.`,
              `All files, email, databases and DNS settings of ${acc.primary_domain} will be deleted. This cannot be undone.`,
            )}
          </span>
          <span className="block text-fg-muted">{t('Jika hanya ingin menghentikan sementara, pilih Tangguhkan.', 'If you only want to pause it, use Suspend instead.')}</span>
        </span>
      ),
      danger: true,
      icon: AlertTriangle,
      confirmLabel: t('Hapus permanen', 'Delete permanently'),
      typeToConfirm: acc.username,
      onConfirm: async () => {
        const res = await api(`/api/admin/accounts/${acc.id}`, { method: 'DELETE', body: { confirm: acc.username } });
        opts.onTerminated?.();
        showWarnings(res);
        // No opts.onChanged here: on the detail page it refetches the account we just deleted (404).
        void invalidateExcept(`/api/admin/accounts/${acc.id}`, '/api/admin/accounts', '/api/accounts');
        const { toast } = await import('sonner');
        toast.success(t(`Berhasil menghapus akun ${acc.username}`, `Account ${acc.username} deleted`));
      },
    });

  const loginAs = async (acc: ActionTarget) => {
    if (!acc.owner) return;
    const ok = await confirm({
      title: t(`Masuk sebagai ${acc.owner.name || acc.owner.username}?`, `Log in as ${acc.owner.name || acc.owner.username}?`),
      description: t(
        'Anda akan melihat panel persis seperti yang dilihat pelanggan. Semua tindakan tercatat atas nama Anda, dan Anda bisa kembali kapan saja lewat banner di atas.',
        'You will see the panel exactly as the customer does. Every action is logged under your name and you can return any time from the banner on top.',
      ),
      confirmLabel: t('Masuk sebagai pelanggan', 'Log in as customer'),
    });
    if (ok) await impersonate(acc.owner.id);
  };

  const dialogs: ReactNode = (
    <>
      {dlg && (dlg.kind === 'suspend' || dlg.kind === 'unsuspend') && (
        <SuspendDialog mode={dlg.kind} accs={dlg.accs} onClose={() => setDlg(null)} onBulk={setBulk} onDone={changed} />
      )}
      {dlg?.kind === 'package' && <PackageDialog accs={dlg.accs} meta={opts.meta} onClose={() => setDlg(null)} onBulk={setBulk} onDone={changed} />}
      {dlg?.kind === 'password' && <PasswordDialog acc={dlg.acc} minLength={opts.meta?.password_policy.min_length} onClose={() => setDlg(null)} />}
      <BulkResultDialog result={bulk} onClose={() => setBulk(null)} />
    </>
  );

  return {
    dialogs,
    suspend: (accs: ActionTarget[]) => setDlg({ kind: 'suspend', accs }),
    unsuspend: (accs: ActionTarget[]) => setDlg({ kind: 'unsuspend', accs }),
    changePackage: (accs: ActionTarget[]) => setDlg({ kind: 'package', accs }),
    resetPassword: (acc: ActionTarget) => setDlg({ kind: 'password', acc }),
    terminate,
    loginAs,
  };
}

// ---------------------------------------------------------------- suspend / unsuspend

const REASONS = [
  { id: 'Tagihan belum dibayar', en: 'Unpaid invoice' },
  { id: 'Pelanggaran ketentuan layanan', en: 'Terms of service violation' },
  { id: 'Penggunaan sumber daya berlebihan', en: 'Excessive resource usage' },
  { id: 'Permintaan pelanggan', en: 'Customer request' },
];

function SuspendDialog({ mode, accs, onClose, onBulk, onDone }: { mode: 'suspend' | 'unsuspend'; accs: ActionTarget[]; onClose: () => void; onBulk: (r: BulkResult) => void; onDone: () => void }) {
  const suspending = mode === 'suspend';
  const single = accs.length === 1 ? accs[0] : null;
  const form = useForm({ reason: '', notify_owner: true });
  const label = single ? single.username : t(`${accs.length} akun`, `${accs.length} accounts`);

  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={suspending ? PauseCircle : PlayCircle}
      title={suspending ? t(`Tangguhkan ${label}?`, `Suspend ${label}?`) : t(`Aktifkan kembali ${label}?`, `Unsuspend ${label}?`)}
      description={
        suspending
          ? t('Website dan email berhenti sementara, dan pelanggan tidak bisa mengubah apa pun. Data tetap aman dan bisa diaktifkan kembali kapan saja.', 'The website and email stop for now and the customer cannot change anything. Data stays safe and can be restored any time.')
          : t('Website, email dan akses pelanggan akan berjalan normal kembali.', 'The website, email and customer access will work normally again.')
      }
      submitLabel={suspending ? t('Tangguhkan', 'Suspend') : t('Aktifkan kembali', 'Unsuspend')}
      danger={suspending}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        if (single) {
          const res = await api(`/api/admin/accounts/${single.id}/${mode}`, { method: 'POST', body: suspending ? { reason: v.reason || undefined, notify_owner: v.notify_owner } : { notify_owner: v.notify_owner } });
          showWarnings(res);
          const { toast } = await import('sonner');
          toast.success(suspending ? t(`Berhasil menangguhkan ${single.username}`, `${single.username} suspended`) : t(`Berhasil mengaktifkan ${single.username}`, `${single.username} unsuspended`));
        } else {
          const res = await api<BulkResult>('/api/admin/accounts/bulk', { method: 'POST', body: { action: mode, ids: accs.map((a) => a.id), reason: suspending ? v.reason || undefined : undefined } });
          onBulk(res);
        }
        onDone();
        onClose();
      })}
    >
      <div className="grid gap-4">
        {suspending && (
          <FormField label={t('Alasan penangguhan', 'Reason')} hint={t('Ditampilkan kepada pelanggan di halaman akun yang ditangguhkan.', 'Shown to the customer on the suspended account page.')} error={form.errors.reason}>
            <div className="grid gap-2">
              <Textarea rows={3} autoFocus {...form.bind('reason')} placeholder={t('Contoh: tagihan belum dibayar', 'Example: unpaid invoice')} />
              <div className="flex flex-wrap gap-1.5">
                {REASONS.map((r) => (
                  <Button key={r.en} type="button" size="xs" variant="outline" onClick={() => form.setValue('reason', t(r.id, r.en))}>
                    {t(r.id, r.en)}
                  </Button>
                ))}
              </div>
            </div>
          </FormField>
        )}
        {single && <Switch {...form.bindCheck('notify_owner')} label={t('Beri tahu pemilik lewat email', 'Notify the owner by email')} />}
        {!suspending && <p className="text-xs text-fg-muted">{t('Jika penangguhan dilakukan oleh super admin, hanya super admin yang bisa mengaktifkannya kembali.', 'If a super admin suspended the account, only a super admin can lift it.')}</p>}
        {!single && (
          <ul className="max-h-32 overflow-auto rounded-lg border border-line bg-surface-2 p-2 text-sm">
            {accs.map((a) => (
              <li key={a.id} className="flex justify-between gap-2 py-0.5">
                <span className="font-medium">{a.primary_domain}</span>
                <span className="font-mono text-xs text-fg-muted">{a.username}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </FormDialog>
  );
}

// ---------------------------------------------------------------- change package

function PackageDialog({ accs, meta, onClose, onBulk, onDone }: { accs: ActionTarget[]; meta?: AccountsMeta; onClose: () => void; onBulk: (r: BulkResult) => void; onDone: () => void }) {
  const single = accs.length === 1 ? accs[0] : null;
  const loaded = useApi<AccountsMeta>(meta ? null : '/api/admin/accounts/meta');
  const m = meta ?? loaded.data;
  const features = useFeaturesMeta().data;
  const form = useForm({ package_id: '', clear_overrides: false, force: false, ignore_reseller_limits: false });
  const pid = Number(form.values.package_id) || 0;
  const hasOverrides = single ? Object.keys(single.overrides ?? {}).length > 0 : true;
  const check = useApi<PackageCheck>(single && pid ? `/api/admin/accounts/${single.id}/package-check` : null, {
    params: { package_id: pid, clear_overrides: form.values.clear_overrides ? 1 : 0 },
  });
  const c = check.data;
  const options = (m?.packages ?? []).filter((p) => !single || p.id !== single.package?.id).map((p) => ({ value: String(p.id), label: `${p.name} · ${formatMB(p.disk_mb, { zeroIsUnlimited: true })}` }));
  const needsForce = !!c && c.violations.length > 0;
  const blocked = !pid || (single && (check.isLoading || (c && !c.can_assign && !(m?.can.change_reseller && form.values.ignore_reseller_limits)))) || (needsForce && !form.values.force);
  const limitName = (k: string) => {
    const lm = features?.limits.find((l) => l.key === k);
    return lm ? tm(lm.label) : k;
  };
  const resellerBlocked = c?.reseller && !c.reseller.ok;

  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={PackageOpen}
      title={single ? t(`Ganti paket ${single.username}`, `Change package of ${single.username}`) : t(`Ganti paket ${accs.length} akun`, `Change package of ${accs.length} accounts`)}
      description={single?.package ? t(`Paket saat ini: ${single.package.name}`, `Current package: ${single.package.name}`) : undefined}
      submitLabel={t('Terapkan paket', 'Apply package')}
      submitDisabled={!!blocked}
      submitting={form.submitting}
      size="lg"
      onSubmit={form.handleSubmit(async (v) => {
        const body = { package_id: Number(v.package_id), force: v.force || undefined, clear_overrides: v.clear_overrides || undefined, ignore_reseller_limits: v.ignore_reseller_limits || undefined };
        if (single) {
          const res = await api<{ php_version_changed: string | null; unchanged: boolean }>(`/api/admin/accounts/${single.id}/package`, { method: 'POST', body });
          showWarnings(res);
          const { toast } = await import('sonner');
          if (res.unchanged) toast.info(t('Akun sudah memakai paket ini.', 'The account already uses this package.'));
          else toast.success(t(`Berhasil mengganti paket ${single.username}`, `Package of ${single.username} changed`));
          if (res.php_version_changed) toast.info(t(`Versi PHP diganti dari ${res.php_version_changed} karena tidak diizinkan paket baru.`, `PHP was moved from ${res.php_version_changed} because the new package does not allow it.`));
        } else {
          onBulk(await api<BulkResult>('/api/admin/accounts/bulk', { method: 'POST', body: { action: 'change_package', ids: accs.map((a) => a.id), ...body } }));
        }
        onDone();
        onClose();
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Paket baru', 'New package')} required>
          <Select placeholder={t('Pilih paket…', 'Choose a package…')} options={options} value={form.values.package_id} onChange={(e) => form.setValue('package_id', e.target.value)} />
        </FormField>

        {single && pid > 0 && check.isLoading && <Spinner label={t('Memeriksa kecocokan paket…', 'Checking the package…')} />}
        {c && (
          <div className="grid gap-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge tone={c.direction === 'upgrade' ? 'success' : c.direction === 'downgrade' ? 'warning' : 'neutral'} icon={c.direction === 'downgrade' ? ArrowDownRight : c.direction === 'upgrade' ? ArrowUpRight : undefined}>
                {c.direction === 'upgrade' ? t('Naik paket', 'Upgrade') : c.direction === 'downgrade' ? t('Turun paket', 'Downgrade') : c.direction === 'same' ? t('Paket sama', 'Same package') : t('Paket baru', 'New')}
              </Badge>
              <span className="text-fg-muted">{c.from?.name ?? '-'} → <strong className="text-fg">{c.to.name}</strong></span>
            </div>
            {c.violations.length === 0 && !resellerBlocked && (
              <Alert tone="success" icon={CheckCircle2}>{t('Pemakaian saat ini muat di paket baru.', 'Current usage fits the new package.')}</Alert>
            )}
            {c.violations.length > 0 && (
              <Alert tone="warning" title={t('Pemakaian melebihi batas paket baru', 'Usage exceeds the new package limits')}>
                <ul className="mt-1 grid gap-0.5 text-sm">
                  {c.violations.map((vio) => (
                    <li key={vio.key} className="flex justify-between gap-3">
                      <span>{limitName(vio.key)}</span>
                      <span className="font-mono text-xs">{formatNumber(vio.usage)} / {formatNumber(vio.limit)}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-3">
                  <Switch {...form.bindCheck('force')} label={t('Tetap terapkan (akun bisa melewati batas)', 'Apply anyway (the account may exceed limits)')} />
                </div>
              </Alert>
            )}
            {resellerBlocked && (
              <Alert tone="danger" title={t('Melebihi kapasitas reseller', 'Over the reseller capacity')}>
                {c.reseller?.error}
                {m?.can.change_reseller && <div className="mt-2"><Switch {...form.bindCheck('ignore_reseller_limits')} label={t('Abaikan batas reseller (super admin)', 'Ignore reseller limits (super admin)')} /></div>}
              </Alert>
            )}
            {c.php_version_will_change && <Alert tone="info">{t('Versi PHP akun akan dipindah ke versi yang diizinkan paket baru.', 'The account PHP version will move to one the new package allows.')}</Alert>}
          </div>
        )}
        {!single && (
          <Alert tone="info">
            {t('Akun yang pemakaiannya melebihi batas paket baru akan dilewati, kecuali Anda memilih "Tetap terapkan". Hasil per akun ditampilkan setelahnya.', 'Accounts whose usage exceeds the new limits are skipped unless you choose "Apply anyway". You will see a per-account result afterwards.')}
            <div className="mt-2 grid gap-2"><Switch {...form.bindCheck('force')} label={t('Tetap terapkan', 'Apply anyway')} /></div>
          </Alert>
        )}
        {hasOverrides && (
          <Switch {...form.bindCheck('clear_overrides')} label={t('Hapus penyesuaian batas khusus', 'Remove custom limit overrides')} description={t('Akun akan memakai batas paket baru apa adanya.', 'The account will use the new package limits as they are.')} />
        )}
      </div>
    </FormDialog>
  );
}

// ---------------------------------------------------------------- reset password

export function PasswordDialog({ acc, minLength, onClose }: { acc: ActionTarget; minLength?: number; onClose: () => void }) {
  const form = useForm({ mode: 'generate', password: '', panelToo: true });
  const [result, setResult] = useState<string | null>(null);
  const [panelSet, setPanelSet] = useState(false);
  const save = useApiMutation<{ generate?: boolean; password?: string; panel_too?: boolean }, { ok: boolean; password?: string; panel_too?: boolean }>({
    url: `/api/admin/accounts/${acc.id}/password`,
    errorToast: false,
    onSuccess: (res) => showWarnings(res),
  });

  if (result) {
    return (
      <Dialog open onOpenChange={(v) => !v && onClose()} icon={KeyRound} title={t('Kata sandi baru siap', 'New password is ready')} footer={<Button onClick={onClose}>{t('Selesai', 'Done')}</Button>}>
        <div className="grid gap-3">
          <p className="text-sm text-fg-muted">{t('Salin dan kirim ke pelanggan sekarang. Demi keamanan, kata sandi ini tidak ditampilkan lagi.', 'Copy it and send it to the customer now. For security it is not shown again.')}</p>
          {panelSet && <p className="text-sm text-fg-muted">{t(`Kata sandi ini juga untuk login panel, dengan nama pengguna ${acc.username}.`, `It is also the panel login password, with the username ${acc.username}.`)}</p>}
          <ReadonlyField value={result} />
        </div>
      </Dialog>
    );
  }
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={KeyRound}
      title={t(`Reset kata sandi ${acc.username}`, `Reset password of ${acc.username}`)}
      description={t('Mengganti kata sandi hosting (FTP/SSH). Centang opsi di bawah agar pelanggan juga login ke panel dengan kata sandi yang sama.', 'Changes the hosting password (FTP/SSH). Tick the option below so the customer also signs in to the panel with the same password.')}
      submitLabel={t('Ganti kata sandi', 'Change password')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        if (v.mode === 'manual' && !v.password) return void form.setError('password', t('Wajib diisi', 'Required'));
        const problem = v.mode === 'manual' ? passwordProblem(v.password, minLength) : null;
        if (problem) return void form.setError('password', tm(problem));
        const res = await save.mutateAsync({ ...(v.mode === 'generate' ? { generate: true } : { password: v.password }), panel_too: v.panelToo });
        setPanelSet(!!res.panel_too);
        if (res.password) setResult(res.password);
        else {
          const { toast } = await import('sonner');
          toast.success(t(`Berhasil mengganti kata sandi ${acc.username}`, `Password of ${acc.username} changed`));
          onClose();
        }
      })}
    >
      <div className="grid gap-4">
        <RadioGroup
          value={form.values.mode}
          onValueChange={(v) => form.setValue('mode', v)}
          options={[
            { value: 'generate', label: t('Buatkan kata sandi acak yang kuat', 'Generate a strong random password'), description: t('Direkomendasikan. Akan ditampilkan sekali.', 'Recommended. Shown once.') },
            { value: 'manual', label: t('Saya ketik sendiri', 'I will type one') },
          ]}
        />
        {form.values.mode === 'manual' && (
          <FormField label={t('Kata sandi baru', 'New password')} error={form.errors.password} hint={minLength ? t(`Minimal ${minLength} karakter dan tidak memuat nama pengguna.`, `At least ${minLength} characters and must not contain the username.`) : undefined}>
            <PasswordInput generate showStrength value={form.values.password} onValueChange={(v) => form.setValue('password', v)} />
          </FormField>
        )}
        <Checkbox
          checked={form.values.panelToo}
          onCheckedChange={(v) => form.setValue('panelToo', v === true)}
          label={t('Jadikan juga kata sandi login panel pelanggan', 'Also make it the customer panel login password')}
          description={t(`Pelanggan bisa login dengan nama pengguna ${acc.username}, nama pengguna panel, atau email. Sesi pelanggan yang sedang aktif akan keluar.`, `The customer can sign in with ${acc.username}, the panel username or the email. Active customer sessions are signed out.`)}
        />
        {form.errors.panel_too && <p className="text-sm text-danger">{form.errors.panel_too}</p>}
      </div>
    </FormDialog>
  );
}

