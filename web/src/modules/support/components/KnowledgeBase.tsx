import { BookOpen, ChevronRight, Eye, FolderOpen, Pencil, Search, Star, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge, Button, Card, CardContent, CardHeader, EmptyState, ErrorState, PageHeader, Pagination, SearchInput, Skeleton } from '@/components/ui';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi, useListQuery } from '@/lib/query';
import { kbUrl, type Area } from '../api';

export interface KbCategory { id: number; name: string; slug: string; description: string | null; icon: string | null; sort_order: number; article_count: number }
export interface KbArticle {
  id: number; title: string; slug: string; summary: string | null; tags: string[]; category: { id: number; name: string; slug: string } | null;
  is_featured: boolean; views: number; helpful_yes: number; helpful_no: number; published_at: string | null; updated_at: string | null;
  body?: string; my_vote?: boolean | null; related?: KbArticle[]; is_published?: boolean; created_at?: string;
}

function ArticleRow({ a, href }: { a: KbArticle; href: string }) {
  return (
    <Link to={href} className="group flex items-start gap-3 rounded-lg border border-line bg-surface p-4 transition-colors hover:border-primary/40 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
      <BookOpen className="mt-0.5 size-5 shrink-0 text-primary-text" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-fg group-hover:text-primary-text">{a.title}</span>
          {a.is_featured && <Badge tone="primary" icon={Star}>{t('Pilihan', 'Featured')}</Badge>}
        </div>
        {a.summary && <p className="mt-1 line-clamp-2 text-sm text-fg-muted">{a.summary}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-fg-muted">
          {a.category && <span>{a.category.name}</span>}
          <span className="inline-flex items-center gap-1"><Eye className="size-3" aria-hidden /> {formatNumber(a.views)}</span>
        </div>
      </div>
      <ChevronRight className="mt-1 size-4 shrink-0 text-fg-subtle" aria-hidden />
    </Link>
  );
}

export function KnowledgeBase({ area, accountId }: { area: Area; accountId?: number }) {
  const me = useMe();
  const [category, setCategory] = useState('');
  const home = useApi<{ categories: KbCategory[]; featured: KbArticle[]; popular: KbArticle[] }>('/api/kb');
  const list = useListQuery<KbArticle>('/api/kb/articles', { perPage: 10, category: '', sort: '' });
  const searching = !!list.params.search || !!category;
  const cats = home.data?.categories ?? [];
  const active = cats.find((c) => c.slug === category);

  const pick = (slug: string) => {
    setCategory(slug);
    list.setParams({ category: slug });
  };

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={BookOpen}
        title={t('Pusat bantuan', 'Help center')}
        description={t('Panduan langkah demi langkah untuk hosting, email, domain, dan lainnya. Cari dulu sebelum membuat tiket.', 'Step-by-step guides for hosting, email, domains and more. Search before opening a ticket.')}
        actions={isSuperAdmin(me) && area === 'admin' ? <Button variant="outline" icon={Pencil} to={adminPath('support/kb-manage')}>{t('Kelola artikel', 'Manage articles')}</Button> : undefined}
      />
      <SearchInput
        value={list.params.search}
        onValueChange={(v) => list.setParams({ search: v })}
        placeholder={t('Cari panduan, mis. "pasang SSL" atau "buat email"…', 'Search guides, e.g. "install SSL" or "create email"…')}
        inputSize="lg"
        slashFocus
      />

      {home.error && !home.data ? (
        <ErrorState error={home.error} onRetry={() => void home.refetch()} />
      ) : (
        <>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label={t('Kategori', 'Categories')} aria-busy={home.isLoading || undefined}>
            {home.isLoading && Array.from({ length: 3 }).map((_, i) => <li key={i}><Skeleton className="h-24" /></li>)}
            {cats.map((c) => (
              <li key={c.id} className="grid">
              <button
                type="button"
                aria-pressed={category === c.slug}
                onClick={() => pick(category === c.slug ? '' : c.slug)}
                className={`flex items-start gap-3 rounded-xl border p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${category === c.slug ? 'border-primary bg-primary-soft' : 'border-line bg-surface hover:border-primary/40 hover:bg-surface-2'}`}
              >
                <FolderOpen className="mt-0.5 size-5 shrink-0 text-primary-text" aria-hidden />
                <span className="min-w-0">
                  <span className="block font-semibold text-fg">{c.name}</span>
                  {c.description && <span className="mt-0.5 line-clamp-2 block text-sm text-fg-muted">{c.description}</span>}
                  <span className="mt-1 block text-xs text-fg-muted">{t(`${c.article_count} artikel`, `${c.article_count} articles`)}</span>
                </span>
              </button>
              </li>
            ))}
          </ul>

          {searching ? (
            <div className="grid gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-fg">
                  {list.params.search ? t(`Hasil untuk "${list.params.search}"`, `Results for "${list.params.search}"`) : active?.name}
                </h2>
                {active && <Button size="xs" variant="ghost" icon={X} onClick={() => pick('')}>{t('Semua kategori', 'All categories')}</Button>}
                <span className="text-sm text-fg-muted">{t(`${list.total} artikel`, `${list.total} articles`)}</span>
              </div>
              {list.isLoading && !list.data ? (
                Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-20" />)
              ) : list.items.length === 0 ? (
                <EmptyState icon={Search} title={t('Tidak ada artikel yang cocok', 'No matching articles')} description={t('Coba kata kunci lain yang lebih umum, atau kirim tiket supaya tim kami membantu langsung.', 'Try a more general keyword, or send a ticket so our team can help directly.')}
                  action={area === 'hosting' && accountId ? <Button to={`/hosting/${accountId}/support/tickets`}>{t('Buat tiket', 'Create a ticket')}</Button> : undefined} />
              ) : (
                list.items.map((a) => <ArticleRow key={a.id} a={a} href={kbUrl(area, accountId, a.slug)} />)
              )}
              {list.total > list.params.perPage && (
                <Pagination page={list.params.page} perPage={list.params.perPage} total={list.total} onPageChange={(p) => list.setParams({ page: p })} />
              )}
            </div>
          ) : (
            <div className="grid gap-6 lg:grid-cols-2">
              <Card>
                <CardHeader title={t('Artikel pilihan', 'Featured articles')} icon={Star} />
                <CardContent className="grid gap-3">
                  {home.isLoading && <Skeleton className="h-20" />}
                  {home.data?.featured.length === 0 && <p className="text-sm text-fg-muted">{t('Belum ada artikel pilihan.', 'No featured articles yet.')}</p>}
                  {home.data?.featured.map((a) => <ArticleRow key={a.id} a={a} href={kbUrl(area, accountId, a.slug)} />)}
                </CardContent>
              </Card>
              <Card>
                <CardHeader title={t('Paling sering dibaca', 'Most read')} icon={Eye} />
                <CardContent className="grid gap-3">
                  {home.isLoading && <Skeleton className="h-20" />}
                  {home.data?.popular.length === 0 && <p className="text-sm text-fg-muted">{t('Belum ada artikel.', 'No articles yet.')}</p>}
                  {home.data?.popular.map((a) => <ArticleRow key={a.id} a={a} href={kbUrl(area, accountId, a.slug)} />)}
                </CardContent>
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
}
