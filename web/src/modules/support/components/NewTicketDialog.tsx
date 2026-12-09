import { LifeBuoy } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { FormDialog, FormField, Input, SearchInput, Select, Textarea } from '@/components/ui';
import { t, tm } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { PRIORITIES, PRIORITY_LABEL, ticketUrl, type Area, type Department, type TicketDetail } from '../api';
import { AttachmentPicker, useAttachments } from './Attachments';

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  area: Area;
  accountId?: number;
  /** Hosting: the hosting account the ticket is linked to (omit when the package has no "support" feature). */
  linkAccountId?: number;
}

export function NewTicketDialog({ open, onOpenChange, area, accountId, linkAccountId }: Props) {
  const navigate = useNavigate();
  const staff = area === 'admin';
  const form = useForm({ subject: '', message: '', department_id: '', priority: 'normal', user_id: '', account_id: '' });
  const att = useAttachments();
  const [custSearch, setCustSearch] = useState('');

  const depts = useApi<{ items: Department[] }>(open ? '/api/support/departments' : null, { staleTime: 5 * 60_000 });
  const customers = useApi<{ items: { id: number; name: string | null; username: string; email: string }[] }>(open && staff ? '/api/admin/customers' : null, {
    params: { search: custSearch, perPage: 20 }, retry: false, keepPrevious: true,
  });
  const accounts = useApi<{ items: { id: number; username: string; primary_domain?: string; domain?: string }[] }>(open && staff && form.values.user_id ? '/api/admin/accounts' : null, {
    params: { owner_id: form.values.user_id, perPage: 50 }, retry: false,
  });

  const create = useApiMutation<Record<string, unknown>, TicketDetail>({
    // Hosting tickets linked to the account go through the account route (it checks the package feature and suspension).
    url: !staff && linkAccountId ? `/api/accounts/${linkAccountId}/support/tickets` : '/api/support/tickets',
    invalidate: ['/api/support/tickets', '/api/support/summary', linkAccountId ? `/api/accounts/${linkAccountId}` : '/api/support/summary'],
    errorToast: false,
    success: { id: 'Berhasil membuat tiket', en: 'Ticket created' },
  });

  const deptItems = depts.data?.items ?? [];
  const defaultDept = deptItems.find((d) => d.is_default) ?? deptItems[0];
  const deptValue = form.values.department_id || (defaultDept ? String(defaultDept.id) : '');

  const close = (v: boolean) => {
    onOpenChange(v);
    if (!v) {
      att.discard();
      form.reset();
      setCustSearch('');
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={close}
      icon={LifeBuoy}
      size="lg"
      title={t('Buat tiket baru', 'New ticket')}
      description={staff
        ? t('Buka tiket atas nama pelanggan, atau untuk Anda sendiri.', 'Open a ticket on behalf of a customer, or for yourself.')
        : t('Ceritakan kendala Anda. Semakin jelas, semakin cepat kami membantu.', 'Tell us what is wrong. The clearer you are, the faster we can help.')}
      submitLabel={t('Kirim tiket', 'Submit ticket')}
      submitting={form.submitting}
      submitDisabled={att.busy}
      onSubmit={form.handleSubmit(async (v) => {
        const body: Record<string, unknown> = {
          subject: v.subject.trim(),
          message: v.message,
          priority: v.priority,
          department_id: deptValue ? Number(deptValue) : undefined,
          attachments: att.ids.length ? att.ids : undefined,
        };
        if (staff && v.user_id) {
          body.user_id = Number(v.user_id);
          if (v.account_id) body.account_id = Number(v.account_id);
        }
        const res = await create.mutateAsync(body);
        att.clear();
        form.reset();
        onOpenChange(false);
        navigate(ticketUrl(area, accountId, res.id));
      })}
    >
      <div className="grid gap-4">
        {staff && (
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('Pelanggan', 'Customer')} hint={t('Kosongkan untuk tiket atas nama Anda sendiri.', 'Leave empty for a ticket in your own name.')} error={form.errors.user_id} htmlFor="nt-customer"
              >
              <>
                <SearchInput value={custSearch} onValueChange={setCustSearch} placeholder={t('Cari pelanggan…', 'Search customers…')} className="mb-2" />
                <Select
                  id="nt-customer"
                  value={form.values.user_id}
                  onChange={(e) => form.setValues({ user_id: e.target.value, account_id: '' })}
                  placeholder={t('Tanpa pelanggan', 'No customer')}
                  options={(customers.data?.items ?? []).map((c) => ({ value: String(c.id), label: `${c.name || c.username} (${c.email})` }))}
                />
              </>
            </FormField>
            <FormField label={t('Akun hosting', 'Hosting account')} optional error={form.errors.account_id}>
              <Select
                {...form.bind('account_id')}
                disabled={!form.values.user_id}
                placeholder={t('Tanpa akun', 'No account')}
                options={(accounts.data?.items ?? []).map((a) => ({ value: String(a.id), label: a.primary_domain || a.domain || a.username }))}
              />
            </FormField>
          </div>
        )}
        <FormField label={t('Subjek', 'Subject')} error={form.errors.subject} required hint={t('Ringkas, misalnya "Website tidak bisa dibuka".', 'Short, for example "My website does not load".')}>
          <Input autoFocus maxLength={200} {...form.bind('subject')} />
        </FormField>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Departemen', 'Department')} error={form.errors.department_id}>
            <Select
              value={deptValue}
              onChange={(e) => form.setValue('department_id', e.target.value)}
              options={deptItems.map((d) => ({ value: String(d.id), label: d.name }))}
            />
          </FormField>
          <FormField label={t('Prioritas', 'Priority')} error={form.errors.priority}>
            <Select {...form.bind('priority')} options={PRIORITIES.map((p) => ({ value: p, label: tm(PRIORITY_LABEL[p]) }))} />
          </FormField>
        </div>
        <FormField label={t('Pesan', 'Message')} error={form.errors.message} required>
          <Textarea rows={7} maxLength={20000} placeholder={t('Apa yang terjadi? Sejak kapan? Apa yang sudah Anda coba?', 'What happened? Since when? What have you tried?')} {...form.bind('message')} />
        </FormField>
        <AttachmentPicker att={att} />
      </div>
    </FormDialog>
  );
}
