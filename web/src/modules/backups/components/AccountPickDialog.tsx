import { HardDrive } from 'lucide-react';
import { useState } from 'react';
import { FormDialog, FormField, Input, Select } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi } from '@/lib/query';
import { itemsOf } from '../api';

interface Acc { id: number; username: string; primary_domain: string }

/** Staff picks the account that a manual backup is made for. */
export function AccountPickDialog({ open, onOpenChange, onPick }: { open: boolean; onOpenChange: (v: boolean) => void; onPick: (id: number) => void }) {
  const [search, setSearch] = useState('');
  const [id, setId] = useState('');
  const q = useApi<any>(open ? '/api/admin/accounts' : null, { params: { search: search || undefined, perPage: 30, status: 'active' }, keepPrevious: true });
  const items = itemsOf<Acc>(q.data);
  return (
    <FormDialog open={open} onOpenChange={onOpenChange} icon={HardDrive} title={t('Cadangkan akun', 'Back up an account')} description={t('Pilih akun hosting yang ingin dicadangkan sekarang.', 'Choose the hosting account to back up right now.')}
      submitLabel={t('Lanjut', 'Next')} submitDisabled={!id} onSubmit={(e) => { e.preventDefault(); onOpenChange(false); onPick(Number(id)); }}>
      <div className="grid gap-4">
        <FormField label={t('Cari akun', 'Search accounts')}><Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('Nama pengguna atau domain', 'Username or domain')} /></FormField>
        <FormField label={t('Akun', 'Account')} required>
          <Select value={id} onChange={(e) => setId(e.target.value)} placeholder={t('Pilih akun', 'Choose an account')} options={items.map((a) => ({ value: String(a.id), label: `${a.username} · ${a.primary_domain}` }))} />
        </FormField>
      </div>
    </FormDialog>
  );
}
