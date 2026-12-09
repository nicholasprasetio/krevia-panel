import { Eye, Pencil, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge, Button, Card, CardContent, ErrorState, PageHeader, PageLoader } from '@/components/ui';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { formatDate, formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { kbUrl, type Area } from '../api';
import { Markdown } from './Markdown';
import type { KbArticle } from './KnowledgeBase';

interface Feedback { helpful_yes: number; helpful_no: number; my_vote: boolean | null }

export function KbArticleView({ area, accountId, slug }: { area: Area; accountId?: number; slug: string }) {
  const me = useMe();
  const url = `/api/kb/articles/${slug}`;
  // The API counts a view on every GET: never refetch on a timer.
  const q = useApi<KbArticle>(url, { staleTime: 5 * 60_000 });
  const [fb, setFb] = useState<Feedback | null>(null);
  const vote = useApiMutation<{ helpful: boolean }, Feedback>({ url: `${url}/feedback`, success: { id: 'Terima kasih atas masukan Anda', en: 'Thanks for your feedback' } });

  if (q.isLoading) return <PageLoader />;
  const a = q.data;
  if (q.error || !a) return <ErrorState error={q.error} onRetry={() => void q.refetch()} backTo={kbUrl(area, accountId)} />;

  const yes = fb?.helpful_yes ?? a.helpful_yes;
  const no = fb?.helpful_no ?? a.helpful_no;
  const mine = fb ? fb.my_vote : a.my_vote;

  return (
    <div className="grid gap-6">
      <PageHeader
        back={{ to: kbUrl(area, accountId), label: t('Pusat bantuan', 'Help center') }}
        title={a.title}
        description={a.summary ?? undefined}
        badge={a.category ? <Badge tone="primary" outline>{a.category.name}</Badge> : undefined}
        actions={isSuperAdmin(me) && area === 'admin' ? <Button variant="outline" icon={Pencil} to={adminPath('support/kb-manage')}>{t('Ubah artikel', 'Edit article')}</Button> : undefined}
      />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="grid gap-6">
          <Card>
            <CardContent className="grid gap-4">
              <Markdown source={a.body ?? ''} />
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-3 text-xs text-fg-muted">
                {a.updated_at && <span>{t(`Diperbarui ${formatDate(a.updated_at)}`, `Updated ${formatDate(a.updated_at)}`)}</span>}
                <span className="inline-flex items-center gap-1"><Eye className="size-3" aria-hidden /> {t(`${formatNumber(a.views)} kali dibaca`, `${formatNumber(a.views)} views`)}</span>
                {a.tags.map((tag) => <Badge key={tag} outline>{tag}</Badge>)}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="flex flex-wrap items-center gap-3">
              <span className="text-sm font-medium text-fg">{t('Apakah artikel ini membantu?', 'Was this article helpful?')}</span>
              <Button size="sm" variant={mine === true ? 'primary' : 'outline'} icon={ThumbsUp} aria-pressed={mine === true} loading={vote.isPending} onClick={() => vote.mutate({ helpful: true }, { onSuccess: setFb })}>
                {t('Ya', 'Yes')} ({yes})
              </Button>
              <Button size="sm" variant={mine === false ? 'primary' : 'outline'} icon={ThumbsDown} aria-pressed={mine === false} loading={vote.isPending} onClick={() => vote.mutate({ helpful: false }, { onSuccess: setFb })}>
                {t('Tidak', 'No')} ({no})
              </Button>
              {area === 'hosting' && accountId && mine === false && (
                <Button size="sm" variant="link" to={`/hosting/${accountId}/support/tickets`}>{t('Buat tiket untuk bantuan langsung', 'Open a ticket for direct help')}</Button>
              )}
            </CardContent>
          </Card>
        </div>
        {(a.related?.length ?? 0) > 0 && (
          <Card>
            <CardContent className="grid gap-2">
              <h2 className="text-sm font-semibold text-fg">{t('Artikel terkait', 'Related articles')}</h2>
              <ul className="grid gap-1">
                {a.related!.map((r) => (
                  <li key={r.id}>
                    <Link to={kbUrl(area, accountId, r.slug)} className="block rounded-md px-2 py-1.5 text-sm text-primary-text hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-primary">{r.title}</Link>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
