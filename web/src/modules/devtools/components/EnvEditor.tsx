import { Plus, Trash2 } from 'lucide-react';
import { Button, IconButton, Input, Switch } from '@/components/ui';
import { t } from '@/lib/i18n';
import { MASK, type EnvItem } from '../api';

export function EnvEditor({ value, onChange, error }: { value: EnvItem[]; onChange: (v: EnvItem[]) => void; error?: string }) {
  const set = (i: number, patch: Partial<EnvItem>) => onChange(value.map((e, idx) => (idx === i ? { ...e, ...patch } : e)));
  return (
    <div className="grid gap-3">
      {value.length === 0 && <p className="text-sm text-fg-muted">{t('Belum ada variabel. Tambahkan untuk menyimpan pengaturan seperti DATABASE_URL atau kunci API.', 'No variables yet. Add some to store settings like DATABASE_URL or API keys.')}</p>}
      {value.map((e, i) => (
        <div key={i} className="grid gap-2 rounded-lg border border-line p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto_auto] sm:items-center sm:border-0 sm:p-0">
          <Input mono aria-label={t(`Nama variabel ${i + 1}`, `Variable name ${i + 1}`)} placeholder="NAMA_VARIABEL" value={e.key} onChange={(ev) => set(i, { key: ev.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })} spellCheck={false} />
          <Input
            mono
            aria-label={t(`Nilai variabel ${i + 1}`, `Variable value ${i + 1}`)}
            placeholder={t('nilai', 'value')}
            type={e.secret ? 'password' : 'text'}
            autoComplete="off"
            value={e.value}
            onChange={(ev) => set(i, { value: ev.target.value })}
            spellCheck={false}
          />
          <Switch size="sm" checked={!!e.secret} onCheckedChange={(v) => set(i, { secret: v, ...(v ? {} : e.value === MASK ? { value: '' } : {}) })} label={t('Rahasia', 'Secret')} />
          <IconButton icon={Trash2} label={t(`Hapus variabel ${e.key || i + 1}`, `Remove variable ${e.key || i + 1}`)} variant="ghost" onClick={() => onChange(value.filter((_, idx) => idx !== i))} />
        </div>
      ))}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <div>
        <Button type="button" variant="outline" size="sm" icon={Plus} onClick={() => onChange([...value, { key: '', value: '', secret: false }])}>
          {t('Tambah variabel', 'Add variable')}
        </Button>
      </div>
    </div>
  );
}
