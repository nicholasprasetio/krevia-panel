import { Power } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, FormDialog, FormField, Input, Select } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { t, type Msg } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ADMIN } from '../api';

export function RebootDialog({ open, onOpenChange, hostname, rebootRequired }: { open: boolean; onOpenChange: (v: boolean) => void; hostname: string; rebootRequired?: boolean }) {
  const form = useForm({ hostname: '', delay: '5' });
  const reboot = useApiMutation<{ hostname: string; delay_minutes: number }, { ok: boolean; immediate: boolean; scheduled_at: string | null; message: Msg }>({
    url: `${ADMIN}/reboot`,
    invalidate: [`${ADMIN}/info`, `${ADMIN}/reboot`],
    errorToast: false,
    success: () => null,
  });
  const delays = [
    { value: '0', label: t('Sekarang (dalam beberapa detik)', 'Now (within a few seconds)') },
    { value: '1', label: t('1 menit lagi', 'In 1 minute') },
    { value: '5', label: t('5 menit lagi', 'In 5 minutes') },
    { value: '15', label: t('15 menit lagi', 'In 15 minutes') },
    { value: '30', label: t('30 menit lagi', 'In 30 minutes') },
    { value: '60', label: t('1 jam lagi', 'In 1 hour') },
    { value: '240', label: t('4 jam lagi', 'In 4 hours') },
    { value: '720', label: t('12 jam lagi', 'In 12 hours') },
  ];
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) form.reset();
      }}
      icon={Power}
      tone="danger"
      danger
      title={t('Mulai ulang server?', 'Restart the server?')}
      description={t('Semua website, email, database, dan panel ini akan tidak bisa diakses selama beberapa menit sampai server menyala kembali.', 'All websites, email, databases and this panel will be unreachable for a few minutes until the server is back.')}
      submitLabel={t('Mulai ulang', 'Restart')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const res = await reboot.mutateAsync({ hostname: v.hostname, delay_minutes: Number(v.delay) });
        toast.success(
          res.immediate || !res.scheduled_at
            ? t('Berhasil memulai restart server. Panel akan terputus beberapa menit.', 'Server restart started. The panel will be unreachable for a few minutes.')
            : t(`Berhasil menjadwalkan restart server pada ${formatDateTime(res.scheduled_at)}`, `Server restart scheduled for ${formatDateTime(res.scheduled_at)}`),
        );
        onOpenChange(false);
        form.reset();
      })}
    >
      <div className="grid gap-4">
        {rebootRequired && <Alert tone="info">{t('Ada pembaruan yang baru berlaku setelah server dimulai ulang.', 'Some updates only take effect after a restart.')}</Alert>}
        <FormField label={t('Kapan?', 'When?')} hint={t('Jadwalkan di jam sepi agar pelanggan tidak terganggu.', 'Pick a quiet hour so customers are not disturbed.')}>
          <Select options={delays} {...form.bind('delay')} />
        </FormField>
        <FormField label={t(`Ketik "${hostname}" untuk melanjutkan`, `Type "${hostname}" to continue`)} error={form.errors.hostname} required>
          <Input mono autoComplete="off" placeholder={hostname} {...form.bind('hostname')} />
        </FormField>
      </div>
    </FormDialog>
  );
}
