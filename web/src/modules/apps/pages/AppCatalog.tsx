import { ArrowRight, Boxes, ExternalLink, PackageSearch, Sparkles, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, EmptyState, ErrorState, PageHeader, SearchInput, Skeleton } from '@/components/ui';
import { t, tm } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { cn } from '@/lib/utils';
import { appsBase, categoryLabel, type CatalogEntry, type Install } from '../api';
import { AppIcon } from '../components/AppIcon';

interface CatalogRes {
  items: CatalogEntry[];
  categories: string[];
  php_version: string;
}

export default function AppCatalog() {
  const accountId = useAccountId();
  const base = appsBase(accountId);
  const cat = useApi<CatalogRes>(`${base}/catalog`);
  const installs = useApi<{ items: Install[]; total: number; updates: number }>(`${base}/installs`, { params: { perPage: 1 } });
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');

  const items = cat.data?.items ?? [];
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((a) => {
      if (category && a.category !== category) return false;
      if (!q) return true;
      return [a.name, a.key, tm(a.description), tm(a.category_label)].some((s) => s.toLowerCase().includes(q));
    });
  }, [items, search, category]);

  const wp = items.find((a) => a.key === 'wordpress');
  const showHero = wp && !search && !category;
  const rest = showHero ? filtered.filter((a) => a.key !== 'wordpress') : filtered;
  const total = installs.data?.total ?? 0;
  const updates = installs.data?.updates ?? 0;

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Boxes}
        title={t('Pemasang Aplikasi', 'App Installer')}
        description={t('Pasang WordPress, toko online, forum dan lainnya dengan beberapa klik. Tanpa upload file, tanpa setting database.', 'Install WordPress, online stores, forums and more in a few clicks. No uploads, no database setup.')}
        actions={
          <Button variant="outline" to={hostingPath(accountId, 'apps/installed')}>
            {t('Aplikasi terpasang', 'Installed apps')}
            {total > 0 && <Badge tone="primary" className="ml-1">{total}</Badge>}
          </Button>
        }
      />

      {updates > 0 && (
        <Alert tone="warning" icon={TriangleAlert} title={t(`${updates} aplikasi punya pembaruan`, `${updates} apps have updates`)} action={<Button size="sm" variant="outline" to={hostingPath(accountId, 'apps/installed')}>{t('Lihat', 'Review')}</Button>}>
          {t('Pembaruan menutup celah keamanan. Cadangan dibuat otomatis sebelum memperbarui.', 'Updates close security holes. A backup is taken automatically before updating.')}
        </Alert>
      )}

      {cat.isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-44 rounded-xl" />
          ))}
        </div>
      ) : cat.error ? (
        <ErrorState error={cat.error} onRetry={() => cat.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon={PackageSearch} title={t('Belum ada aplikasi tersedia', 'No applications available')} description={t('Administrator belum mengaktifkan aplikasi apa pun. Hubungi penyedia hosting Anda.', 'The administrator has not enabled any applications. Contact your hosting provider.')} />
      ) : (
        <>
          {showHero && wp && <Hero app={wp} accountId={accountId} />}

          <div className="flex flex-wrap items-center gap-3">
            <SearchInput value={search} onValueChange={setSearch} placeholder={t('Cari aplikasi…', 'Search applications…')} className="w-full sm:max-w-xs" />
            <div className="flex flex-wrap gap-2" role="group" aria-label={t('Kategori', 'Category')}>
              <Chip active={!category} onClick={() => setCategory('')}>{t('Semua', 'All')}</Chip>
              {(cat.data?.categories ?? []).map((c) => (
                <Chip key={c} active={category === c} onClick={() => setCategory(c)}>
                  {categoryLabel(c)}
                </Chip>
              ))}
            </div>
          </div>

          {rest.length === 0 && !showHero ? (
            <EmptyState compact icon={PackageSearch} title={t('Aplikasi tidak ditemukan', 'No application found')} description={t('Coba kata kunci lain atau pilih kategori Semua.', 'Try another keyword or pick the All category.')} action={<Button variant="outline" onClick={() => { setSearch(''); setCategory(''); }}>{t('Reset pencarian', 'Reset search')}</Button>} />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {rest.map((a) => (
                <AppCard key={a.key} app={a} accountId={accountId} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'h-8 rounded-full border px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
        active ? 'border-primary bg-primary-soft text-primary-text' : 'border-line bg-surface text-fg-muted hover:bg-surface-2 hover:text-fg',
      )}
    >
      {children}
    </button>
  );
}

function Hero({ app, accountId }: { app: CatalogEntry; accountId: number }) {
  return (
    <Card className="overflow-hidden border-primary/30 bg-primary-soft/40">
      <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <AppIcon app={app.key} category={app.category} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold text-fg">{app.name}</h2>
            <Badge tone="primary" icon={Sparkles}>{t('Paling populer', 'Most popular')}</Badge>
            <Badge outline>v{app.version}</Badge>
            {!!app.installed && <Badge tone="success">{t(`${app.installed} terpasang`, `${app.installed} installed`)}</Badge>}
          </div>
          <p className="mt-1 text-sm text-fg-muted">{tm(app.description)}</p>
          <p className="mt-1 text-xs text-fg-subtle">{t('Siap dalam sekitar satu menit: domain, database dan admin disiapkan otomatis.', 'Ready in about a minute: domain, database and admin are set up for you.')}</p>
        </div>
        <Button size="lg" iconRight={ArrowRight} to={hostingPath(accountId, `apps/install/${app.key}`)}>
          {t('Pasang WordPress', 'Install WordPress')}
        </Button>
      </CardContent>
    </Card>
  );
}

function AppCard({ app, accountId }: { app: CatalogEntry; accountId: number }) {
  const incompatible = app.php_compatible === false;
  return (
    <Card className="flex h-full flex-col">
      <CardContent className="flex h-full flex-col gap-3">
        <div className="flex items-start gap-3">
          <AppIcon app={app.key} category={app.category} />
          <div className="min-w-0 flex-1">
            <h3 className="truncate font-semibold text-fg">{app.name}</h3>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
              <Badge size="sm">{categoryLabel(app.category)}</Badge>
              <span className="text-xs text-fg-subtle">v{app.version}</span>
            </div>
          </div>
          {!!app.installed && <Badge tone="success" size="sm">{t(`${app.installed} terpasang`, `${app.installed} installed`)}</Badge>}
        </div>
        <p className="line-clamp-3 flex-1 text-sm text-fg-muted">{tm(app.description)}</p>
        {incompatible && (
          <p className="flex items-start gap-1.5 text-xs text-warning">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
            <span>{app.php_message ? tm(app.php_message) : t('Butuh versi PHP yang berbeda.', 'Needs a different PHP version.')}</span>
          </p>
        )}
        <div className="flex items-center gap-2">
          <Button className="flex-1" variant={incompatible ? 'outline' : 'primary'} to={hostingPath(accountId, `apps/install/${app.key}`)}>
            {t('Pasang', 'Install')}
          </Button>
          <Button variant="ghost" size="md" href={app.homepage} aria-label={t(`Situs resmi ${app.name}`, `${app.name} website`)} icon={ExternalLink} />
        </div>
      </CardContent>
    </Card>
  );
}
