import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Checkbox, FormDialog, FormField, Input } from '@/components/ui';
import { t } from '@/lib/i18n';

/** Type-to-confirm delete dialog with an optional "also delete files" checkbox. */
export function DeleteDialog({
  open, onOpenChange, title, description, confirmText, filesLabel, onConfirm,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  description: string;
  confirmText: string;
  filesLabel?: string;
  onConfirm: (deleteFiles: boolean) => Promise<unknown>;
}) {
  const [typed, setTyped] = useState('');
  const [files, setFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  const reset = () => { setTyped(''); setFiles(false); };
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) reset(); }}
      tone="danger"
      icon={Trash2}
      title={title}
      description={description}
      danger
      submitLabel={t('Hapus', 'Delete')}
      submitting={busy}
      submitDisabled={typed !== confirmText}
      onSubmit={async (e) => {
        e?.preventDefault?.();
        if (typed !== confirmText) return;
        setBusy(true);
        try {
          await onConfirm(files);
          onOpenChange(false);
          reset();
        } catch {
          /* the mutation already showed the error */
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="grid gap-4">
        {filesLabel && <Checkbox checked={files} onCheckedChange={(v) => setFiles(v === true)} label={filesLabel} />}
        <FormField label={t(`Ketik "${confirmText}" untuk melanjutkan`, `Type "${confirmText}" to continue`)}>
          <Input mono value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
        </FormField>
      </div>
    </FormDialog>
  );
}
