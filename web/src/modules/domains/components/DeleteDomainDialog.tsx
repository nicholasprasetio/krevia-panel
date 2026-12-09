import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Checkbox, FormDialog, FormField, Input } from '@/components/ui';
import { t } from '@/lib/i18n';
import { queryClient, useApiMutation } from '@/lib/query';
import { base, showWarnings, type Domain } from '../api';

interface Props {
  domain: Domain | null;
  accountId: number;
  onClose: () => void;
  onDeleted?: () => void;
  /** Subdomains/aliases that go away together with the site (detail page knows them). */
  children?: string[];
}

/** Delete a domain: explains consequences, optional "delete files", type-to-confirm. */
export function DeleteDomainDialog({ domain, accountId, onClose, onDeleted, children = [] }: Props) {
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [typed, setTyped] = useState('');
  const del = useApiMutation<{ id: number; files: boolean }, { removed?: string[]; warnings?: string[] }>({
    method: 'DELETE',
    url: (v) => `${base(accountId)}/domains/${v.id}${v.files ? '?delete_files=1' : ''}`,
    success: (r) => (r.removed?.length ? { id: `Berhasil menghapus ${r.removed.length} domain`, en: `Deleted ${r.removed.length} domain(s)` } : { id: 'Berhasil menghapus domain', en: 'Domain deleted' }),
  });
  if (!domain) return null;
  const isSite = domain.type === 'primary' || domain.type === 'addon' || domain.type === 'subdomain';
  const close = () => { setDeleteFiles(false); setTyped(''); onClose(); };
  const ok = typed.trim().toLowerCase() === domain.name;

  return (
    <FormDialog
      open
      onOpenChange={(v) => { if (!v) close(); }}
      icon={Trash2}
      danger
      title={t(`Hapus ${domain.name}?`, `Delete ${domain.name}?`)}
      submitLabel={t('Hapus domain', 'Delete domain')}
      submitDisabled={!ok}
      submitting={del.isPending}
      onSubmit={(e) => {
        e.preventDefault();
        if (!ok) return;
        del.mutate({ id: domain.id, files: deleteFiles }, {
          onSuccess: (r) => {
            showWarnings(r);
            close();
            onDeleted?.();
            // Refresh lists and the account, but never refetch the deleted domain itself (it would 404).
            const gone = `${base(accountId)}/domains/${domain.id}`;
            const keyOf = (k: readonly unknown[]) => (typeof k[0] === 'string' ? k[0] : '');
            const isGone = (k: string) => k === gone || k.startsWith(`${gone}/`) || k.startsWith(`${gone}?`);
            void queryClient.invalidateQueries({ predicate: (q) => keyOf(q.queryKey).startsWith(base(accountId)) && !isGone(keyOf(q.queryKey)) });
          },
        });
      }}
    >
      <div className="grid gap-4">
        <p className="text-sm text-fg-muted">
          {t('Website di domain ini berhenti bisa dibuka. DNS dan sertifikat SSL untuk domain ini ikut dibersihkan.', 'The website on this domain stops opening. Its DNS and SSL certificate are cleaned up too.')}
        </p>
        {children.length > 0 && (
          <Alert tone="warning" title={t('Ikut terhapus', 'Also removed')}>
            <span className="font-mono text-xs">{children.join(', ')}</span>
          </Alert>
        )}
        {isSite && (
          <Checkbox
            checked={deleteFiles}
            onCheckedChange={(v) => setDeleteFiles(v === true)}
            label={t('Hapus juga file website di folder ini', 'Also delete the website files in this folder')}
            description={deleteFiles
              ? t(`Folder ~/${domain.document_root} dihapus permanen dan tidak bisa dikembalikan.`, `The folder ~/${domain.document_root} is deleted permanently and cannot be recovered.`)
              : t('Biarkan tidak dicentang agar file tetap aman di akun Anda.', 'Leave unchecked to keep your files safe in your account.')}
          />
        )}
        <FormField label={t(`Ketik ${domain.name} untuk melanjutkan`, `Type ${domain.name} to continue`)}>
          <Input mono value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={domain.name} autoCapitalize="off" spellCheck={false} />
        </FormField>
      </div>
    </FormDialog>
  );
}
