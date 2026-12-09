import { Select, Badge, InfoTip } from '@/components/ui';
import { t } from '@/lib/i18n';
import { formatDate } from '@/lib/format';
import type { AccountVersion } from '../api';

/** Small badge that warns when a PHP version is end-of-life or about to be. */
export function EolBadge({ eol, eol_soon, date }: { eol?: boolean; eol_soon?: boolean; date?: string | null }) {
  if (eol) {
    return (
      <Badge tone="danger" size="sm">
        {t('Sudah EOL', 'End of life')}
        {date ? <span className="sr-only"> {formatDate(date)}</span> : null}
      </Badge>
    );
  }
  if (eol_soon) return <Badge tone="warning" size="sm">{t('Segera EOL', 'EOL soon')}</Badge>;
  return null;
}

/** Why EOL matters, in one sentence. */
export const EOL_HINT = () =>
  t(
    'Versi ini tidak lagi mendapat pembaruan keamanan. Pindah ke versi yang lebih baru agar situs tetap aman.',
    'This version no longer receives security updates. Move to a newer version to keep your site safe.',
  );

export function versionOptions(versions: AccountVersion[]) {
  return versions.map((v) => ({
    value: v.version,
    label: `${v.label}${v.full_version ? ` (${v.full_version})` : ''}${v.eol ? ' · EOL' : ''}${!v.allowed ? ` · ${t('tidak ada di paket', 'not in package')}` : ''}`,
    disabled: !v.allowed,
  }));
}

export function VersionPicker({ versions, value, onChange, className }: { versions: AccountVersion[]; value: string; onChange: (v: string) => void; className?: string }) {
  return (
    <div className={className}>
      <Select aria-label={t('Versi PHP', 'PHP version')} value={value} onChange={(e) => onChange(e.target.value)} options={versionOptions(versions)} />
    </div>
  );
}

export function Hint({ children }: { children: string }) {
  return <InfoTip content={children} />;
}
