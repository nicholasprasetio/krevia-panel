import { AlertTriangle, CheckCircle2, Info, XCircle, ChevronRight, Wrench } from 'lucide-react';
import { Link } from 'react-router';
import { Badge, Button } from '@/components/ui';
import { t, tm } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { resolveLink, type Check } from '../api';

const STATUS = {
  ok: { icon: CheckCircle2, cls: 'text-success bg-success-soft' },
  warn: { icon: AlertTriangle, cls: 'text-warning bg-warning-soft' },
  fail: { icon: XCircle, cls: 'text-danger bg-danger-soft' },
  info: { icon: Info, cls: 'text-info bg-info-soft' },
} as const;

const SEVERITY: Record<string, { id: string; en: string; tone: 'danger' | 'warning' | 'info' | 'neutral' }> = {
  critical: { id: 'Kritis', en: 'Critical', tone: 'danger' },
  high: { id: 'Tinggi', en: 'High', tone: 'danger' },
  medium: { id: 'Sedang', en: 'Medium', tone: 'warning' },
  low: { id: 'Rendah', en: 'Low', tone: 'info' },
  info: { id: 'Info', en: 'Info', tone: 'neutral' },
};

/** Round score gauge, coloured by grade. */
export function ScoreRing({ score, grade, size = 112 }: { score: number; grade: string; size?: number }) {
  const r = 44;
  const c = 2 * Math.PI * r;
  const tone = score >= 80 ? 'text-success' : score >= 50 ? 'text-warning' : 'text-danger';
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={t(`Skor keamanan ${score} dari 100, nilai ${grade}`, `Security score ${score} out of 100, grade ${grade}`)}>
      <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90">
        <circle cx="50" cy="50" r={r} fill="none" strokeWidth="9" className="stroke-current text-line" />
        <circle cx="50" cy="50" r={r} fill="none" strokeWidth="9" strokeLinecap="round" className={cn('stroke-current transition-all', tone)} strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0, Math.min(100, score)) / 100)} />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">
        <div>
          <div className="text-2xl font-bold leading-none text-fg">{score}</div>
          <div className={cn('mt-1 text-xs font-semibold', tone)}>{t('Nilai', 'Grade')} {grade}</div>
        </div>
      </div>
    </div>
  );
}

/** Checklist rows: status icon, title, detail, link and optional one-click fix. */
export function CheckList({ checks, onFix, fixing }: { checks: Check[]; onFix?: (c: Check) => void; fixing?: string | null }) {
  return (
    <ul className="divide-y divide-line" aria-label={t('Daftar pemeriksaan keamanan', 'Security checks')}>
      {checks.map((c) => {
        const s = STATUS[c.status] ?? STATUS.info;
        const Icon = s.icon;
        const link = c.status === 'ok' ? null : resolveLink(c.link);
        const sev = c.severity && c.status !== 'ok' ? SEVERITY[c.severity] : null;
        return (
          <li key={c.key} className="flex flex-wrap items-start gap-3 px-4 py-3.5 sm:flex-nowrap">
            <span className={cn('mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full', s.cls)}>
              <Icon className="h-4 w-4" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-fg">{tm(c.title)}</span>
                {sev && <Badge tone={sev.tone} size="sm">{t(sev.id, sev.en)}</Badge>}
              </div>
              <p className="mt-0.5 text-sm text-fg-muted">{tm(c.detail)}</p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {c.fix && onFix && (
                <Button size="sm" variant="outline" icon={Wrench} loading={fixing === c.fix.key} onClick={() => onFix(c)}>
                  {t('Perbaiki', 'Fix')}
                </Button>
              )}
              {link && (
                <Link to={link} className="inline-flex items-center gap-1 text-sm font-medium text-primary-text hover:underline">
                  {t('Buka', 'Open')} <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                </Link>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
