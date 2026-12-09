/** Knowledge base: categories + markdown articles (stored raw, rendered/escaped by the web). Read by every logged-in user. */
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { audit } from '../../core/audit.ts';
import { requireRole, requireUser } from '../../core/auth.ts';
import { all, get, insert, json, paginate, run, scalar, tx, update } from '../../core/db.ts';
import { httpError, likeTerm, listQuery, parse } from '../../core/http.ts';
import { slugify, sqlDate } from '../../core/util.ts';
import { zBool, zId } from '../../core/validators.ts';
import { m } from './util.ts';

interface CatRow {
  id: number;
  name: string;
  slug: string;
  description: string;
  icon: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  article_count?: number;
}
interface ArtRow {
  id: number;
  category_id: number | null;
  author_id: number | null;
  title: string;
  slug: string;
  summary: string;
  body: string;
  tags: string;
  is_published: number;
  is_featured: number;
  views: number;
  helpful_yes: number;
  helpful_no: number;
  published_at: string | null;
  created_at: string;
  updated_at: string;
  category_name?: string | null;
  category_slug?: string | null;
}

const zBoolean = zBool;
const catView = (c: CatRow) => ({ id: c.id, name: c.name, slug: c.slug, description: c.description, icon: c.icon, sort_order: c.sort_order, article_count: c.article_count ?? 0 });
const artSummary = (a: ArtRow) => ({
  id: a.id, title: a.title, slug: a.slug, summary: a.summary, tags: json<string[]>(a.tags, []),
  category: a.category_id ? { id: a.category_id, name: a.category_name ?? '', slug: a.category_slug ?? '' } : null,
  is_featured: !!a.is_featured, views: a.views, helpful_yes: a.helpful_yes, helpful_no: a.helpful_no, published_at: a.published_at, updated_at: a.updated_at,
});
const artAdmin = (a: ArtRow) => ({ ...artSummary(a), body: a.body, is_published: !!a.is_published, created_at: a.created_at });

const ART_FROM = 'FROM support_kb_articles a LEFT JOIN support_kb_categories c ON c.id = a.category_id';
const ART_COLS = 'a.*, c.name AS category_name, c.slug AS category_slug';

function uniqueSlug(table: 'support_kb_articles' | 'support_kb_categories', base: string, exceptId = 0): string {
  const root = slugify(base).slice(0, 80) || 'artikel';
  let slug = /^\d+$/.test(root) ? `a-${root}` : root;
  let n = 2;
  while (get(`SELECT id FROM ${table} WHERE slug = ? AND id != ?`, slug, exceptId)) slug = `${root}-${n++}`;
  return slug;
}
const zSlug = z.string().trim().toLowerCase().regex(/^(?=.*[a-z])[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug hanya huruf kecil, angka, dan tanda hubung. / Slug allows lowercase letters, digits and hyphens.').max(100);

const catSchema = z.object({
  name: z.string().trim().min(2, 'Nama minimal 2 karakter. / Name needs at least 2 characters.').max(80, 'Nama maksimal 80 karakter. / Name is at most 80 characters.'),
  slug: zSlug.optional(),
  description: z.string().trim().max(300, 'Maksimal 300 karakter. / At most 300 characters.').optional(),
  icon: z.string().trim().max(40).nullish(),
  sort_order: z.coerce.number().int().min(0).max(1000).optional(),
});
const artShape = z.object({
  title: z.string().trim().min(3, 'Judul minimal 3 karakter. / Title needs at least 3 characters.').max(200, 'Judul maksimal 200 karakter. / Title is at most 200 characters.'),
  slug: zSlug.optional(),
  category_id: zId.nullish(),
  summary: z.string().trim().max(400, 'Maksimal 400 karakter. / At most 400 characters.').optional(),
  body: z.string().transform((s) => s.replace(/\u0000/g, '').trim()).pipe(z.string().min(1, 'Isi artikel tidak boleh kosong. / The article cannot be empty.').max(100000, 'Maksimal 100000 karakter. / At most 100000 characters.')),
  tags: z.array(z.string().trim().toLowerCase().min(1).max(30)).max(10, 'Maksimal 10 tag. / At most 10 tags.').optional(),
  is_published: zBoolean.optional(),
  is_featured: zBoolean.optional(),
});

/** Every whitespace separated term must occur in title, summary, body or tags. Ranking: title > summary > rest. */
function searchSql(search: string): { where: string; params: string[]; rank: string; rankParams: string[] } {
  const terms = [...new Set(search.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 6);
  const where = terms.map(() => `(a.title LIKE ? ESCAPE '\\' OR a.summary LIKE ? ESCAPE '\\' OR a.body LIKE ? ESCAPE '\\' OR a.tags LIKE ? ESCAPE '\\')`).join(' AND ');
  const params = terms.flatMap((t) => Array(4).fill(likeTerm(t)));
  const first = likeTerm(terms[0] ?? '');
  return { where: where || '1=1', params, rank: `CASE WHEN a.title LIKE ? ESCAPE '\\' THEN 0 WHEN a.summary LIKE ? ESCAPE '\\' THEN 1 ELSE 2 END`, rankParams: [first, first] };
}

function listArticles(req: any, adminMode: boolean) {
  const lq = listQuery(req);
  const q = req.query as Record<string, string | undefined>;
  const where: string[] = [adminMode ? '1=1' : 'a.is_published = 1'];
  const params: any[] = [];
  if (adminMode && lq.status === 'draft') where.push('a.is_published = 0');
  if (adminMode && lq.status === 'published') where.push('a.is_published = 1');
  const cat = q.category;
  if (cat) {
    const c = /^\d+$/.test(cat) ? get<CatRow>('SELECT * FROM support_kb_categories WHERE id = ?', Number(cat)) : get<CatRow>('SELECT * FROM support_kb_categories WHERE slug = ?', cat);
    where.push('a.category_id = ?');
    params.push(c?.id ?? -1);
  }
  if (q.tag) {
    where.push(`a.tags LIKE ? ESCAPE '\\'`);
    params.push(likeTerm(`"${q.tag.toLowerCase()}"`));
  }
  if (q.featured === '1') where.push('a.is_featured = 1');
  let order = 'a.is_featured DESC, a.title COLLATE NOCASE';
  if (lq.search) {
    const s = searchSql(lq.search);
    where.push(`(${s.where})`);
    params.push(...s.params);
    // rank params precede nothing else in the SELECT list, so they are appended via a derived column
    const page = paginate(`SELECT ${ART_COLS}, ${s.rank} AS rank ${ART_FROM} WHERE ${where.join(' AND ')}`, [...s.rankParams, ...params], { page: lq.page, perPage: lq.perPage, orderBy: 'rank, a.helpful_yes DESC, a.views DESC, a.id' });
    return { ...page, items: (page.items as ArtRow[]).map(adminMode ? artAdmin : artSummary) };
  }
  if (q.sort === 'popular') order = 'a.views DESC, a.title COLLATE NOCASE';
  else if (q.sort === 'newest') order = 'COALESCE(a.published_at, a.created_at) DESC, a.id DESC';
  else if (q.sort === 'updated') order = 'a.updated_at DESC, a.id DESC';
  const page = paginate<ArtRow>(`SELECT ${ART_COLS} ${ART_FROM} WHERE ${where.join(' AND ')}`, params, { page: lq.page, perPage: lq.perPage, orderBy: order });
  return { ...page, items: page.items.map(adminMode ? artAdmin : artSummary) };
}

const artOr404 = (idOrSlug: unknown, publishedOnly: boolean): ArtRow => {
  const key = String(idOrSlug);
  const a = /^\d+$/.test(key)
    ? get<ArtRow>(`SELECT ${ART_COLS} ${ART_FROM} WHERE a.id = ?`, Number(key))
    : get<ArtRow>(`SELECT ${ART_COLS} ${ART_FROM} WHERE a.slug = ?`, key);
  if (!a || (publishedOnly && !a.is_published)) throw httpError.notFound(m('Artikel tidak ditemukan.', 'Article not found.'));
  return a;
};
const catOr404 = (id: unknown): CatRow => {
  const c = get<CatRow>('SELECT * FROM support_kb_categories WHERE id = ?', Number(id));
  if (!c) throw httpError.notFound(m('Kategori tidak ditemukan.', 'Category not found.'));
  return c;
};
const assertCategory = (id: number | null | undefined) => {
  if (id && !get('SELECT id FROM support_kb_categories WHERE id = ?', id)) throw httpError.badRequest(m('Kategori tidak ditemukan.', 'Category not found.'));
};

export function registerKbRoutes(app: FastifyInstance) {
  // ---- readers
  app.get('/kb', async (req) => {
    requireUser(req);
    const cats = all<CatRow>(
      `SELECT c.*, (SELECT COUNT(*) FROM support_kb_articles a WHERE a.category_id = c.id AND a.is_published = 1) AS article_count FROM support_kb_categories c ORDER BY c.sort_order, c.name COLLATE NOCASE`,
    );
    const featured = all<ArtRow>(`SELECT ${ART_COLS} ${ART_FROM} WHERE a.is_published = 1 AND a.is_featured = 1 ORDER BY a.views DESC LIMIT 6`);
    const popular = all<ArtRow>(`SELECT ${ART_COLS} ${ART_FROM} WHERE a.is_published = 1 ORDER BY a.views DESC, a.helpful_yes DESC LIMIT 6`);
    return { categories: cats.map(catView), featured: featured.map(artSummary), popular: popular.map(artSummary) };
  });

  app.get('/kb/articles', async (req) => {
    requireUser(req);
    return listArticles(req, false);
  });

  app.get('/kb/articles/:ref', async (req) => {
    const user = requireUser(req);
    const a = artOr404((req.params as any).ref, true);
    run('UPDATE support_kb_articles SET views = views + 1 WHERE id = ?', a.id);
    const vote = get<{ helpful: number }>('SELECT helpful FROM support_kb_votes WHERE article_id = ? AND user_id = ?', a.id, user.id);
    const related = a.category_id
      ? all<ArtRow>(`SELECT ${ART_COLS} ${ART_FROM} WHERE a.is_published = 1 AND a.category_id = ? AND a.id != ? ORDER BY a.views DESC LIMIT 4`, a.category_id, a.id)
      : [];
    return { ...artAdmin({ ...a, views: a.views + 1 }), is_published: undefined, created_at: undefined, my_vote: vote ? !!vote.helpful : null, related: related.map(artSummary) };
  });

  app.post('/kb/articles/:ref/feedback', async (req) => {
    const user = requireUser(req);
    const a = artOr404((req.params as any).ref, true);
    const b = parse(z.object({ helpful: zBoolean }), req.body, req);
    tx(() => {
      const prev = get<{ helpful: number }>('SELECT helpful FROM support_kb_votes WHERE article_id = ? AND user_id = ?', a.id, user.id);
      if (prev) run('UPDATE support_kb_votes SET helpful = ?, created_at = ? WHERE article_id = ? AND user_id = ?', b.helpful ? 1 : 0, sqlDate(), a.id, user.id);
      else run('INSERT INTO support_kb_votes (article_id, user_id, helpful) VALUES (?, ?, ?)', a.id, user.id, b.helpful ? 1 : 0);
      run(
        `UPDATE support_kb_articles SET helpful_yes = (SELECT COUNT(*) FROM support_kb_votes WHERE article_id = ? AND helpful = 1),
         helpful_no = (SELECT COUNT(*) FROM support_kb_votes WHERE article_id = ? AND helpful = 0) WHERE id = ?`,
        a.id, a.id, a.id,
      );
    });
    const fresh = get<ArtRow>('SELECT * FROM support_kb_articles WHERE id = ?', a.id)!;
    return { helpful_yes: fresh.helpful_yes, helpful_no: fresh.helpful_no, my_vote: b.helpful };
  });

  // ---- categories (super admin)
  app.get('/admin/support/kb/categories', async (req) => {
    requireRole(req, 'super_admin');
    const rows = all<CatRow & { draft_count: number }>(
      `SELECT c.*, (SELECT COUNT(*) FROM support_kb_articles a WHERE a.category_id = c.id) AS article_count,
              (SELECT COUNT(*) FROM support_kb_articles a WHERE a.category_id = c.id AND a.is_published = 0) AS draft_count
       FROM support_kb_categories c ORDER BY c.sort_order, c.name COLLATE NOCASE`,
    );
    return { items: rows.map((c) => ({ ...catView(c), draft_count: c.draft_count })) };
  });

  app.post('/admin/support/kb/categories', async (req, reply) => {
    requireRole(req, 'super_admin');
    const b = parse(catSchema, req.body, req);
    const slug = b.slug ?? uniqueSlug('support_kb_categories', b.name);
    if (get('SELECT id FROM support_kb_categories WHERE slug = ?', slug)) throw httpError.conflict(m('Slug kategori sudah dipakai.', 'That category slug is already in use.'));
    const id = insert('support_kb_categories', { name: b.name, slug, description: b.description ?? '', icon: b.icon ?? null, sort_order: b.sort_order ?? 0 });
    audit(req, 'support.kb.category.create', { target: b.name });
    reply.code(201);
    return catView({ ...catOr404(id), article_count: 0 });
  });

  app.patch('/admin/support/kb/categories/:id', async (req) => {
    requireRole(req, 'super_admin');
    const c = catOr404((req.params as any).id);
    const b = parse(catSchema.partial(), req.body, req);
    if (b.slug && get('SELECT id FROM support_kb_categories WHERE slug = ? AND id != ?', b.slug, c.id)) throw httpError.conflict(m('Slug kategori sudah dipakai.', 'That category slug is already in use.'));
    update('support_kb_categories', c.id, {
      name: b.name ?? c.name, slug: b.slug ?? c.slug, description: b.description ?? c.description, icon: b.icon === undefined ? c.icon : b.icon,
      sort_order: b.sort_order ?? c.sort_order, updated_at: sqlDate(),
    });
    audit(req, 'support.kb.category.update', { target: c.name, details: b });
    const fresh = catOr404(c.id);
    return catView({ ...fresh, article_count: Number(scalar('SELECT COUNT(*) FROM support_kb_articles WHERE category_id = ? AND is_published = 1', c.id)) });
  });

  app.delete('/admin/support/kb/categories/:id', async (req) => {
    requireRole(req, 'super_admin');
    const c = catOr404((req.params as any).id);
    const moveTo = (req.query as { move_to?: string }).move_to;
    const n = Number(scalar('SELECT COUNT(*) FROM support_kb_articles WHERE category_id = ?', c.id));
    let target: CatRow | undefined;
    if (n > 0) {
      target = moveTo ? catOr404(moveTo) : undefined;
      if (!target || target.id === c.id) {
        throw httpError.conflict(m(`Kategori ini berisi ${n} artikel. Pilih kategori tujuan (move_to) untuk memindahkannya.`, `This category holds ${n} articles. Pick a destination category (move_to) to move them.`));
      }
    }
    tx(() => {
      if (target) run('UPDATE support_kb_articles SET category_id = ? WHERE category_id = ?', target.id, c.id);
      run('DELETE FROM support_kb_categories WHERE id = ?', c.id);
    });
    audit(req, 'support.kb.category.delete', { target: c.name, details: { moved: n, to: target?.id ?? null } });
    return { ok: true, moved: n };
  });

  // ---- articles (super admin)
  app.get('/admin/support/kb/articles', async (req) => {
    requireRole(req, 'super_admin');
    return listArticles(req, true);
  });
  app.get('/admin/support/kb/articles/:id', async (req) => {
    requireRole(req, 'super_admin');
    return artAdmin(artOr404((req.params as any).id, false));
  });

  app.post('/admin/support/kb/articles', async (req, reply) => {
    const user = requireRole(req, 'super_admin');
    const b = parse(artShape, req.body, req);
    assertCategory(b.category_id);
    if (b.slug && get('SELECT id FROM support_kb_articles WHERE slug = ?', b.slug)) throw httpError.conflict(m('Slug artikel sudah dipakai.', 'That article slug is already in use.'));
    const published = b.is_published ?? true;
    const id = insert('support_kb_articles', {
      category_id: b.category_id ?? null, author_id: user.id, title: b.title, slug: b.slug ?? uniqueSlug('support_kb_articles', b.title), summary: b.summary ?? '',
      body: b.body, tags: [...new Set(b.tags ?? [])], is_published: published, is_featured: b.is_featured ?? false, published_at: published ? sqlDate() : null,
    });
    audit(req, 'support.kb.article.create', { target: b.title, details: { id, published } });
    reply.code(201);
    return artAdmin(artOr404(id, false));
  });

  app.patch('/admin/support/kb/articles/:id', async (req) => {
    requireRole(req, 'super_admin');
    const a = artOr404((req.params as any).id, false);
    const b = parse(artShape.partial(), req.body, req);
    if (b.category_id !== undefined) assertCategory(b.category_id);
    if (b.slug && get('SELECT id FROM support_kb_articles WHERE slug = ? AND id != ?', b.slug, a.id)) throw httpError.conflict(m('Slug artikel sudah dipakai.', 'That article slug is already in use.'));
    const published = b.is_published ?? !!a.is_published;
    update('support_kb_articles', a.id, {
      category_id: b.category_id === undefined ? a.category_id : b.category_id, title: b.title ?? a.title, slug: b.slug ?? a.slug, summary: b.summary ?? a.summary, body: b.body ?? a.body,
      tags: b.tags ? [...new Set(b.tags)] : json<string[]>(a.tags, []), is_published: published, is_featured: b.is_featured ?? !!a.is_featured,
      published_at: published ? a.published_at ?? sqlDate() : a.published_at, updated_at: sqlDate(),
    });
    audit(req, 'support.kb.article.update', { target: a.title, details: { id: a.id, fields: Object.keys(b) } });
    return artAdmin(artOr404(a.id, false));
  });

  app.delete('/admin/support/kb/articles/:id', async (req) => {
    requireRole(req, 'super_admin');
    const a = artOr404((req.params as any).id, false);
    run('DELETE FROM support_kb_articles WHERE id = ?', a.id);
    audit(req, 'support.kb.article.delete', { target: a.title, details: { id: a.id } });
    return { ok: true };
  });
}
