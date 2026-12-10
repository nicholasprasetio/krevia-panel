import { Plus, X } from 'lucide-react';
import { Button, FormField, IconButton, Input, Select, Switch } from '@/components/ui';
import { t, tm } from '@/lib/i18n';
import type { Condition, FilterAction } from '../api';

export const FIELDS: { value: string; label: { id: string; en: string } }[] = [
  { value: 'from', label: { id: 'Pengirim (Dari)', en: 'Sender (From)' } },
  { value: 'to', label: { id: 'Penerima (Kepada)', en: 'Recipient (To)' } },
  { value: 'cc', label: { id: 'Tembusan (Cc)', en: 'Cc' } },
  { value: 'subject', label: { id: 'Subjek', en: 'Subject' } },
  { value: 'body', label: { id: 'Isi pesan', en: 'Message body' } },
  { value: 'header', label: { id: 'Header lain', en: 'Other header' } },
  { value: 'size', label: { id: 'Ukuran pesan', en: 'Message size' } },
];
export const TEXT_OPS: { value: string; label: { id: string; en: string } }[] = [
  { value: 'contains', label: { id: 'berisi', en: 'contains' } },
  { value: 'not_contains', label: { id: 'tidak berisi', en: 'does not contain' } },
  { value: 'is', label: { id: 'sama dengan', en: 'is' } },
  { value: 'is_not', label: { id: 'tidak sama dengan', en: 'is not' } },
  { value: 'begins', label: { id: 'diawali', en: 'begins with' } },
  { value: 'ends', label: { id: 'diakhiri', en: 'ends with' } },
  { value: 'matches', label: { id: 'cocok pola (* dan ?)', en: 'matches pattern (* and ?)' } },
];
export const SIZE_OPS = [
  { value: 'over', label: { id: 'lebih besar dari', en: 'is larger than' } },
  { value: 'under', label: { id: 'lebih kecil dari', en: 'is smaller than' } },
];
export const ACTIONS: { value: string; label: { id: string; en: string } }[] = [
  { value: 'fileinto', label: { id: 'Pindahkan ke folder', en: 'Move to folder' } },
  { value: 'redirect', label: { id: 'Teruskan ke alamat', en: 'Forward to address' } },
  { value: 'markread', label: { id: 'Tandai sudah dibaca', en: 'Mark as read' } },
  { value: 'discard', label: { id: 'Buang pesan', en: 'Discard message' } },
  { value: 'reject', label: { id: 'Tolak dengan pesan', en: 'Reject with message' } },
  { value: 'stop', label: { id: 'Berhenti proses aturan lain', en: 'Stop processing other rules' } },
];

const label = (list: { value: string; label: { id: string; en: string } }[], v: string) => { const f = list.find((x) => x.value === v); return f ? tm(f.label) : v; };

export function describeRule(match: 'all' | 'any', conditions: Condition[], actions: FilterAction[]) {
  const c = conditions.map((x) => {
    const f = x.field === 'header' ? `${x.header || 'Header'}` : label(FIELDS, x.field);
    return `${f} ${label([...TEXT_OPS, ...SIZE_OPS], x.op)} “${x.value}”${x.field === 'size' ? ' KB' : ''}`;
  });
  const a = actions.map((x) => `${label(ACTIONS, x.type)}${x.value ? ` “${x.value}”` : ''}`);
  return {
    when: c.join(match === 'all' ? t(' DAN ', ' AND ') : t(' ATAU ', ' OR ')),
    then: a.join(', '),
  };
}

export function ConditionRows({ value, onChange, errors }: { value: Condition[]; onChange: (v: Condition[]) => void; errors?: string }) {
  const set = (i: number, patch: Partial<Condition>) => onChange(value.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  return (
    <div className="grid gap-3">
      {value.map((c, i) => {
        const ops = c.field === 'size' ? SIZE_OPS : TEXT_OPS;
        return (
          <div key={i} className="grid gap-2 rounded-lg border border-line bg-surface-2/50 p-3 sm:grid-cols-[1fr_1fr_1.4fr_auto] sm:items-start">
            <div className="grid gap-2">
              <Select aria-label={t('Bagian pesan', 'Message part')} value={c.field} options={FIELDS.map((f) => ({ value: f.value, label: f.label }))}
                onChange={(e) => { const field = e.target.value; set(i, { field, op: field === 'size' ? 'over' : c.field === 'size' ? 'contains' : c.op }); }} />
              {c.field === 'header' && <Input aria-label={t('Nama header', 'Header name')} placeholder="X-Spam-Flag" value={c.header ?? ''} onChange={(e) => set(i, { header: e.target.value })} />}
            </div>
            <Select aria-label={t('Syarat', 'Condition')} value={c.op} options={ops.map((o) => ({ value: o.value, label: o.label }))} onChange={(e) => set(i, { op: e.target.value })} />
            <Input aria-label={t('Nilai', 'Value')} type={c.field === 'size' ? 'number' : 'text'} min={c.field === 'size' ? 1 : undefined} suffix={c.field === 'size' ? 'KB' : undefined}
              placeholder={c.field === 'size' ? '1024' : c.field === 'from' ? 'pelanggan@example.com' : t('teks', 'text')} value={c.value} onChange={(e) => set(i, { value: e.target.value })} />
            <IconButton icon={X} label={t('Hapus syarat', 'Remove condition')} variant="ghost" disabled={value.length <= 1} onClick={() => onChange(value.filter((_, j) => j !== i))} />
          </div>
        );
      })}
      {errors && <p className="text-xs text-danger" role="alert">{errors}</p>}
      <div><Button type="button" size="sm" variant="outline" icon={Plus} disabled={value.length >= 10} onClick={() => onChange([...value, { field: 'subject', op: 'contains', value: '' }])}>{t('Tambah syarat', 'Add condition')}</Button></div>
    </div>
  );
}

export function ActionRows({ value, onChange, errors }: { value: FilterAction[]; onChange: (v: FilterAction[]) => void; errors?: string }) {
  const set = (i: number, patch: Partial<FilterAction>) => onChange(value.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  return (
    <div className="grid gap-3">
      {value.map((a, i) => {
        const needsValue = ['fileinto', 'redirect', 'reject'].includes(a.type);
        return (
          <div key={i} className="grid gap-2 rounded-lg border border-line bg-surface-2/50 p-3 sm:grid-cols-[1fr_1.6fr_auto] sm:items-start">
            <Select aria-label={t('Tindakan', 'Action')} value={a.type} options={ACTIONS.map((o) => ({ value: o.value, label: o.label }))} onChange={(e) => set(i, { type: e.target.value, value: '', copy: false })} />
            <div className="grid gap-2">
              {needsValue ? (
                <Input aria-label={t('Nilai tindakan', 'Action value')} value={a.value ?? ''} onChange={(e) => set(i, { value: e.target.value })}
                  placeholder={a.type === 'fileinto' ? t('Nama folder, mis. Pesanan', 'Folder name, e.g. Orders') : a.type === 'redirect' ? 'nama@contoh.com' : t('Pesan penolakan', 'Rejection message')} />
              ) : <span className="py-2 text-sm text-fg-subtle">{t('Tidak perlu isian tambahan', 'Nothing more to fill in')}</span>}
              {a.type === 'redirect' && <Switch size="sm" checked={!!a.copy} onCheckedChange={(v) => set(i, { copy: v })} label={t('Simpan juga salinan di kotak surat ini', 'Also keep a copy in this mailbox')} />}
            </div>
            <IconButton icon={X} label={t('Hapus tindakan', 'Remove action')} variant="ghost" disabled={value.length <= 1} onClick={() => onChange(value.filter((_, j) => j !== i))} />
          </div>
        );
      })}
      {errors && <p className="text-xs text-danger" role="alert">{errors}</p>}
      <div><Button type="button" size="sm" variant="outline" icon={Plus} disabled={value.length >= 8} onClick={() => onChange([...value, { type: 'fileinto', value: '' }])}>{t('Tambah tindakan', 'Add action')}</Button></div>
    </div>
  );
}

export { FormField };
