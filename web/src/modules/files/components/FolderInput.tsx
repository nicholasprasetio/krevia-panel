import { Folder, FolderSearch } from 'lucide-react';
import { useState, type ComponentProps } from 'react';
import { Button, Dialog, Input } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { displayPath, filesBase } from '../api';
import { FolderTree } from './FolderTree';

type Props = Omit<ComponentProps<typeof Input>, 'value' | 'onChange'> & {
  value: string;
  onValueChange: (v: string) => void;
  /** Dialog title. */
  pickerTitle?: string;
};

/** Text input for a path relative to the home folder, with a "Browse" button that opens the folder tree. */
export function FolderInput({ value, onValueChange, pickerTitle, ...rest }: Props) {
  const accountId = useAccountId();
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(value);
  return (
    <>
      <Input
        mono
        icon={Folder}
        placeholder="public_html"
        {...rest}
        value={value}
        onChange={(e) => onValueChange(e.target.value.replace(/^\/+/, ''))}
        trailing={
          <Button type="button" variant="ghost" size="xs" icon={FolderSearch} onClick={() => { setSel(value); setOpen(true); }}>
            {t('Pilih', 'Browse')}
          </Button>
        }
      />
      <Dialog
        open={open}
        onOpenChange={setOpen}
        icon={FolderSearch}
        title={pickerTitle ?? t('Pilih folder', 'Choose a folder')}
        description={t('Klik folder untuk memilihnya.', 'Click a folder to select it.')}
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>{t('Batal', 'Cancel')}</Button>
            <Button onClick={() => { onValueChange(sel); setOpen(false); }}>{t('Pilih folder ini', 'Use this folder')}</Button>
          </>
        }
      >
        <div className="grid gap-3">
          <div className="rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-sm break-all">{displayPath(sel)}</div>
          <div className="max-h-72 overflow-auto rounded-lg border border-line p-1">
            <FolderTree base={filesBase(accountId)} current={sel} onSelect={setSel} />
          </div>
        </div>
      </Dialog>
    </>
  );
}
