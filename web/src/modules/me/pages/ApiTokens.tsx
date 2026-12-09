import { Code, KeyRound, Pencil, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, CodeBlock, confirm, CopyButton, DataTable, Dialog, FormDialog, FormField, Input, PageHeader, RadioGroup, Select, Textarea, UsageMeter, type Column } from '@/components/ui';
import { isStaff, useMe, useServerModule } from '@/lib/auth';
import { formatDate, formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import type { ApiTokenRow } from '../api';
import { useSessionOnly } from '../api';
import { SessionOnlyNotice } from '../components/SessionOnlyNotice';

/** "YYYY-MM-DD" -> end of that day in the browser's time zone, e.g. "2027-06-30T23:59:59+07:00". */
function endOfLocalDay(date: string): string {
  const off = -new Date(`${date}T12:00:00`).getTimezoneOffset();
  const a = Math.abs(off);
  return `${date}T23:59:59${off < 0 ? '-' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

interface TokenList { items: ApiTokenRow[]; total: number; max: number }

export default function ApiTokens() {
  const { blocked, apiToken } = useSessionOnly();
  const q = useApi<TokenList>(apiToken ? null : '/api/me/tokens');
  const [editing, setEditing] = useState<ApiTokenRow | 'new' | null>(null);
  const [secret, setSecret] = useState<{ token: ApiTokenRow; secret: string } | null>(null);
  const revoke = useApiMutation<ApiTokenRow>({ method: 'DELETE', url: (r) => `/api/me/tokens/${r.id}`, invalidate: ['/api/me/tokens', '/api/me/security'], success: { id: 'Berhasil mencabut token', en: 'Token revoked successfully' } });
  const rows = q.data?.items ?? [];
  const max = q.data?.max ?? 25;

  const columns: Column<ApiTokenRow>[] = [
    {
      key: 'name', header: t('Nama', 'Name'), primary: true,
      render: (r) => (
        <div>
          <span className="font-medium">{r.name}</span>
          <p className="font-mono text-xs text-fg-subtle">{r.prefix}…</p>
        </div>
      ),
    },
    {
      key: 'read_only', header: t('Akses', 'Access'),
      render: (r) => (
        <div className="flex flex-wrap gap-1.5">
          <Badge tone={r.read_only ? 'info' : 'neutral'}>{r.read_only ? t('Hanya baca', 'Read-only') : t('Baca & tulis', 'Read & write')}</Badge>
          <Badge tone="neutral" outline>{r.account ? r.account.primary_domain || r.account.username : t('Semua akun', 'All accounts')}</Badge>
        </div>
      ),
    },
    {
      key: 'ip_allowlist', header: t('Batasan IP', 'IP allowlist'), hideBelowLg: true,
      render: (r) => (r.ip_allowlist.length ? <span className="font-mono text-xs">{r.ip_allowlist.slice(0, 2).join(', ')}{r.ip_allowlist.length > 2 ? ` +${r.ip_allowlist.length - 2}` : ''}</span> : <span className="text-fg-subtle">{t('Semua IP', 'Any IP')}</span>),
    },
    { key: 'last_used_at', header: t('Terakhir dipakai', 'Last used'), hideBelowLg: true, render: (r) => (r.last_used_at ? formatRelative(r.last_used_at) : t('Belum pernah', 'Never')) },
    {
      key: 'expires_at', header: t('Berlaku sampai', 'Expires'),
      render: (r) => (r.expired || r.status === 'expired'
        ? <Badge tone="danger" dot>{t('Kedaluwarsa', 'Expired')}</Badge>
        : r.expires_at ? formatDate(r.expires_at) : <span className="text-fg-subtle">{t('Tanpa batas', 'No expiry')}</span>),
    },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Code}
        title={t('Token API', 'API tokens')}
        description={t('Token memberi skrip atau aplikasi luar akses ke panel tanpa kata sandi Anda. Batasi seperlunya.', 'Tokens give scripts or external apps access to the panel without your password. Restrict them as much as you can.')}
        actions={<Button icon={Plus} disabled={blocked || rows.length >= max} onClick={() => setEditing('new')}>{t('Buat token', 'Create token')}</Button>}
      />
      <SessionOnlyNotice />
      {!apiToken && q.data && <UsageMeter compact label={t('Token terpakai', 'Tokens used')} value={rows.length} limit={max} unit="count" icon={KeyRound} />}
      <DataTable<ApiTokenRow>
        rows={rows}
        columns={columns}
        loading={q.isLoading && !apiToken}
        error={q.error}
        onRetry={() => void q.refetch()}
        pageSize={0}
        rowActions={(r) => [
          { label: t('Ubah', 'Edit'), icon: Pencil, onSelect: () => setEditing(r), disabled: blocked },
          {
            label: t('Cabut token', 'Revoke token'), icon: Trash2, danger: true, separator: true, disabled: blocked,
            onSelect: () => void confirm({
              title: t(`Cabut token "${r.name}"?`, `Revoke token "${r.name}"?`),
              description: t('Skrip atau aplikasi yang memakai token ini langsung kehilangan akses. Tidak bisa dibatalkan.', 'Scripts or apps using this token lose access immediately. This cannot be undone.'),
              danger: true, confirmLabel: t('Cabut', 'Revoke'),
              onConfirm: () => revoke.mutateAsync(r),
            }),
          },
        ]}
        empty={{
          icon: Code,
          title: t('Belum ada token API', 'No API tokens yet'),
          description: t('Buat token untuk otomatisasi, misalnya deploy dari GitHub Actions atau monitoring uptime.', 'Create a token for automation, such as deploys from GitHub Actions or uptime monitoring.'),
          action: <Button icon={Plus} disabled={blocked} onClick={() => setEditing('new')}>{t('Buat token', 'Create token')}</Button>,
        }}
      />
      <TokenFormDialog target={editing} onClose={() => setEditing(null)} onCreated={setSecret} />
      <SecretDialog data={secret} onClose={() => setSecret(null)} />
    </div>
  );
}

function TokenFormDialog({ target, onClose, onCreated }: { target: ApiTokenRow | 'new' | null; onClose: () => void; onCreated: (d: { token: ApiTokenRow; secret: string }) => void }) {
  const me = useMe();
  const hasAccounts = useServerModule('accounts');
  // Staff manage accounts they do not own personally: offer every account in their scope (GET /accounts).
  const scope = useApi<{ items: { id: number; username: string; primary_domain: string }[] }>(target && isStaff(me) && hasAccounts ? '/api/accounts?perPage=200&sort=domain' : null);
  const edit = target && target !== 'new' ? target : null;
  const form = useForm({ name: '', mode: 'rw', account_id: '', ips: '', expiry: 'never', date: '' });
  const [loadedFor, setLoadedFor] = useState<unknown>(null);
  if (target !== loadedFor) {
    setLoadedFor(target);
    if (edit) {
      form.reset({
        name: edit.name, mode: edit.read_only ? 'ro' : 'rw', account_id: edit.account ? String(edit.account.id) : '', ips: edit.ip_allowlist.join('\n'),
        expiry: edit.expires_at ? 'keep' : 'never', date: '',
      });
    } else if (target === 'new') {
      form.reset();
    }
  }
  const create = useApiMutation<Record<string, unknown>, { token: ApiTokenRow; secret: string }>({ url: '/api/me/tokens', invalidate: ['/api/me/tokens', '/api/me/security'], errorToast: false });
  const update = useApiMutation<Record<string, unknown>, { token: ApiTokenRow }>({ method: 'PATCH', url: () => `/api/me/tokens/${edit?.id}`, invalidate: ['/api/me/tokens'], errorToast: false, success: { id: 'Berhasil menyimpan token', en: 'Token saved successfully' } });
  const v = form.values;
  const clearPrefix = (prefix: string) => Object.keys(form.errors).forEach((k) => { if (k.startsWith(prefix) && form.errors[k as keyof typeof form.errors]) form.setError(k, undefined); });
  const errOf = (prefix: string) => Object.entries(form.errors).find(([k, m]) => k.startsWith(prefix) && m)?.[1] as string | undefined;

  const accountOptions = [{ value: '', label: t('Semua akun hosting saya', 'All my hosting accounts') }, ...[...me.accounts, ...(scope.data?.items ?? []).filter((a) => !me.accounts.some((m) => m.id === a.id))].map((a) => ({ value: String(a.id), label: `${a.primary_domain || a.username} (${a.username})` }))];
  if (edit?.account && !accountOptions.some((o) => o.value === String(edit.account!.id))) accountOptions.push({ value: String(edit.account.id), label: `${edit.account.primary_domain || edit.account.username}` });
  const expiryOptions = [
    ...(edit?.expires_at ? [{ value: 'keep', label: t(`Tetap (${formatDate(edit.expires_at)})`, `Keep (${formatDate(edit.expires_at)})`) }] : []),
    { value: 'never', label: t('Tanpa batas waktu', 'Never expires') },
    { value: '30', label: t('30 hari', '30 days') },
    { value: '90', label: t('90 hari', '90 days') },
    { value: '365', label: t('1 tahun', '1 year') },
    { value: 'date', label: t('Pilih tanggal…', 'Pick a date…') },
  ];

  return (
    <FormDialog
      open={!!target}
      onOpenChange={(o) => { if (!o) onClose(); }}
      icon={Code}
      size="lg"
      title={edit ? t(`Ubah token "${edit.name}"`, `Edit token "${edit.name}"`) : t('Buat token API', 'Create API token')}
      description={edit ? undefined : t('Kunci token hanya ditampilkan sekali setelah dibuat.', 'The token key is shown only once, right after creation.')}
      submitLabel={edit ? t('Simpan', 'Save') : t('Buat token', 'Create token')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (x) => {
        const body: Record<string, unknown> = {
          name: x.name.trim(),
          read_only: x.mode === 'ro',
          account_id: x.account_id ? Number(x.account_id) : null,
          ip_allowlist: x.ips.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean),
        };
        if (x.expiry === 'date') body.expires_at = x.date ? endOfLocalDay(x.date) : '';
        else if (x.expiry === 'never') body.expires_at = null;
        else if (x.expiry !== 'keep') body.expires_in_days = Number(x.expiry);
        if (edit) await update.mutateAsync(body);
        else onCreated(await create.mutateAsync(body));
        onClose();
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Nama token', 'Token name')} hint={t('Contoh: Deploy GitHub Actions', 'Example: GitHub Actions deploy')} error={form.errors.name} required>
          <Input autoFocus maxLength={60} {...form.bind('name')} />
        </FormField>
        <FormField label={t('Tingkat akses', 'Access level')} error={form.errors.read_only}>
          <RadioGroup
            variant="cards"
            columns={2}
            value={v.mode}
            onValueChange={(x) => form.setValue('mode', x)}
            options={[
              { value: 'rw', label: t('Baca & tulis', 'Read & write'), description: t('Bisa melihat dan mengubah data.', 'Can view and change data.') },
              { value: 'ro', label: t('Hanya baca', 'Read-only'), description: t('Hanya bisa melihat. Cocok untuk monitoring.', 'View only. Good for monitoring.') },
            ]}
            aria-label={t('Tingkat akses', 'Access level')}
          />
        </FormField>
        <FormField label={t('Batasi ke akun hosting', 'Limit to a hosting account')} hint={t('Token tidak bisa menyentuh akun lain.', 'The token cannot touch other accounts.')} error={form.errors.account_id}>
          <Select options={accountOptions} {...form.bind('account_id')} onChange={(e) => { form.setValue('account_id', e.target.value); clearPrefix('account_id'); }} />
        </FormField>
        <FormField
          label={t('Batasi alamat IP', 'Restrict IP addresses')}
          optional
          hint={t('Satu per baris atau pisahkan koma. Mendukung CIDR, contoh 203.0.113.0/24. Kosong = semua IP. Maks. 20.', 'One per line or comma-separated. CIDR supported, e.g. 203.0.113.0/24. Empty = any IP. Max 20.')}
          error={errOf('ip_allowlist')}
        >
          <Textarea rows={3} mono placeholder={'203.0.113.10\n198.51.100.0/24'} {...form.bind('ips')} onChange={(e) => { form.setValue('ips', e.target.value); clearPrefix('ip_allowlist'); }} />
        </FormField>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Masa berlaku', 'Validity')} error={errOf('expires_in_days') ?? (v.expiry !== 'date' ? errOf('expires_at') : undefined)}>
            <Select options={expiryOptions} {...form.bind('expiry')} onChange={(e) => { form.setValue('expiry', e.target.value); clearPrefix('expires'); }} />
          </FormField>
          {v.expiry === 'date' && (
            <FormField label={t('Berlaku sampai', 'Valid until')} hint={t('Sampai akhir hari itu (waktu perangkat Anda). Maks. 5 tahun.', 'Until the end of that day (your device time). Max 5 years.')} error={form.errors.expires_at} required>
              <Input type="date" {...form.bind('date')} onChange={(e) => { form.setValue('date', e.target.value); clearPrefix('expires'); }} />
            </FormField>
          )}
        </div>
      </div>
    </FormDialog>
  );
}

function SecretDialog({ data, onClose }: { data: { token: ApiTokenRow; secret: string } | null; onClose: () => void }) {
  const [ack, setAck] = useState(false);
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return (
    <Dialog
      open={!!data}
      onOpenChange={() => {}}
      dismissable={false}
      icon={ShieldAlert}
      tone="warning"
      size="lg"
      title={t('Salin token Anda sekarang', 'Copy your token now')}
      description={t('Demi keamanan, token ini hanya ditampilkan sekali. Setelah dialog ditutup, Anda tidak bisa melihatnya lagi. Kalau hilang, cabut dan buat token baru.', 'For safety, this token is shown only once. After you close this dialog you cannot see it again. If you lose it, revoke it and create a new one.')}
      footer={<Button disabled={!ack} onClick={() => { setAck(false); onClose(); }}>{t('Selesai', 'Done')}</Button>}
    >
      {data && (
        <div className="grid gap-4">
          <div className="flex items-center gap-2 rounded-lg border border-line bg-surface-2 p-2">
            <code className="min-w-0 flex-1 select-all break-all px-2 font-mono text-sm" data-testid="token-secret">{data.secret}</code>
            <CopyButton value={data.secret} label={t('Salin', 'Copy')} />
          </div>
          <Alert tone="info" title={t('Cara memakai', 'How to use')}>
            {t('Kirim token di header Authorization pada setiap permintaan API.', 'Send the token in the Authorization header of every API request.')}
          </Alert>
          <CodeBlock code={`curl -H "Authorization: Bearer ${data.secret}" ${origin}/api/me`} wrap />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 size-4 accent-[var(--color-primary)]" checked={ack} onChange={(e) => setAck(e.target.checked)} />
            <span>{t('Saya sudah menyalin dan menyimpan token ini.', 'I have copied and stored this token.')}</span>
          </label>
        </div>
      )}
    </Dialog>
  );
}
