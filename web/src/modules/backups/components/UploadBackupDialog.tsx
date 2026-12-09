import { Upload } from 'lucide-react';
import { useState } from 'react';
import { Dialog, FileDropzone, FormField, Input } from '@/components/ui';
import { t } from '@/lib/i18n';
import { invalidate } from '@/lib/query';
import { hostBase } from '../api';

export function UploadBackupDialog({ accountId, open, onOpenChange }: { accountId: number | string; open: boolean; onOpenChange: (v: boolean) => void }) {
  const [note, setNote] = useState('');
  return (
    <Dialog open={open} onOpenChange={onOpenChange} icon={Upload} size="lg" title={t('Unggah cadangan', 'Upload a backup')}
      description={t('Unggah arsip .tar.gz yang pernah Anda unduh dari panel ini untuk akun yang sama. Arsip dari akun lain ditolak.', 'Upload a .tar.gz archive you previously downloaded from this panel for the same account. Archives from other accounts are rejected.')}>
      <div className="grid gap-4">
        <FormField label={t('Catatan', 'Note')} optional>
          <Input maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
        </FormField>
        <FileDropzone url={`${hostBase(accountId)}/upload`} data={note.trim() ? { note: note.trim() } : undefined} accept=".tar.gz,.tgz,application/gzip" maxSize={1024 ** 3}
          hint={t('Format .tar.gz atau .tgz.', '.tar.gz or .tgz format.')}
          onComplete={(rs) => { if (rs.some((r) => r.ok)) { invalidate(hostBase(accountId)); onOpenChange(false); setNote(''); } }} />
      </div>
    </Dialog>
  );
}
