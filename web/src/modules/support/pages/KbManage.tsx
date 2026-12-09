import { BookOpen, Eye, FolderOpen, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge, Button, confirm, DataTable, FormDialog, FormField, Input, PageHeader, Select, Switch, Tabs, TabsContent, TabsList, TabsTrigger, Textarea, type Column } from '@/components/ui';
import { api } from '@/lib/api';
import { formatNumber, formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { conflictTo } from '../api';
import { MarkdownEditor } from '../components/MarkdownEditor';
import type { KbArticle } from '../components/KnowledgeBase';

interface AdminCategory { id: number; name: string; slug: string; description: string | null; icon: string | null; sort_order: number; article_count: number; draft_count: number }
const ART = '/api/admin/support/kb/articles';
const CAT = '/api/admin/support/kb/categories';
const READER = ['/api/kb'];

// ---------------------------------------------------------------- article dialog
const A_EMPTY = { title: '', slug: '', category_id: '', summary: '', body: '', tags: '', is_published: true, is_featured: false };

function ArticleDialog({ open, onOpenChange, item, cats }: { open: boolean; onOpenChange: (v: boolean) => void; item: KbArticle | null; cats: AdminCategory[] }) {
  const form = useForm(A_EMPTY);
  const save = useApiMutation<Record<string, unknown>, KbArticle>({
    method: item ? 'PATCH' : 'POST',
    url: item ? `${ART}/${item.id}` : ART,
    invalidate: [ART, CAT, ...READER],
    errorToast: false,
    success: item ? { id: 'Berhasil menyimpan artikel', en: 'Article saved' } : { id: 'Berhasil membuat artikel', en: 'Article created' },
  });
  useEffect(() => {
    if (!open) return;
    form.reset(item
      ? { title: item.title, slug: item.slug, category_id: item.category ? String(item.category.id) : '', summary: item.summary ?? '', body: item.body ?? '', tags: item.tags.join(', '), is_published: item.is_published ?? true, is_featured: item.is_featured }
      : A_EMPTY);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, item?.id]);
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={BookOpen}
      size="2xl"
      title={item ? t('Ubah artikel', 'Edit article') : t('Tulis artikel', 'New article')}
      submitLabel={item ? t('Simpan', 'Save') : form.values.is_published ? t('Terbitkan', 'Publish') : t('Simpan draf', 'Save draft')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        await save.mutateAsync({
          title: v.title.trim(),
          slug: v.slug.trim() || undefined,
          category_id: v.category_id ? Number(v.category_id) : null,
          summary: v.summary.trim(),
          body: v.body,
          tags: v.tags.split(',').map((x) => x.trim()).filter(Boolean),
          is_published: v.is_published,
          is_featured: v.is_featured,
        }).catch(conflictTo(form.setError, 'slug'));
        onOpenChange(false);
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Judul', 'Title')} error={form.errors.title} required><Input autoFocus maxLength={200} {...form.bind('title')} /></FormField>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Kategori', 'Category')} optional error={form.errors.category_id}>
            <Select {...form.bind('category_id')} placeholder={t('Tanpa kategori', 'No category')} options={cats.map((c) => ({ value: String(c.id), label: c.name }))} />
          </FormField>
          <FormField label={t('Alamat artikel (slug)', 'Article address (slug)')} optional hint={t('Huruf kecil dan tanda hubung. Kosong = dibuat otomatis dari judul.', 'Lowercase and hyphens. Empty = generated from the title.')} error={form.errors.slug}>
            <Input mono {...form.bind('slug')} />
          </FormField>
        </div>
        <FormField label={t('Ringkasan', 'Summary')} optional error={form.errors.summary} hint={t('Satu atau dua kalimat yang tampil di daftar dan hasil pencarian.', 'One or two sentences shown in lists and search results.')}>
          <Textarea rows={2} maxLength={400} {...form.bind('summary')} />
        </FormField>
        <FormField label={t('Isi artikel', 'Article body')} error={form.errors.body} htmlFor="kb-body" required>
          <MarkdownEditor id="kb-body" rows={14} value={form.values.body} onChange={(v) => form.setValue('body', v)} invalid={!!form.errors.body} />
        </FormField>
        <FormField label={t('Tag', 'Tags')} optional error={form.errors.tags} hint={t('Pisahkan dengan koma, maksimal 10. Contoh: ssl, https, domain', 'Separate with commas, up to 10. Example: ssl, https, domain')}>
          <Input {...form.bind('tags')} />
        </FormField>
        <div className="grid gap-3 rounded-lg border border-line p-4 sm:grid-cols-2">
          <Switch {...form.bindCheck('is_published')} label={t('Terbitkan', 'Published')} description={t('Matikan untuk menyimpan sebagai draf.', 'Turn off to keep as a draft.')} />
          <Switch {...form.bindCheck('is_featured')} label={t('Artikel pilihan', 'Featured')} description={t('Tampil di bagian atas pusat bantuan.', 'Shown at the top of the help center.')} />
        </div>
      </div>
    </FormDialog>
  );
}

// ---------------------------------------------------------------- category dialog
const C_EMPTY = { name: '', slug: '', description: '', icon: '', sort_order: 0 };

function CategoryDialog({ open, onOpenChange, item }: { open: boolean; onOpenChange: (v: boolean) => void; item: AdminCategory | null }) {
  const form = useForm(C_EMPTY);
  const save = useApiMutation<Record<string, unknown>, AdminCategory>({
    method: item ? 'PATCH' : 'POST',
    url: item ? `${CAT}/${item.id}` : CAT,
    invalidate: [CAT, ART, ...READER],
    errorToast: false,
    success: item ? { id: 'Berhasil menyimpan kategori', en: 'Category saved' } : { id: 'Berhasil membuat kategori', en: 'Category created' },
  });
  useEffect(() => {
    if (open) form.reset(item ? { name: item.name, slug: item.slug, description: item.description ?? '', icon: item.icon ?? '', sort_order: item.sort_order } : C_EMPTY);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, item?.id]);
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={FolderOpen}
      title={item ? t('Ubah kategori', 'Edit category') : t('Buat kategori', 'New category')}
      submitLabel={item ? t('Simpan', 'Save') : t('Buat', 'Create')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        await save.mutateAsync({ name: v.name.trim(), slug: v.slug.trim() || undefined, description: v.description.trim(), icon: v.icon.trim(), sort_order: Number(v.sort_order) || 0 }).catch(conflictTo(form.setError, 'slug'));
        onOpenChange(false);
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Nama', 'Name')} error={form.errors.name} required><Input autoFocus maxLength={80} {...form.bind('name')} /></FormField>
        <FormField label={t('Slug', 'Slug')} optional error={form.errors.slug} hint={t('Kosong = dibuat otomatis dari nama.', 'Empty = generated from the name.')}><Input mono {...form.bind('slug')} /></FormField>
        <FormField label={t('Deskripsi', 'Description')} optional error={form.errors.description}><Input {...form.bind('description')} /></FormField>
        <FormField label={t('Urutan', 'Order')} error={form.errors.sort_order} hint={t('Angka kecil tampil lebih dulu.', 'Smaller numbers come first.')}><Input type="number" min={0} {...form.bind('sort_order')} /></FormField>
      </div>
    </FormDialog>
  );
}

function MoveCategoryDialog({ cat, others, onClose }: { cat: AdminCategory | null; others: AdminCategory[]; onClose: () => void }) {
  const form = useForm({ move_to: '' });
  const del = useApiMutation<string>({ method: 'DELETE', url: (m) => `${CAT}/${cat?.id}?move_to=${m}`, invalidate: [CAT, ART, ...READER], errorToast: false, success: { id: 'Berhasil menghapus kategori', en: 'Category deleted' } });
  return (
    <FormDialog
      open={!!cat}
      onOpenChange={(v) => { if (!v) { onClose(); form.reset(); } }}
      danger
      icon={Trash2}
      title={t(`Hapus kategori ${cat?.name ?? ''}?`, `Delete category ${cat?.name ?? ''}?`)}
      description={t(`Kategori ini berisi ${cat?.article_count ?? 0} artikel. Pindahkan ke kategori lain sebelum menghapus.`, `This category holds ${cat?.article_count ?? 0} articles. Move them to another category first.`)}
      submitLabel={t('Pindahkan dan hapus', 'Move and delete')}
      submitDisabled={!form.values.move_to}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => { await del.mutateAsync(v.move_to); onClose(); form.reset(); })}
    >
      <FormField label={t('Pindahkan artikel ke', 'Move articles to')} error={form.errors.move_to} required>
        <Select {...form.bind('move_to')} placeholder={t('Pilih kategori', 'Choose a category')} options={others.map((c) => ({ value: String(c.id), label: c.name }))} />
      </FormField>
    </FormDialog>
  );
}

// ---------------------------------------------------------------- page
export default function KbManage() {
  const [tab, setTab] = useState('articles');
  const cats = useApi<{ items: AdminCategory[] }>(CAT);
  const list = useListQuery<KbArticle>(ART, { perPage: 20, status: '', category: '' });
  const [article, setArticle] = useState<KbArticle | null>(null);
  const [aOpen, setAOpen] = useState(false);
  const [cat, setCat] = useState<AdminCategory | null>(null);
  const [cOpen, setCOpen] = useState(false);
  const [moving, setMoving] = useState<AdminCategory | null>(null);
  const catItems = cats.data?.items ?? [];

  const delArt = useApiMutation<KbArticle>({ method: 'DELETE', url: (a) => `${ART}/${a.id}`, invalidate: [{ url: ART, exact: true }, CAT, ...READER], success: { id: 'Berhasil menghapus artikel', en: 'Article deleted' } });
  const delCat = useApiMutation<AdminCategory>({ method: 'DELETE', url: (c) => `${CAT}/${c.id}`, invalidate: [CAT, ...READER], success: { id: 'Berhasil menghapus kategori', en: 'Category deleted' } });

  const editArticle = async (a: KbArticle | null) => {
    const fresh = a ? await api<KbArticle>(`${ART}/${a.id}`).catch(() => a) : null;
    setArticle(fresh);
    setAOpen(true);
  };
  const editCat = (c: AdminCategory | null) => { setCat(c); setCOpen(true); };

  const articleCols: Column<KbArticle>[] = [
    {
      key: 'title', header: t('Judul', 'Title'), primary: true,
      render: (a) => (
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{a.title}</span>{a.is_featured && <Badge tone="primary" icon={Star}>{t('Pilihan', 'Featured')}</Badge>}</div>
          <div className="font-mono text-xs text-fg-muted">{a.slug}</div>
        </div>
      ),
    },
    { key: 'category', header: t('Kategori', 'Category'), hideBelowLg: true, render: (a) => a.category?.name ?? <span className="text-fg-subtle">—</span> },
    { key: 'is_published', header: t('Status', 'Status'), render: (a) => <Badge tone={a.is_published ? 'success' : 'warning'} dot>{a.is_published ? t('Terbit', 'Published') : t('Draf', 'Draft')}</Badge> },
    { key: 'views', header: t('Dibaca', 'Views'), align: 'right', hideBelowLg: true, render: (a) => <span className="inline-flex items-center gap-1 text-fg-muted"><Eye className="size-3" aria-hidden />{formatNumber(a.views)}</span> },
    { key: 'helpful', header: t('Membantu', 'Helpful'), align: 'right', hideBelowLg: true, render: (a) => <span className="text-fg-muted">{a.helpful_yes} / {a.helpful_no}</span> },
    { key: 'updated_at', header: t('Diperbarui', 'Updated'), hideBelowLg: true, render: (a) => <span className="text-fg-muted">{a.updated_at ? formatRelative(a.updated_at) : '—'}</span> },
  ];

  const catCols: Column<AdminCategory>[] = [
    { key: 'name', header: t('Kategori', 'Category'), primary: true, render: (c) => <div><div className="font-medium">{c.name}</div><div className="font-mono text-xs text-fg-muted">{c.slug}</div></div> },
    { key: 'description', header: t('Deskripsi', 'Description'), hideBelowLg: true },
    { key: 'article_count', header: t('Artikel', 'Articles'), align: 'right', render: (c) => <span>{c.article_count}{c.draft_count ? <span className="text-fg-muted"> ({t(`${c.draft_count} draf`, `${c.draft_count} drafts`)})</span> : null}</span> },
    { key: 'sort_order', header: t('Urutan', 'Order'), align: 'right', hideBelowLg: true },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={BookOpen}
        title={t('Kelola pusat bantuan', 'Manage help center')}
        description={t('Tulis panduan dan atur kategori agar pelanggan menemukan jawaban sendiri.', 'Write guides and organise categories so customers find answers on their own.')}
        actions={
          <>
            <Button variant="outline" to={adminPath('support/kb')}>{t('Lihat sebagai pembaca', 'View as reader')}</Button>
            {tab === 'articles' ? <Button icon={Plus} onClick={() => void editArticle(null)}>{t('Tulis artikel', 'New article')}</Button> : <Button icon={Plus} onClick={() => editCat(null)}>{t('Buat kategori', 'New category')}</Button>}
          </>
        }
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="articles" icon={BookOpen}>{t('Artikel', 'Articles')}</TabsTrigger>
          <TabsTrigger value="categories" icon={FolderOpen} count={catItems.length || undefined}>{t('Kategori', 'Categories')}</TabsTrigger>
        </TabsList>
        <TabsContent value="articles">
          <DataTable
            list={list}
            columns={articleCols}
            searchable
            searchPlaceholder={t('Cari artikel…', 'Search articles…')}
            onRowClick={(a) => void editArticle(a)}
            toolbar={
              <div className="flex flex-wrap gap-2">
                <Select aria-label={t('Filter status', 'Status filter')} selectSize="sm" className="w-36" value={String(list.params.status ?? '')} onChange={(e) => list.setParams({ status: e.target.value })} placeholder={t('Semua status', 'All statuses')}
                  options={[{ value: 'published', label: t('Terbit', 'Published') }, { value: 'draft', label: t('Draf', 'Draft') }]} />
                <Select aria-label={t('Filter kategori', 'Category filter')} selectSize="sm" className="w-44" value={String(list.params.category ?? '')} onChange={(e) => list.setParams({ category: e.target.value })} placeholder={t('Semua kategori', 'All categories')}
                  options={catItems.map((c) => ({ value: String(c.id), label: c.name }))} />
              </div>
            }
            rowActions={(a) => [
              { label: t('Ubah', 'Edit'), icon: Pencil, onSelect: () => void editArticle(a) },
              { label: t('Lihat', 'View'), icon: Eye, to: adminPath(`support/kb/${a.slug}`), hidden: a.is_published === false },
              {
                label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true,
                onSelect: () => void confirm({ title: t(`Hapus "${a.title}"?`, `Delete "${a.title}"?`), description: t('Artikel hilang dari pusat bantuan dan tidak bisa dikembalikan.', 'The article disappears from the help center and cannot be recovered.'), danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => delArt.mutateAsync(a) }),
              },
            ]}
            empty={{ icon: BookOpen, title: t('Belum ada artikel', 'No articles yet'), description: t('Panduan yang jelas mengurangi tiket yang masuk. Mulai dari pertanyaan yang paling sering ditanyakan.', 'Clear guides reduce incoming tickets. Start with the most frequent questions.'), action: <Button icon={Plus} onClick={() => void editArticle(null)}>{t('Tulis artikel', 'New article')}</Button> }}
          />
        </TabsContent>
        <TabsContent value="categories">
          <DataTable
            rows={catItems}
            loading={cats.isLoading}
            error={cats.error}
            onRetry={() => void cats.refetch()}
            columns={catCols}
            pageSize={0}
            onRowClick={(c) => editCat(c)}
            rowActions={(c) => [
              { label: t('Ubah', 'Edit'), icon: Pencil, onSelect: () => editCat(c) },
              {
                label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true,
                onSelect: () => {
                  if (c.article_count > 0) return setMoving(c);
                  void confirm({ title: t(`Hapus kategori ${c.name}?`, `Delete category ${c.name}?`), description: t('Kategori ini kosong.', 'This category is empty.'), danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => delCat.mutateAsync(c) });
                },
              },
            ]}
            empty={{ icon: FolderOpen, title: t('Belum ada kategori', 'No categories yet'), description: t('Kategori mengelompokkan artikel, misalnya Email, Domain, atau WordPress.', 'Categories group articles, such as Email, Domains or WordPress.'), action: <Button icon={Plus} onClick={() => editCat(null)}>{t('Buat kategori', 'New category')}</Button> }}
          />
        </TabsContent>
      </Tabs>
      <ArticleDialog open={aOpen} onOpenChange={setAOpen} item={article} cats={catItems} />
      <CategoryDialog open={cOpen} onOpenChange={setCOpen} item={cat} />
      <MoveCategoryDialog cat={moving} others={catItems.filter((c) => c.id !== moving?.id)} onClose={() => setMoving(null)} />
    </div>
  );
}
