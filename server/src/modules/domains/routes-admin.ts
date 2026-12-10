/** Admin-area routes: /api/admin/domains (WHM-like). Scoped with accountScope; blocklist + move = super admin. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { accountScope, requirePerm, requireRole } from '../../core/auth.ts';
import { all, get, insert, json, paginate, run, scalar, update } from '../../core/db.ts';
import { assertLimit } from '../../core/features.ts';
import { httpError, likeTerm, listQuery, parse } from '../../core/http.ts';
import { countDomains, createDomain, defaultDocroot, deleteDomain, getAccount, getDomain, updateDomain } from '../../core/provision.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { normalizeDomain, zBool, zId, zRelPath } from '../../core/validators.ts';
import { rebuildPools, rebuildSite, siteOf } from '../../core/webserver.ts';
import path from 'node:path';
import { addBlocklistEntry, checkDomainBlocked, normalizePattern, reservedNames, type BlockKind } from './security.ts';
import type { RedirectRow } from './redirects.ts';
import { assertSafeDocroot, docrootConflicts, flag, LIMIT_OF_TYPE, msg, serializeDomain, type DomainListRow, warningsOf } from './service.ts';

const like = (s: string) => likeTerm(s);
const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';
const adminListQuery = z.object({
  type: z.enum(['primary', 'addon', 'subdomain', 'alias']).optional(),
  account_id: zId.optional(),
  ssl: z.enum(['0', '1']).optional(),
  force_https: z.enum(['0', '1']).optional(),
});
const MAINT_SQL = `COALESCE(json_extract(CASE WHEN d.type = 'alias' THEN p.settings ELSE d.settings END, '$.maintenance.enabled'), 0)`;

export function registerAdminRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ all domains
  app.get('/admin/domains', async (req) => {
    const user = requirePerm(req, 'domains.manage');
    const q = listQuery(req);
    const qs = parse(adminListQuery, req.query, req);
    const scope = accountScope(user, 'a');
    const where = [scope.where];
    const params: (string | number)[] = [...(scope.params as number[])];
    if (qs.type) {
      where.push('d.type = ?');
      params.push(qs.type);
    }
    if (qs.account_id) {
      where.push('d.account_id = ?');
      params.push(qs.account_id);
    }
    if (qs.ssl) {
      where.push('d.ssl_enabled = ?');
      params.push(Number(qs.ssl));
    }
    if (qs.force_https) {
      where.push('d.force_https = ?');
      params.push(Number(qs.force_https));
    }
    if (q.status === 'maintenance') where.push(`${MAINT_SQL} = 1`);
    else if (q.status === 'suspended') where.push(`a.status = 'suspended'`);
    else if (q.status === 'active') where.push(`a.status != 'suspended' AND ${MAINT_SQL} = 0`);
    if (q.search) {
      where.push(`(d.name LIKE ? ESCAPE '\\' OR a.username LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')`);
      const t = like(q.search);
      params.push(t, t, t, t, t);
    }
    const sorts: Record<string, string> = { name: 'd.name', type: 'd.type', account: 'a.username', owner: 'u.username', created_at: 'd.created_at', redirects: 'redirect_count' };
    const page = paginate<any>(
      `SELECT d.*, p.name AS parent_name, p.document_root AS parent_docroot, p.php_version AS parent_php, p.settings AS parent_settings,
         (SELECT COUNT(*) FROM domain_redirects r WHERE r.domain_id = d.id) AS redirect_count,
         a.username AS account_username, a.php_version AS account_php, a.status AS account_status, a.owner_id AS owner_id, a.reseller_id AS reseller_id,
         u.username AS owner_username, u.name AS owner_name
       FROM domains d JOIN accounts a ON a.id = d.account_id JOIN users u ON u.id = a.owner_id LEFT JOIN domains p ON p.id = d.parent_id
       WHERE ${where.join(' AND ')}`,
      params,
      { page: q.page, perPage: q.perPage, orderBy: `${sorts[q.sort] ?? 'd.name'} ${q.order}, d.id ASC` },
    );
    return {
      ...page,
      items: page.items.map((d: DomainListRow & Record<string, any>) => ({
        ...serializeDomain({ php_version: d.account_php ?? '', status: (d.account_status ?? 'active') as AccountRow['status'] }, d),
        account: { id: d.account_id, username: d.account_username, status: d.account_status },
        owner: { id: d.owner_id, username: d.owner_username, name: d.owner_name },
        reseller_id: d.reseller_id,
      })),
    };
  });

  app.get('/admin/domains/stats', async (req) => {
    const user = requirePerm(req, 'domains.manage');
    const scope = accountScope(user, 'a');
    const base = `FROM domains d JOIN accounts a ON a.id = d.account_id LEFT JOIN domains p ON p.id = d.parent_id WHERE ${scope.where}`;
    const count = (extra = '') => Number(scalar(`SELECT COUNT(*) ${base} ${extra}`, ...(scope.params as number[])));
    return {
      total: count(),
      by_type: {
        primary: count(`AND d.type = 'primary'`),
        addon: count(`AND d.type = 'addon'`),
        subdomain: count(`AND d.type = 'subdomain'`),
        alias: count(`AND d.type = 'alias'`),
      },
      ssl_enabled: count('AND d.ssl_enabled = 1'),
      force_https: count('AND d.force_https = 1'),
      maintenance: count(`AND ${MAINT_SQL} = 1`),
      suspended: count(`AND a.status = 'suspended'`),
      redirects: Number(scalar(`SELECT COUNT(*) FROM domain_redirects r JOIN accounts a ON a.id = r.account_id WHERE ${scope.where}`, ...(scope.params as number[]))),
    };
  });

  // ------------------------------------------------------------------ domain security (super admin)
  const blockSchema = z.object({
    pattern: z.string().trim().min(2).max(253),
    kind: z.enum(['domain', 'exact', 'keyword']).default('domain'),
    reason: z.string().trim().max(200).default(''),
  });

  app.get('/admin/domains/blocklist', async (req) => {
    requireRole(req, 'super_admin');
    const q = listQuery(req);
    const where = ['1=1'];
    const params: string[] = [];
    if (q.search) {
      where.push(`(pattern LIKE ? ESCAPE '\\' OR reason LIKE ? ESCAPE '\\')`);
      params.push(like(q.search), like(q.search));
    }
    const { kind } = parse(z.object({ kind: z.enum(['domain', 'exact', 'keyword']).optional() }), req.query, req);
    if (kind) {
      where.push('kind = ?');
      params.push(kind);
    }
    const page = paginate<any>(`SELECT * FROM domain_blocklist WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: `pattern ${q.order}` });
    return { ...page, items: page.items.map((r) => ({ ...r, builtin: flag(r.builtin) })), reserved: reservedNames() };
  });

  app.post('/admin/domains/blocklist', async (req, reply) => {
    const user = requireRole(req, 'super_admin');
    const body = parse(blockSchema, req.body, req);
    const kind: BlockKind = body.kind;
    const pattern = normalizePattern(body.pattern, kind);
    const valid = kind === 'keyword' ? /^[a-z0-9-]{3,63}$/.test(pattern) : normalizeDomain(pattern) === pattern;
    if (!valid) {
      throw httpError.badRequest(
        kind === 'keyword'
          ? { id: 'Kata kunci hanya boleh huruf kecil, angka dan minus (3-63 karakter).', en: 'A keyword may only contain lowercase letters, digits and dashes (3-63 characters).' }
          : { id: 'Nama domain tidak valid, contoh: bankcontoh.co.id', en: 'Invalid domain name, e.g. examplebank.com' },
      );
    }
    if (get('SELECT id FROM domain_blocklist WHERE pattern = ?', pattern)) {
      throw httpError.conflict({ id: `${pattern} sudah ada di daftar blokir.`, en: `${pattern} is already on the blocklist.` });
    }
    const id = addBlocklistEntry(pattern, kind, body.reason, user.id);
    audit(req, 'domains.blocklist_add', { target: pattern, details: { kind, reason: body.reason } });
    reply.code(201);
    return { ...get<any>('SELECT * FROM domain_blocklist WHERE id = ?', id), builtin: false };
  });

  app.delete('/admin/domains/blocklist/:id', async (req) => {
    requireRole(req, 'super_admin');
    const { id } = parse(z.object({ id: zId }), req.params, req);
    const row = get<{ id: number; pattern: string }>('SELECT * FROM domain_blocklist WHERE id = ?', id);
    if (!row) throw httpError.notFound({ id: 'Entri tidak ditemukan.', en: 'Entry not found.' });
    run('DELETE FROM domain_blocklist WHERE id = ?', row.id);
    audit(req, 'domains.blocklist_remove', { target: row.pattern });
    return { ok: true };
  });

  app.post('/admin/domains/blocklist/check', async (req) => {
    requireRole(req, 'super_admin');
    const { name } = parse(z.object({ name: z.string().trim().min(2).max(253) }), req.body, req);
    const match = checkDomainBlocked(name);
    return { name, blocked: !!match, match };
  });

  // ------------------------------------------------------------------ move a domain between accounts (super admin)
  const moveSchema = z.object({
    account_id: zId,
    parent_id: zId.optional(),
    document_root: zRelPath.optional(),
    move_files: zBool.default(false),
  });

  app.post('/admin/domains/:domainId/move', async (req) => {
    requireRole(req, 'super_admin');
    const { domainId } = parse(z.object({ domainId: zId }), req.params, req);
    const domain = getDomain(domainId);
    if (!domain) throw httpError.notFound({ id: 'Domain tidak ditemukan.', en: 'Domain not found.' });
    const body = parse(moveSchema, req.body, req);
    const source = getAccount(domain.account_id)!;
    const target = getAccount(body.account_id);
    if (!target) throw httpError.notFound({ id: 'Akun tujuan tidak ditemukan.', en: 'Target account not found.' });
    if (domain.type === 'primary') throw httpError.badRequest({ id: 'Domain utama tidak dapat dipindahkan.', en: 'The primary domain cannot be moved.' });
    if (target.id === source.id) throw httpError.badRequest({ id: 'Akun tujuan sama dengan akun asal.', en: 'The target account is the same as the source account.' });
    if (target.status !== 'active') throw httpError.suspended({ id: 'Akun tujuan sedang ditangguhkan atau belum siap.', en: 'The target account is suspended or not ready.' });

    let parent: DomainRow | undefined;
    if (domain.type !== 'addon') {
      parent = body.parent_id ? getDomain(body.parent_id) : undefined;
      if (!parent || parent.account_id !== target.id || parent.type === 'alias' || (domain.type === 'subdomain' && !domain.name.endsWith(`.${parent.name}`))) {
        throw httpError.badRequest({ id: 'Pilih domain induk yang valid pada akun tujuan.', en: 'Choose a valid parent domain on the target account.' });
      }
    }
    const children = all<DomainRow>('SELECT * FROM domains WHERE parent_id = ? ORDER BY id', domain.id);
    // package limits of the target account (children move along)
    const need: Record<'addon' | 'subdomain' | 'alias', number> = { addon: 0, subdomain: 0, alias: 0 };
    for (const d of [domain, ...children]) need[d.type as 'addon' | 'subdomain' | 'alias']++;
    for (const t of ['addon', 'subdomain', 'alias'] as const) if (need[t]) assertLimit(target, LIMIT_OF_TYPE[t], countDomains(target.id, t) + need[t] - 1);

    // files
    const oldRoot = domain.document_root ? path.posix.join(source.home_dir, domain.document_root) : null;
    const newRel = domain.type === 'alias' ? null : body.document_root ? assertSafeDocroot(target, body.document_root) : defaultDocroot(domain.type as 'addon' | 'subdomain', domain.name);
    const moveFiles = truthy(body.move_files) && !!oldRoot && !!newRel;
    if (moveFiles) {
      assertSafeDocroot(source, domain.document_root!);
      if (docrootConflicts(source.id, [domain, ...children]).length) {
        throw httpError.conflict({ id: 'Folder dokumen masih dipakai domain lain di akun asal, file tidak dapat dipindahkan.', en: 'The document root is still used by another domain on the source account, so its files cannot be moved.' });
      }
      const dest = path.posix.join(target.home_dir, newRel!);
      const existing = await sys.readDir(dest).catch(() => [] as string[]);
      // a link (or file) at dest that is not a verified folder in the target home must not be replaced (N17)
      const occupied = existing.length > 0 || ((await sys.lexists(dest)) && !(await sys.stat(dest))?.isDirectory());
      if (occupied) throw httpError.conflict({ id: `Folder tujuan ${newRel} di akun tujuan sudah berisi file.`, en: `The destination folder ${newRel} on the target account already contains files.` });
    }

    // snapshot everything that the delete + create cycle would reset
    const snapshot = [domain, ...children].map((d) => ({
      row: d,
      redirects: all<RedirectRow>('SELECT * FROM domain_redirects WHERE domain_id = ?', d.id),
    }));
    /** Child docroots that live inside the moved folder move along with it; others get a fresh default folder. */
    const childRoot = (child: DomainRow): string | null => {
      if (child.type === 'alias') return null;
      if (moveFiles && child.document_root && domain.document_root && child.document_root.startsWith(`${domain.document_root}/`)) {
        return `${newRel}${child.document_root.slice(domain.document_root.length)}`;
      }
      return defaultDocroot('subdomain', child.name);
    };
    const dest = moveFiles ? path.posix.join(target.home_dir, newRel!) : null;
    const moveTree = async (from: string, to: string, owner: string, accountId: number) => {
      await sys.mkdir(path.posix.dirname(to));
      try {
        await sys.rename(from, to);
      } catch (err) {
        // cross-filesystem homes only: rename(2) fails with EXDEV, mv copies + removes. Any other error (for example
        // UnsafeTenantPathError for a link out of a home, N17) must not be retried as a root mv through the same path.
        if ((err as NodeJS.ErrnoException)?.code !== 'EXDEV') throw err;
        await sys.exec('mv', ['-T', '--', from, to], { accountId });
      }
      await sys.chown(to, owner, { recursive: true });
    };

    const warnings = await deleteDomain(source, domain, { deleteFiles: false });
    const idMap = new Map<number, number>();
    let filesMoved = false;
    try {
      if (moveFiles && oldRoot && dest) {
        await sys.remove(dest, { recursive: true }).catch(() => {});
        await moveTree(oldRoot, dest, target.username, target.id);
        filesMoved = true;
      }
      const created = await createDomain(target, { type: domain.type as 'addon' | 'subdomain' | 'alias', name: domain.name, parentId: parent?.id ?? null, documentRoot: newRel, skipPolicy: true });
      idMap.set(domain.id, created.domain.id);
      warnings.push(...created.warnings);
      for (const child of children) {
        const c = await createDomain(target, { type: child.type as 'subdomain' | 'alias', name: child.name, parentId: created.domain.id, documentRoot: childRoot(child), skipPolicy: true });
        idMap.set(child.id, c.domain.id);
        warnings.push(...c.warnings);
      }
    } catch (err) {
      // best effort: undo what was created on the target, move the files back and recreate everything on the source
      const createdTop = idMap.has(domain.id) ? getDomain(idMap.get(domain.id)!) : undefined;
      if (createdTop) await deleteDomain(target, createdTop, { deleteFiles: false }).catch(() => {});
      if (filesMoved && oldRoot && dest) await moveTree(dest, oldRoot, source.username, source.id).catch(() => {});
      const restored = new Map<number, number>();
      for (const { row, redirects } of snapshot) {
        const parentId = row.id === domain.id ? row.parent_id : (restored.get(row.parent_id ?? 0) ?? null);
        try {
          const r = await createDomain(source, { type: row.type as 'addon' | 'subdomain' | 'alias', name: row.name, parentId, documentRoot: row.document_root, skipPolicy: true });
          restored.set(row.id, r.domain.id);
          update('domains', r.domain.id, { php_version: row.php_version, force_https: row.force_https, www_mode: row.www_mode, settings: json(row.settings, {}) });
          for (const rd of redirects) {
            const { id: _rid, ...rest } = rd;
            insert('domain_redirects', { ...rest, domain_id: r.domain.id });
          }
        } catch {
          /* reported below through the original error */
        }
      }
      for (const id of new Set([...restored.values()].map((i) => siteOf(getDomain(i)!).id))) await rebuildSite(id).catch(() => {});
      await rebuildPools(source).catch(() => {});
      audit(req, 'domains.move_failed', { accountId: source.id, target: domain.name, details: { to_account: target.username, error: (err as Error)?.message } });
      throw err;
    }
    // restore preferences + redirects
    for (const { row, redirects } of snapshot) {
      const fresh = getDomain(idMap.get(row.id)!)!;
      const prefs = row.type === 'alias' ? {} : { php_version: row.php_version, force_https: !!row.force_https, www_mode: row.www_mode, settings: json<Record<string, unknown>>(row.settings, {}) };
      if (Object.keys(prefs).length) {
        try {
          const r = await updateDomain(target, fresh, prefs);
          warnings.push(...r.warnings);
        } catch {
          /* e.g. PHP version not in the target package: keep defaults */
        }
      }
      for (const rd of redirects) {
        const { id: _rid, ...rest } = rd;
        insert('domain_redirects', { ...rest, account_id: target.id, domain_id: fresh.id });
      }
    }
    for (const id of new Set([...idMap.values()].map((i) => siteOf(getDomain(i)!).id))) await rebuildSite(id);
    const moved = getDomain(idMap.get(domain.id)!)!;
    audit(req, 'domains.move', { accountId: target.id, target: domain.name, details: { from_account: source.username, to_account: target.username, move_files: moveFiles, children: children.map((c) => c.name) } });
    return {
      ok: true,
      domain: { id: moved.id, name: moved.name, type: moved.type, account_id: target.id, document_root: moved.document_root },
      moved_with: children.map((c) => c.name),
      notes: [
        msg(req, { id: 'Zona DNS domain dibuat ulang dengan record bawaan; record kustom perlu dibuat kembali.', en: 'The DNS zone was recreated with default records; custom records must be re-created.' }),
        msg(req, { id: 'Sertifikat SSL, email, dan layanan lain milik domain ini dibersihkan oleh modul masing-masing.', en: 'SSL certificates, mail and other services of this domain were cleaned up by their own modules.' }),
      ],
      warnings: warningsOf(req, warnings),
    };
  });
}
