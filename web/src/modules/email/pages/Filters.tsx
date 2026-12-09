import { ArrowDown, ArrowUp, Code2, Filter, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Alert, Badge, Button, Card, CardContent, confirm, EmptyState, ErrorState, FormDialog, FormField, IconButton, Input, PageHeader, RadioGroup, Select, Sheet, Skeleton, Switch, CodeBlock } from '@/components/ui';
import { t, tm } from '@/lib/i18n';
import { api, errorMessage } from '@/lib/api';
import { toast } from 'sonner';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ActionRows, ConditionRows, describeRule } from '../components/RuleBuilder';
import { EMAIL_RE, useAllMailboxes, useEmailBase, type Condition, type FilterAction, type MailFilter } from '../api';

export default function Filters() {
  const { base, accountId } = useEmailBase();
  const [params, setParams] = useSearchParams();
  const boxes = useAllMailboxes();
  const items = boxes.data?.items ?? [];
  const fallback = items.find((b) => b.filters_count > 0) ?? items[0];
  const mailboxId = Number(params.get('mailbox')) || fallback?.id || 0;
  useEffect(() => { if (!params.get('mailbox') && fallback) setParams({ mailbox: String(fallback.id) }, { replace: true }); }, [fallback, params, setParams]);
  const q = useApi<{ items: MailFilter[] }>(mailboxId ? `${base}/filters` : null, { params: { mailbox_id: mailboxId } });
  const filters = useMemo(() => [...(q.data?.items ?? [])].sort((a, b) => a.position - b.position), [q.data]);
  const [edit, setEdit] = useState<{ row?: MailFilter } | null>(null);
  const [script, setScript] = useState(false);
  const [busy, setBusy] = useState(false);
  const inv = [`${base}/filters`, `${base}/mailboxes`, `/api/accounts/${accountId}`];

  const del = useApiMutation<MailFilter>({ method: 'DELETE', url: (f) => `${base}/filters/${f.id}`, invalidate: inv, success: { id: 'Berhasil menghapus filter', en: 'Filter deleted' } });
  const toggle = useApiMutation<MailFilter>({
    method: 'PUT', url: (f) => `${base}/filters/${f.id}`, invalidate: inv,
    body: (f) => ({ mailbox_id: f.mailbox_id, name: f.name, match_mode: f.match_mode, enabled: !f.enabled, conditions: f.conditions, actions: f.actions }),
    success: null as never,
  });
  const reorder = async (index: number, dir: -1 | 1) => {
    const ids = filters.map((f) => f.id);
    const j = index + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[index], ids[j]] = [ids[j], ids[index]];
    setBusy(true);
    try {
      await api(`${base}/filters/reorder`, { method: 'POST', body: { mailbox_id: mailboxId, order: ids } });
      await q.refetch();
    } finally { setBusy(false); }
  };
  const mailbox = items.find((b) => b.id === mailboxId);

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Filter}
        title={t('Filter Email', 'Email Filters')}
        description={t('Atur email masuk otomatis: pindahkan ke folder, teruskan, tandai atau buang berdasarkan pengirim, subjek dan lainnya.', 'Sort incoming mail automatically: move to a folder, forward, mark or discard based on sender, subject and more.')}
        actions={<>
          <Button variant="outline" icon={Code2} disabled={!mailboxId} onClick={() => setScript(true)}>{t('Lihat skrip Sieve', 'View Sieve script')}</Button>
          <Button icon={Plus} disabled={!mailboxId} onClick={() => setEdit({})}>{t('Buat filter', 'Create filter')}</Button>
        </>}
      />
      {boxes.isLoading ? <Skeleton className="h-10 w-72" /> : items.length === 0 ? (
        <EmptyState icon={Filter} title={t('Buat akun email dulu', 'Create an email account first')} description={t('Filter dipasang per akun email.', 'Filters belong to a mailbox.')} />
      ) : (
        <>
          <div className="max-w-md">
            <FormField label={t('Akun email', 'Mailbox')}>
              <Select value={String(mailboxId)} onChange={(e) => setParams({ mailbox: e.target.value })} options={items.map((b) => ({ value: String(b.id), label: b.filters_count ? t(`${b.address} (${b.filters_count} filter)`, `${b.address} (${b.filters_count} filter${b.filters_count > 1 ? 's' : ''})`) : b.address }))} />
            </FormField>
          </div>
          {q.isLoading ? <div className="grid gap-3"><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /></div>
            : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} />
            : filters.length === 0 ? (
              <EmptyState icon={Filter} title={t('Belum ada filter untuk akun ini', 'No filters for this mailbox yet')}
                description={t('Contoh: semua email dengan subjek "Pesanan" masuk ke folder Pesanan.', 'Example: every email with “Order” in the subject goes to an Orders folder.')}
                action={<Button icon={Plus} onClick={() => setEdit({})}>{t('Buat filter', 'Create filter')}</Button>} />
            ) : (
              <div className="grid gap-3">
                <p className="text-sm text-fg-muted">{t('Filter dijalankan dari atas ke bawah. Urutkan dengan tombol panah.', 'Filters run from top to bottom. Reorder with the arrows.')}</p>
                {filters.map((f, i) => {
                  const d = describeRule(f.match_mode, f.conditions, f.actions);
                  return (
                    <Card key={f.id} className={f.enabled ? '' : 'opacity-70'}>
                      <CardContent className="flex flex-wrap items-start gap-3">
                        <div className="flex flex-col gap-1">
                          <IconButton icon={ArrowUp} label={t('Naikkan', 'Move up')} size="sm" variant="ghost" disabled={i === 0 || busy} onClick={() => void reorder(i, -1).catch((err) => toast.error(errorMessage(err)))} />
                          <IconButton icon={ArrowDown} label={t('Turunkan', 'Move down')} size="sm" variant="ghost" disabled={i === filters.length - 1 || busy} onClick={() => void reorder(i, 1).catch((err) => toast.error(errorMessage(err)))} />
                        </div>
                        <div className="min-w-0 flex-1 basis-64">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold">{f.name}</span>
                            <Badge tone="neutral" size="sm">#{i + 1}</Badge>
                            {!f.enabled && <Badge tone="warning" size="sm">{t('Nonaktif', 'Off')}</Badge>}
                          </div>
                          <p className="mt-1 text-sm text-fg-muted"><span className="font-medium text-fg">{t('Jika', 'If')}</span> {d.when}</p>
                          <p className="text-sm text-fg-muted"><span className="font-medium text-fg">{t('Maka', 'Then')}</span> {d.then}</p>
                        </div>
                        <div className="flex items-center gap-1">
                          <Switch aria-label={t('Aktif', 'Enabled')} checked={f.enabled} onCheckedChange={() => toggle.mutate(f)} />
                          <IconButton icon={Pencil} label={t('Ubah', 'Edit')} variant="ghost" onClick={() => setEdit({ row: f })} />
                          <IconButton icon={Trash2} label={t('Hapus', 'Delete')} variant="ghost" onClick={() => void confirm({
                            title: t(`Hapus filter "${f.name}"?`, `Delete filter "${f.name}"?`), description: t('Email berikutnya tidak lagi diproses oleh filter ini.', 'Future mail is no longer processed by this filter.'),
                            danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => del.mutateAsync(f),
                          })} />
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
        </>
      )}
      {edit && mailbox && <FilterForm key={edit.row?.id ?? 'new'} row={edit.row} mailboxId={mailboxId} address={mailbox.address} invalidateUrls={inv} onClose={() => setEdit(null)} />}
      <ScriptSheet open={script} onClose={() => setScript(false)} mailboxId={mailboxId} address={mailbox?.address} />
    </div>
  );
}

function ScriptSheet({ open, onClose, mailboxId, address }: { open: boolean; onClose: () => void; mailboxId: number; address?: string }) {
  const { base } = useEmailBase();
  const q = useApi<{ script: string }>(open && mailboxId ? `${base}/filters/script` : null, { params: { mailbox_id: mailboxId } });
  return (
    <Sheet open={open} onOpenChange={(v) => { if (!v) onClose(); }} size="lg" title={t('Skrip Sieve', 'Sieve script')} description={t(`Skrip yang dibuat dari filter dan balasan otomatis ${address ?? ''}. Hanya untuk dilihat.`, `Script generated from the filters and autoresponder of ${address ?? ''}. Read only.`)}>
      {q.isLoading ? <Skeleton className="h-64 w-full" /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <CodeBlock code={q.data?.script || t('# Belum ada aturan', '# No rules yet')} title="sieve" wrap />}
    </Sheet>
  );
}

function FilterForm({ row, mailboxId, address, invalidateUrls, onClose }: { row?: MailFilter; mailboxId: number; address: string; invalidateUrls: string[]; onClose: () => void }) {
  const { base } = useEmailBase();
  const form = useForm(
    {
      name: row?.name ?? '', match_mode: (row?.match_mode ?? 'all') as string, enabled: row?.enabled ?? true,
      conditions: (row?.conditions ?? [{ field: 'subject', op: 'contains', value: '' }]) as Condition[],
      actions: (row?.actions ?? [{ type: 'fileinto', value: '' }]) as FilterAction[],
    },
    {
      validate: (v) => {
        const badC = v.conditions.find((c) => !c.value.trim() || (c.field === 'header' && !(c.header ?? '').trim()) || (c.field === 'size' && !(Number(c.value) > 0)));
        const badA = v.actions.find((a) => ['fileinto', 'redirect', 'reject'].includes(a.type) && !(a.value ?? '').trim());
        const badMail = v.actions.find((a) => a.type === 'redirect' && (a.value ?? '').trim() && !EMAIL_RE.test(a.value!.trim()));
        const reject = v.actions.some((a) => a.type === 'reject') && v.actions.some((a) => a.type === 'fileinto' || a.type === 'redirect');
        return {
          name: !v.name.trim() ? { id: 'Beri nama filter', en: 'Give the filter a name' } : v.name.length > 80 && { id: 'Maksimal 80 karakter', en: 'At most 80 characters' },
          conditions: badC && { id: 'Lengkapi semua syarat (nilai tidak boleh kosong)', en: 'Complete every condition (no empty values)' },
          actions: reject ? { id: 'Tolak tidak bisa digabung dengan pindah folder atau teruskan', en: 'Reject cannot be combined with move or forward' }
            : badMail ? { id: 'Alamat tujuan teruskan tidak valid', en: 'The forward address is not valid' }
            : badA && { id: 'Lengkapi semua tindakan', en: 'Complete every action' },
        };
      },
    },
  );
  const save = useApiMutation({
    method: row ? 'PUT' : 'POST', url: row ? `${base}/filters/${row.id}` : `${base}/filters`, invalidate: invalidateUrls, errorToast: false,
    success: row ? { id: 'Berhasil menyimpan filter', en: 'Filter saved' } : { id: 'Berhasil membuat filter', en: 'Filter created' },
  });
  const fe = (k: 'conditions' | 'actions') => { const e = form.errors[k]; return e ? tm(e as never) : undefined; };
  return (
    <FormDialog
      open
      onOpenChange={(v) => { if (!v) onClose(); }}
      icon={Filter}
      size="2xl"
      title={row ? t('Ubah filter', 'Edit filter') : t('Buat filter', 'Create filter')}
      description={address}
      submitLabel={row ? t('Simpan', 'Save') : t('Buat filter', 'Create filter')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const conditions = v.conditions.map((c) => ({ field: c.field, op: c.op, value: c.value.trim(), ...(c.field === 'header' ? { header: (c.header ?? '').trim() } : {}) }));
        const actions = v.actions.map((a) => ({ type: a.type, ...(['fileinto', 'redirect', 'reject'].includes(a.type) ? { value: (a.value ?? '').trim() } : {}), ...(a.type === 'redirect' ? { copy: !!a.copy } : {}) }));
        await save.mutateAsync({ mailbox_id: mailboxId, name: v.name.trim(), match_mode: v.match_mode, enabled: v.enabled, conditions, actions });
        onClose();
      })}
    >
      <div className="grid gap-5">
        <FormField label={t('Nama filter', 'Filter name')} error={form.errors.name} required>
          <Input autoFocus placeholder={t('Pesanan masuk', 'Incoming orders')} {...form.bind('name')} />
        </FormField>
        <div className="grid gap-3">
          <div className="text-sm font-semibold">{t('1. Jika email…', '1. If an email…')}</div>
          <RadioGroup value={form.values.match_mode} onValueChange={(v) => form.setValue('match_mode', v)} orientation="horizontal"
            options={[{ value: 'all', label: t('memenuhi SEMUA syarat', 'matches ALL conditions') }, { value: 'any', label: t('memenuhi SALAH SATU syarat', 'matches ANY condition') }]} />
          <ConditionRows value={form.values.conditions} onChange={(v) => form.setValue('conditions', v)} errors={fe('conditions')} />
        </div>
        <div className="grid gap-3">
          <div className="text-sm font-semibold">{t('2. Maka…', '2. Then…')}</div>
          <ActionRows value={form.values.actions} onChange={(v) => form.setValue('actions', v)} errors={fe('actions')} />
        </div>
        <Switch {...form.bindCheck('enabled')} label={t('Filter aktif', 'Filter enabled')} />
        <Alert tone="neutral">{t('Mengubah filter langsung berlaku untuk email baru. Email yang sudah ada di kotak masuk tidak diubah.', 'Changes apply to new mail immediately. Mail already in the inbox is not touched.')}</Alert>
      </div>
    </FormDialog>
  );
}
