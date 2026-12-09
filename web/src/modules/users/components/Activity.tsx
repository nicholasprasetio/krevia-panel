import { History, LogIn } from 'lucide-react';
import { Badge, Card, CardContent, CardHeader } from '@/components/ui';
import { t } from '@/lib/i18n';
import { formatDateTime, formatRelative } from '@/lib/format';
import { actionLabel, type ActivityItem, type LoginItem } from '../api';

function when(d: string) {
  return <span title={formatDateTime(d)} className="whitespace-nowrap">{formatRelative(d)}</span>;
}

export function ActivityPanel({ activity, logins }: { activity: ActivityItem[]; logins: LoginItem[] }) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader icon={History} title={t('Aktivitas terbaru', 'Recent activity')} description={t('Tindakan yang dilakukan pengguna ini atau terhadap akunnya.', 'Actions taken by or on this user.')} />
        <CardContent>
          {activity.length === 0 ? (
            <p className="py-4 text-center text-sm text-fg-muted">{t('Belum ada aktivitas tercatat.', 'No activity recorded yet.')}</p>
          ) : (
            <ul className="divide-y divide-line">
              {activity.map((a) => (
                <li key={a.id} className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-fg">{actionLabel(a.action)}</div>
                    <div className="truncate text-xs text-fg-muted">
                      {a.target && <span className="font-mono">{a.target}</span>}
                      {a.username && <span>{a.target ? ' · ' : ''}{t('oleh', 'by')} {a.username}</span>}
                      {a.ip && <span className="font-mono"> · {a.ip}</span>}
                    </div>
                  </div>
                  <span className="text-xs text-fg-muted">{when(a.created_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader icon={LogIn} title={t('Riwayat login', 'Sign-in history')} description={t('Percobaan masuk terakhir, berhasil maupun gagal.', 'Latest sign-in attempts, successful or not.')} />
        <CardContent>
          {logins.length === 0 ? (
            <p className="py-4 text-center text-sm text-fg-muted">{t('Belum pernah masuk.', 'Has never signed in.')}</p>
          ) : (
            <ul className="divide-y divide-line">
              {logins.map((l, i) => (
                <li key={i} className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <Badge tone={l.success ? 'success' : 'danger'} dot size="sm">{l.success ? t('Berhasil', 'Success') : t('Gagal', 'Failed')}</Badge>
                    <div className="mt-1 truncate text-xs text-fg-muted">
                      <span className="font-mono">{l.ip ?? '-'}</span>
                      {l.user_agent && <span title={l.user_agent}> · {l.user_agent.slice(0, 60)}</span>}
                    </div>
                  </div>
                  <span className="text-xs text-fg-muted">{when(l.created_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
