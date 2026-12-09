/** Directory privacy, indexes, hotlink protection and custom error pages (all rendered into nginx via web.ts). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { loadAccount } from '../../core/auth.ts';
import { all, get, insert, run, tx } from '../../core/db.ts';
import { httpError, parse } from '../../core/http.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { zPassword } from '../../core/validators.ts';
import { normalizeDomain } from '../../core/validators.ts';
import { resolvePath, cleanRel, RESERVED_TOP, zId, zQueryPath } from './paths.ts';
import {
  apr1, applyAccountWeb, applySiteWeb, assertInsideSite, assertWebSafePath, DEFAULT_HOTLINK_EXTENSIONS, defaultErrorPage, ERROR_CODES, DEFAULT_ERROR_TITLES,
  docrootRel, FORBIDDEN_EXTENSIONS, removeErrorPage, removeHtpasswd, siteDomains, webLocations, writeErrorPage, writeHtpasswd,
} from './web.ts';

const idParam = (req: any) => (req.params as any).accountId;
const pPriv = z.object({ id: zId });
const pPrivUser = z.object({ id: zId, userId: zId });
const pPage = z.object({ domainId: zId, code: z.coerce.number().int() });
const pathStr = z.string().max(1024);
const zPrivUser = z.string().trim().regex(/^[A-Za-z0-9._-]{1,32}$/, 'Nama pengguna hanya boleh huruf, angka, titik, strip dan garis bawah (maks. 32). / Letters, digits, dot, dash, underscore only (max 32).');
const zLabel = z.string().trim().max(60).regex(/^[^"\\$;{}\r\n]*$/, 'Label tidak boleh memuat tanda kutip, $, ;, { } atau backslash. / Label may not contain quotes, $, ;, braces or backslashes.');

interface PrivRow { id: number; account_id: number; path: string; label: string; enabled: number; created_at: string; updated_at: string }
interface PrivUser { id: number; dir_id: number; username: string; created_at: string }

function loadPriv(account: AccountRow, id: unknown): PrivRow {
  const row = get<PrivRow>('SELECT * FROM files_privacy_dirs WHERE id = ? AND account_id = ?', Number(id), account.id);
  if (!row) throw httpError.notFound({ id: 'Folder terproteksi tidak ditemukan.', en: 'Protected folder not found.' });
  return row;
}

function privView(row: PrivRow, account: AccountRow) {
  const users = all<PrivUser>('SELECT id, dir_id, username, created_at FROM files_privacy_users WHERE dir_id = ? ORDER BY username', row.id);
  return {
    id: row.id,
    path: row.path,
    label: row.label,
    enabled: !!row.enabled,
    protected: !!row.enabled && users.length > 0,
    users,
    locations: webLocations(account, row.path),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** The folder must exist, be a real folder, be usable in nginx and live inside a site's document root. */
async function checkWebDir(account: AccountRow, input: unknown): Promise<string> {
  const rel = cleanRel(input);
  if (!rel) throw httpError.badRequest({ id: 'Pilih sebuah folder (bukan seluruh folder utama akun).', en: 'Choose a folder (not the whole account home).' });
  if (RESERVED_TOP.includes(rel.split('/')[0])) throw httpError.badRequest({ id: 'Folder ini dicadangkan oleh sistem.', en: 'This folder is reserved by the system.' });
  const r = await resolvePath(account, rel, { mustExist: true, type: 'dir' });
  assertWebSafePath(r.rel);
  assertInsideSite(account, r.rel);
  return r.rel;
}

const validHost = (raw: string): string | null => {
  const s = raw.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^\*\./, '').replace(/[/:?#].*$/, '');
  return normalizeDomain(s);
};

function validRedirect(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw httpError.badRequest({ id: 'URL pengalihan tidak valid. Gunakan alamat lengkap, misalnya https://situsanda.id/gambar-terlarang.png', en: 'Invalid redirect URL. Use a full address such as https://yoursite.id/blocked.png' });
  }
  if (!/^https?:$/.test(u.protocol) || /[\s"'\;{}$]/.test(url) || url.length > 500) {
    throw httpError.badRequest({ id: 'URL pengalihan harus diawali http:// atau https:// dan tidak boleh memuat spasi atau tanda kutip.', en: 'The redirect URL must start with http:// or https:// and may not contain spaces or quotes.' });
  }
  return u.toString();
}

function hotlinkView(account: AccountRow) {
  const row = get<any>('SELECT * FROM files_hotlink WHERE account_id = ?', account.id);
  return {
    enabled: !!row?.enabled,
    allowed_urls: JSON.parse(row?.allowed_urls ?? '[]') as string[],
    extensions: JSON.parse(row?.extensions ?? '[]') as string[],
    allow_direct: row ? !!row.allow_direct : true,
    redirect_url: (row?.redirect_url ?? null) as string | null,
    own_domains: siteDomains(account).map((d) => d.name),
    default_extensions: DEFAULT_HOTLINK_EXTENSIONS,
    updated_at: row?.updated_at ?? null,
  };
}

function siteDomain(account: AccountRow, id: unknown): DomainRow {
  const d = siteDomains(account).find((x) => x.id === Number(id));
  if (!d) throw httpError.notFound({ id: 'Domain tidak ditemukan di akun ini.', en: 'That domain does not belong to this account.' });
  return d;
}

function codeParam(v: unknown): number {
  const code = Number(v);
  if (!(ERROR_CODES as readonly number[]).includes(code)) {
    throw httpError.badRequest({ id: `Kode galat tidak didukung. Pilihan: ${ERROR_CODES.join(', ')}.`, en: `Unsupported error code. Choose one of: ${ERROR_CODES.join(', ')}.` });
  }
  return code;
}

export function registerWebRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ directory privacy
  const priv = '/accounts/:accountId/privacy';

  app.get(priv, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'directory_privacy' });
    const rows = all<PrivRow>('SELECT * FROM files_privacy_dirs WHERE account_id = ? ORDER BY path', account.id);
    return { items: rows.map((r) => privView(r, account)), total: rows.length };
  });

  app.post(priv, async (req, reply) => {
    const account = loadAccount(req, idParam(req), { feature: 'directory_privacy', write: true });
    const body = parse(
      z.object({
        path: pathStr,
        label: zLabel.default(''),
        users: z.array(z.object({ username: zPrivUser, password: zPassword })).max(50).default([]),
      }),
      req.body,
      req,
    );
    const rel = await checkWebDir(account, body.path);
    if (get('SELECT 1 FROM files_privacy_dirs WHERE account_id = ? AND path = ?', account.id, rel)) {
      throw httpError.conflict({ id: 'Folder ini sudah diproteksi. Ubah pengaturannya dari daftar.', en: 'This folder is already protected. Edit it from the list.' });
    }
    if (new Set(body.users.map((u) => u.username.toLowerCase())).size !== body.users.length) {
      throw httpError.badRequest({ id: 'Nama pengguna tidak boleh kembar.', en: 'Usernames must be unique.' });
    }
    const id = tx(() => {
      const dirId = insert('files_privacy_dirs', { account_id: account.id, path: rel, label: body.label || 'Area Terbatas', enabled: 1 });
      for (const u of body.users) insert('files_privacy_users', { dir_id: dirId, username: u.username, password_hash: apr1(u.password) });
      return dirId;
    });
    try {
      await writeHtpasswd(account, id);
      await applyAccountWeb(account, async () => {
        run('DELETE FROM files_privacy_dirs WHERE id = ?', id);
        await removeHtpasswd(account, id);
      });
    } catch (err) {
      run('DELETE FROM files_privacy_dirs WHERE id = ?', id);
      await removeHtpasswd(account, id).catch(() => {});
      throw err;
    }
    audit(req, 'files.privacy_create', { accountId: account.id, target: rel, details: { users: body.users.map((u) => u.username) } });
    reply.code(201);
    return privView(loadPriv(account, id), account);
  });

  app.patch(`${priv}/:id`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'directory_privacy', write: true });
    const row = loadPriv(account, parse(pPriv.passthrough(), req.params, req).id);
    const body = parse(z.object({ label: zLabel.optional(), enabled: z.boolean().optional() }), req.body, req);
    const next = { label: body.label !== undefined ? body.label || 'Area Terbatas' : row.label, enabled: body.enabled !== undefined ? (body.enabled ? 1 : 0) : row.enabled };
    run(`UPDATE files_privacy_dirs SET label = ?, enabled = ?, updated_at = datetime('now') WHERE id = ?`, next.label, next.enabled, row.id);
    await applyAccountWeb(account, () => {
      run('UPDATE files_privacy_dirs SET label = ?, enabled = ? WHERE id = ?', row.label, row.enabled, row.id);
    });
    audit(req, 'files.privacy_update', { accountId: account.id, target: row.path, details: { enabled: !!next.enabled, label: next.label } });
    return privView(loadPriv(account, row.id), account);
  });

  app.delete(`${priv}/:id`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'directory_privacy', write: true });
    const row = loadPriv(account, parse(pPriv.passthrough(), req.params, req).id);
    const users = all<any>('SELECT * FROM files_privacy_users WHERE dir_id = ?', row.id);
    run('DELETE FROM files_privacy_dirs WHERE id = ?', row.id);
    await applyAccountWeb(account, () =>
      tx(() => {
        run('INSERT INTO files_privacy_dirs (id, account_id, path, label, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', row.id, row.account_id, row.path, row.label, row.enabled, row.created_at, row.updated_at);
        for (const u of users) run('INSERT INTO files_privacy_users (id, dir_id, username, password_hash, created_at) VALUES (?, ?, ?, ?, ?)', u.id, u.dir_id, u.username, u.password_hash, u.created_at);
      }),
    );
    await removeHtpasswd(account, row.id);
    audit(req, 'files.privacy_delete', { accountId: account.id, target: row.path });
    return { ok: true };
  });

  app.post(`${priv}/:id/users`, async (req, reply) => {
    const account = loadAccount(req, idParam(req), { feature: 'directory_privacy', write: true });
    const row = loadPriv(account, parse(pPriv.passthrough(), req.params, req).id);
    const body = parse(z.object({ username: zPrivUser, password: zPassword }), req.body, req);
    if (get('SELECT 1 FROM files_privacy_users WHERE dir_id = ? AND username = ? COLLATE NOCASE', row.id, body.username)) {
      throw httpError.conflict({ id: `Pengguna "${body.username}" sudah ada di folder ini.`, en: `The user "${body.username}" already exists for this folder.` });
    }
    const count = Number(get<{ c: number }>('SELECT COUNT(*) c FROM files_privacy_users WHERE dir_id = ?', row.id)?.c ?? 0);
    if (count >= 50) throw httpError.limit({ id: 'Maksimal 50 pengguna per folder terproteksi.', en: 'At most 50 users per protected folder.' });
    const uid = insert('files_privacy_users', { dir_id: row.id, username: body.username, password_hash: apr1(body.password) });
    try {
      await writeHtpasswd(account, row.id);
      await applyAccountWeb(account);
    } catch (err) {
      run('DELETE FROM files_privacy_users WHERE id = ?', uid);
      await writeHtpasswd(account, row.id).catch(() => {});
      await applyAccountWeb(account).catch(() => {});
      throw err;
    }
    audit(req, 'files.privacy_user_add', { accountId: account.id, target: row.path, details: { username: body.username } });
    reply.code(201);
    return privView(loadPriv(account, row.id), account);
  });

  app.patch(`${priv}/:id/users/:userId`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'directory_privacy', write: true });
    const row = loadPriv(account, parse(pPriv.passthrough(), req.params, req).id);
    const user = get<any>('SELECT * FROM files_privacy_users WHERE id = ? AND dir_id = ?', parse(pPrivUser.passthrough(), req.params, req).userId, row.id);
    if (!user) throw httpError.notFound({ id: 'Pengguna tidak ditemukan.', en: 'User not found.' });
    const body = parse(z.object({ password: zPassword }), req.body, req);
    run('UPDATE files_privacy_users SET password_hash = ? WHERE id = ?', apr1(body.password), user.id);
    await writeHtpasswd(account, row.id);
    audit(req, 'files.privacy_user_password', { accountId: account.id, target: row.path, details: { username: user.username } });
    return privView(loadPriv(account, row.id), account);
  });

  app.delete(`${priv}/:id/users/:userId`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'directory_privacy', write: true });
    const row = loadPriv(account, parse(pPriv.passthrough(), req.params, req).id);
    const user = get<any>('SELECT * FROM files_privacy_users WHERE id = ? AND dir_id = ?', parse(pPrivUser.passthrough(), req.params, req).userId, row.id);
    if (!user) throw httpError.notFound({ id: 'Pengguna tidak ditemukan.', en: 'User not found.' });
    run('DELETE FROM files_privacy_users WHERE id = ?', user.id);
    await writeHtpasswd(account, row.id);
    await applyAccountWeb(account);
    audit(req, 'files.privacy_user_delete', { accountId: account.id, target: row.path, details: { username: user.username } });
    return privView(loadPriv(account, row.id), account);
  });

  // ------------------------------------------------------------------ directory indexes
  const idx = '/accounts/:accountId/indexes';

  app.get(idx, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'indexes' });
    const rows = all<{ id: number; path: string; mode: 'on' | 'off'; updated_at: string }>('SELECT id, path, mode, updated_at FROM files_indexes WHERE account_id = ? ORDER BY path', account.id);
    return {
      default_mode: 'off',
      items: rows.map((r) => ({ ...r, locations: webLocations(account, r.path) })),
      docroots: siteDomains(account).map((d) => ({ domain: d.name, path: docrootRel(account, d) })),
      total: rows.length,
    };
  });

  app.get(`${idx}/effective`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'indexes' });
    const rel = cleanRel(parse(z.object({ path: zQueryPath }), req.query, req).path);
    const rules = all<{ path: string; mode: 'on' | 'off' }>('SELECT path, mode FROM files_indexes WHERE account_id = ?', account.id);
    let best: { path: string; mode: 'on' | 'off' } | null = null;
    for (const r of rules) if ((rel === r.path || rel.startsWith(`${r.path}/`)) && (!best || r.path.length > best.path.length)) best = r;
    return { path: rel, mode: best?.mode ?? 'off', inherited_from: best && best.path !== rel ? best.path : null, explicit: best?.path === rel };
  });

  app.put(idx, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'indexes', write: true });
    const body = parse(z.object({ path: pathStr, mode: z.enum(['on', 'off', 'default']) }), req.body, req);
    const rel = await checkWebDir(account, body.path);
    const prev = get<{ mode: 'on' | 'off' }>('SELECT mode FROM files_indexes WHERE account_id = ? AND path = ?', account.id, rel);
    const revert = () => {
      if (prev) run('INSERT INTO files_indexes (account_id, path, mode) VALUES (?, ?, ?) ON CONFLICT(account_id, path) DO UPDATE SET mode = excluded.mode', account.id, rel, prev.mode);
      else run('DELETE FROM files_indexes WHERE account_id = ? AND path = ?', account.id, rel);
    };
    if (body.mode === 'default') run('DELETE FROM files_indexes WHERE account_id = ? AND path = ?', account.id, rel);
    else run(`INSERT INTO files_indexes (account_id, path, mode) VALUES (?, ?, ?) ON CONFLICT(account_id, path) DO UPDATE SET mode = excluded.mode, updated_at = datetime('now')`, account.id, rel, body.mode);
    await applyAccountWeb(account, revert);
    audit(req, 'files.indexes_set', { accountId: account.id, target: rel, details: { mode: body.mode } });
    return { path: rel, mode: body.mode === 'default' ? 'off' : body.mode, explicit: body.mode !== 'default', locations: webLocations(account, rel) };
  });

  // ------------------------------------------------------------------ hotlink protection
  const hot = '/accounts/:accountId/hotlink';

  app.get(hot, async (req) => hotlinkView(loadAccount(req, idParam(req), { feature: 'hotlink' })));

  app.put(hot, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'hotlink', write: true });
    const body = parse(
      z.object({
        enabled: z.boolean(),
        allowed_urls: z.array(z.string().max(253)).max(100).default([]),
        extensions: z.array(z.string().max(12)).max(40).default([]),
        allow_direct: z.boolean().default(true),
        redirect_url: z.string().max(500).nullable().optional(),
      }),
      req.body,
      req,
    );
    const hosts: string[] = [];
    for (const raw of body.allowed_urls) {
      if (!raw.trim()) continue;
      const h = validHost(raw);
      if (!h) throw httpError.badRequest({ id: `"${raw}" bukan nama domain yang valid.`, en: `"${raw}" is not a valid domain name.` });
      if (!hosts.includes(h)) hosts.push(h);
    }
    const exts: string[] = [];
    for (const raw of body.extensions) {
      const e = raw.trim().toLowerCase().replace(/^\./, '');
      if (!e) continue;
      if (!/^[a-z0-9]{1,10}$/.test(e)) throw httpError.badRequest({ id: `Ekstensi "${raw}" tidak valid.`, en: `Extension "${raw}" is not valid.` });
      if (FORBIDDEN_EXTENSIONS.has(e)) {
        throw httpError.badRequest({ id: `Ekstensi .${e} tidak boleh diproteksi karena file tersebut dijalankan oleh server, bukan ditampilkan.`, en: `The .${e} extension cannot be protected because the server executes those files instead of serving them.` });
      }
      if (!exts.includes(e)) exts.push(e);
    }
    const finalExts = exts.length ? exts : DEFAULT_HOTLINK_EXTENSIONS;
    const redirect = body.redirect_url ? validRedirect(body.redirect_url) : null;
    const prev = get<any>('SELECT * FROM files_hotlink WHERE account_id = ?', account.id);
    run(
      `INSERT INTO files_hotlink (account_id, enabled, allowed_urls, extensions, allow_direct, redirect_url, updated_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(account_id) DO UPDATE SET enabled = excluded.enabled, allowed_urls = excluded.allowed_urls, extensions = excluded.extensions,
         allow_direct = excluded.allow_direct, redirect_url = excluded.redirect_url, updated_at = excluded.updated_at`,
      account.id, body.enabled ? 1 : 0, JSON.stringify(hosts), JSON.stringify(finalExts), body.allow_direct ? 1 : 0, redirect,
    );
    await applyAccountWeb(account, () => {
      if (prev) run('UPDATE files_hotlink SET enabled = ?, allowed_urls = ?, extensions = ?, allow_direct = ?, redirect_url = ? WHERE account_id = ?', prev.enabled, prev.allowed_urls, prev.extensions, prev.allow_direct, prev.redirect_url, account.id);
      else run('DELETE FROM files_hotlink WHERE account_id = ?', account.id);
    });
    audit(req, 'files.hotlink_set', { accountId: account.id, details: { enabled: body.enabled, hosts, extensions: finalExts, redirect } });
    return hotlinkView(account);
  });

  // ------------------------------------------------------------------ error pages
  const ep = '/accounts/:accountId/error-pages';

  app.get(ep, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'error_pages' });
    const custom = all<{ domain_id: number; code: number; updated_at: string }>('SELECT domain_id, code, updated_at FROM files_error_pages WHERE account_id = ?', account.id);
    return {
      codes: ERROR_CODES.map((code) => ({ code, title: { id: DEFAULT_ERROR_TITLES[code].id, en: DEFAULT_ERROR_TITLES[code].en } })),
      domains: siteDomains(account).map((d) => ({
        domain_id: d.id,
        domain: d.name,
        pages: ERROR_CODES.map((code) => {
          const c = custom.find((x) => x.domain_id === d.id && x.code === code);
          return { code, custom: !!c, updated_at: c?.updated_at ?? null };
        }),
      })),
    };
  });

  app.get(`${ep}/:domainId/:code`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'error_pages' });
    const pp = parse(pPage.passthrough(), req.params, req);
    const d = siteDomain(account, pp.domainId);
    const code = codeParam(pp.code);
    const row = get<{ content: string; updated_at: string }>('SELECT content, updated_at FROM files_error_pages WHERE domain_id = ? AND code = ?', d.id, code);
    return { domain_id: d.id, domain: d.name, code, custom: !!row, content: row?.content ?? defaultErrorPage(code, d.name), default_content: defaultErrorPage(code, d.name), updated_at: row?.updated_at ?? null };
  });

  app.put(`${ep}/:domainId/:code`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'error_pages', write: true });
    const pp = parse(pPage.passthrough(), req.params, req);
    const d = siteDomain(account, pp.domainId);
    const code = codeParam(pp.code);
    const body = parse(z.object({ content: z.string().min(1, 'Isi halaman tidak boleh kosong. / Page content cannot be empty.').max(100_000) }), req.body, req);
    if (body.content.includes('\0')) throw httpError.badRequest({ id: 'Isi halaman tidak valid.', en: 'Invalid page content.' });
    const prev = get<{ content: string }>('SELECT content FROM files_error_pages WHERE domain_id = ? AND code = ?', d.id, code);
    run(
      `INSERT INTO files_error_pages (account_id, domain_id, code, content) VALUES (?, ?, ?, ?)
       ON CONFLICT(domain_id, code) DO UPDATE SET content = excluded.content, updated_at = datetime('now')`,
      account.id, d.id, code, body.content,
    );
    const revert = async () => {
      if (prev) {
        run('UPDATE files_error_pages SET content = ? WHERE domain_id = ? AND code = ?', prev.content, d.id, code);
        await writeErrorPage(account, d.id, code, prev.content);
      } else {
        run('DELETE FROM files_error_pages WHERE domain_id = ? AND code = ?', d.id, code);
        await removeErrorPage(account, d.id, code);
      }
    };
    await writeErrorPage(account, d.id, code, body.content);
    await applySiteWeb(d.id, revert).catch(async (err) => {
      await revert().catch(() => {});
      throw err;
    });
    audit(req, 'files.error_page_set', { accountId: account.id, target: `${d.name}:${code}` });
    return { domain_id: d.id, domain: d.name, code, custom: true, content: body.content };
  });

  app.delete(`${ep}/:domainId/:code`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'error_pages', write: true });
    const pp = parse(pPage.passthrough(), req.params, req);
    const d = siteDomain(account, pp.domainId);
    const code = codeParam(pp.code);
    const prev = get<{ content: string }>('SELECT content FROM files_error_pages WHERE domain_id = ? AND code = ?', d.id, code);
    if (!prev) return { ok: true };
    run('DELETE FROM files_error_pages WHERE domain_id = ? AND code = ?', d.id, code);
    await applySiteWeb(d.id, () => {
      run('INSERT INTO files_error_pages (account_id, domain_id, code, content) VALUES (?, ?, ?, ?)', account.id, d.id, code, prev.content);
    });
    await removeErrorPage(account, d.id, code);
    audit(req, 'files.error_page_reset', { accountId: account.id, target: `${d.name}:${code}` });
    return { ok: true };
  });
}
