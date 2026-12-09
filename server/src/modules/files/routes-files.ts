/** File manager, trash and disk usage routes. */
import { constants as fsConstants } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { loadAccount, requireUser } from '../../core/auth.ts';
import { all, get, paginate } from '../../core/db.ts';
import { accountLimits } from '../../core/features.ts';
import { HttpError, httpError, likeTerm, parse } from '../../core/http.ts';
import { enqueue, getJob, serializeJob } from '../../core/jobs.ts';
import type { AccountRow } from '../../core/types.ts';
import { zBool } from '../../core/validators.ts';
import { defaultArchiveName, type ArchiveFormat } from './archive.ts';
import {
  assertNotSiteRoot, chmodItems, copyItems, EDIT_MAX_BYTES, findConflicts, largestItems, listDirectory, makeDirectory, moveItems, moveToTrash,
  planTransfers, purgeTrashRow, readText, removeItem, renameItem, restoreFromTrash, searchNames, statEntry, SYNC_COPY_LIMIT_BYTES, treeChildren,
  treeSize, usageOf, writeFileAtomic, type Entry, type TrashRow,
} from './fsops.ts';
import { inlineMime, mimeOf } from './mime.ts';
import { basename, cleanName, cleanRel, dirname, join, openChecked, resolvePath, zFlag, zPageNo, zPerPage, zQueryPath } from './paths.ts';

const idParam = (req: any) => (req.params as any).accountId;
const flag = (v: unknown) => v === true || v === '1' || v === 'true' || v === 1;

const qList = z.object({
  path: zQueryPath, hidden: zFlag, search: z.string().max(255).optional(), sort: z.enum(['name', 'size', 'mtime', 'type']).optional(),
  order: z.enum(['asc', 'desc']).optional(), page: zPageNo, perPage: zPerPage(1000),
});
const qPath = z.object({ path: zQueryPath, hidden: zFlag });
const qSearch = z.object({ path: zQueryPath, q: z.string().max(255).default(''), hidden: zFlag, limit: zPerPage(500) });
const qDownload = z.object({ path: zQueryPath, inline: zFlag });
const qTrash = z.object({ search: z.string().max(255).optional(), page: zPageNo, perPage: zPerPage(200) });
const qUpload = z.object({ path: zQueryPath, overwrite: zFlag });
const qLargest = z.object({ limit: zPerPage(100) });

const pathStr = z.string().max(4096);
const pathList = z.array(pathStr).min(1, 'Pilih minimal satu item. / Select at least one item.').max(500);

export function jobReply(reply: FastifyReply, id: number) {
  reply.code(202);
  return { job: serializeJob(getJob(id) as any) };
}

function asciiName(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
}

function disposition(kind: 'attachment' | 'inline', name: string): string {
  return `${kind}; filename="${asciiName(name)}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()]/g, escape)}`;
}

function sortEntries(items: Entry[], sort: string, order: 'asc' | 'desc'): Entry[] {
  const dir = order === 'desc' ? -1 : 1;
  const cmpName = (a: Entry, b: Entry) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  const key: Record<string, (a: Entry, b: Entry) => number> = {
    name: cmpName,
    size: (a, b) => a.size - b.size || cmpName(a, b),
    mtime: (a, b) => a.mtime_ms - b.mtime_ms || cmpName(a, b),
    type: (a, b) => a.kind.localeCompare(b.kind) || cmpName(a, b),
  };
  const fn = key[sort] ?? cmpName;
  // folders always first
  return [...items].sort((a, b) => {
    const da = a.type === 'dir' ? 0 : 1;
    const db = b.type === 'dir' ? 0 : 1;
    return da - db || dir * fn(a, b);
  });
}

function breadcrumbs(rel: string) {
  const out = [{ name: 'Beranda', path: '' }];
  let cur = '';
  for (const seg of rel.split('/').filter(Boolean)) {
    cur = join(cur, seg);
    out.push({ name: seg, path: cur });
  }
  return out;
}

function uploadRel(dirRel: string, filename: string): string {
  const parts = filename.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');
  if (!parts.length) throw httpError.badRequest({ id: 'Nama file kosong.', en: 'Empty file name.' });
  for (const p of parts) cleanName(p);
  return join(dirRel, parts.join('/'));
}

async function transferJobNeeded(account: AccountRow, paths: string[]): Promise<boolean> {
  let total = 0;
  for (const p of paths) {
    const r = await resolvePath(account, p, { followLast: false, mustExist: true });
    total += (await treeSize(r.machine, 20_000)).bytes;
    if (total > SYNC_COPY_LIMIT_BYTES) return true;
  }
  return false;
}

export function registerFileRoutes(app: FastifyInstance) {
  const base = '/accounts/:accountId/files';

  // ------------------------------------------------------------ browsing
  app.get(`${base}/list`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager' });
    const q = parse(qList, req.query, req);
    const { dir, entries } = await listDirectory(account, cleanRel(q.path), q.hidden);
    let items = entries;
    const search = (q.search ?? '').trim().toLowerCase();
    if (search) items = items.filter((e) => e.name.toLowerCase().includes(search));
    items = sortEntries(items, q.sort ?? 'name', q.order === 'desc' ? 'desc' : 'asc');
    const perPage = q.perPage ?? 200;
    const total = items.length;
    const pages = Math.max(1, Math.ceil(total / perPage));
    const page = Math.min(pages, q.page ?? 1);
    return {
      path: dir.rel,
      parent: dir.rel ? dirname(dir.rel) : null,
      breadcrumbs: breadcrumbs(dir.rel),
      items: items.slice((page - 1) * perPage, page * perPage),
      total,
      page,
      perPage,
      pages,
      folders: items.filter((e) => e.type === 'dir').length,
      files: items.filter((e) => e.type !== 'dir').length,
    };
  });

  app.get(`${base}/tree`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager' });
    const q = parse(qPath, req.query, req);
    return treeChildren(account, cleanRel(q.path), q.hidden);
  });

  app.get(`${base}/stat`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager' });
    return statEntry(account, cleanRel(parse(qPath, req.query, req).path));
  });

  app.get(`${base}/search`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager' });
    const q = parse(qSearch, req.query, req);
    return searchNames(account, cleanRel(q.path), q.q, { hidden: q.hidden, limit: q.limit ?? 200 });
  });

  // ------------------------------------------------------------ text editing
  app.get(`${base}/content`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager' });
    return readText(account, cleanRel(parse(qPath, req.query, req).path));
  });

  app.put(`${base}/content`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager', write: true });
    const body = parse(
      z.object({ path: pathStr, content: z.string(), expected_mtime_ms: z.number().int().optional(), create: z.boolean().optional() }),
      req.body, req,
    );
    if (Buffer.byteLength(body.content) > EDIT_MAX_BYTES) {
      throw httpError.badRequest({ id: `Isi file terlalu besar (maks. ${EDIT_MAX_BYTES / 1024 / 1024} MB).`, en: `The content is too large (max ${EDIT_MAX_BYTES / 1024 / 1024} MB).` });
    }
    if (body.content.includes('\0')) throw httpError.badRequest({ id: 'Isi file mengandung karakter NUL.', en: 'The content contains NUL characters.' });
    const target = await resolvePath(account, body.path, { followLast: true });
    if (target.stat) {
      if (!target.stat.isFile()) throw httpError.badRequest({ id: 'Jalur ini bukan file biasa.', en: 'This path is not a regular file.' });
      if (body.expected_mtime_ms !== undefined && Math.floor(target.stat.mtimeMs) !== body.expected_mtime_ms) {
        throw httpError.conflict({
          id: 'File ini sudah berubah sejak Anda membukanya (mungkin diedit dari tempat lain). Muat ulang untuk melihat versi terbaru.',
          en: 'This file changed since you opened it (maybe edited elsewhere). Reload to see the latest version.',
        });
      }
    } else if (!body.create) {
      throw httpError.notFound({ id: 'File tidak ditemukan.', en: 'File not found.' });
    }
    const res = await writeFileAtomic(account, target.rel, body.content, { followLast: true, ensureParents: !!body.create });
    audit(req, 'files.edit', { accountId: account.id, target: res.rel, details: { size: res.size, created: res.created } });
    return { ok: true, path: res.rel, size: res.size, mtime_ms: res.mtime_ms, created: res.created };
  });

  app.post(`${base}/create`, async (req, reply) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager', write: true });
    const body = parse(z.object({ path: pathStr, content: z.string().max(EDIT_MAX_BYTES).optional() }), req.body, req);
    const res = await writeFileAtomic(account, cleanRel(body.path), body.content ?? '', { overwrite: false });
    audit(req, 'files.create', { accountId: account.id, target: res.rel });
    reply.code(201);
    return statEntry(account, res.rel);
  });

  app.post(`${base}/mkdir`, async (req, reply) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager', write: true });
    const body = parse(z.object({ path: pathStr }), req.body, req);
    const entry = await makeDirectory(account, cleanRel(body.path));
    audit(req, 'files.mkdir', { accountId: account.id, target: entry.path });
    reply.code(201);
    return entry;
  });

  // ------------------------------------------------------------ upload / download
  app.post(`${base}/upload`, async (req, reply) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager', write: true });
    if (!req.isMultipart()) throw httpError.badRequest({ id: 'Permintaan harus berupa multipart/form-data.', en: 'The request must be multipart/form-data.' });
    const q = parse(qUpload, req.query, req);
    let dirRel = cleanRel(q.path);
    let overwrite = q.overwrite;
    const uploaded: { name: string; path: string; size: number }[] = [];
    const skipped: { name: string; reason: string }[] = [];
    let fileCount = 0;
    for await (const part of req.parts({ preservePath: true } as any)) { // keep "dir/name" so folder uploads land in sub-folders (uploadRel sanitises every segment)
      if (part.type === 'field') {
        if (fileCount === 0 && part.fieldname === 'path') dirRel = cleanRel(String(part.value ?? ''));
        if (fileCount === 0 && part.fieldname === 'overwrite') overwrite = flag(String(part.value ?? ''));
        continue;
      }
      fileCount++;
      const filename = part.filename || '';
      try {
        const rel = uploadRel(dirRel, filename);
        const res = await writeFileAtomic(account, rel, part.file, { overwrite, ensureParents: true });
        uploaded.push({ name: filename, path: res.rel, size: res.size });
      } catch (err: any) {
        part.file.resume();
        if (err?.code === 'FST_REQ_FILE_TOO_LARGE') {
          skipped.push({ name: filename, reason: 'Ukuran file melebihi batas unggahan 1 GB. / The file exceeds the 1 GB upload limit.' });
        } else if (err instanceof HttpError && err.status === 409) {
          skipped.push({ name: filename, reason: 'Sudah ada. / Already exists.' });
        } else if (err instanceof HttpError && err.code === 'limit_reached') {
          throw err;
        } else if (err instanceof HttpError) {
          skipped.push({ name: filename, reason: err.message });
        } else {
          throw err;
        }
      }
    }
    if (fileCount === 0) throw httpError.badRequest({ id: 'Tidak ada file yang diunggah.', en: 'No files were uploaded.' });
    if (!uploaded.length) {
      throw httpError.conflict(
        { id: 'Tidak ada file yang terunggah (nama sudah ada atau tidak valid). Aktifkan "timpa" untuk mengganti file lama.', en: 'No file was uploaded (names exist or are invalid). Enable "overwrite" to replace old files.' },
        { skipped },
      );
    }
    audit(req, 'files.upload', { accountId: account.id, target: dirRel || '/', details: { count: uploaded.length, bytes: uploaded.reduce((a, b) => a + b.size, 0), skipped: skipped.length } });
    reply.code(201);
    return { uploaded, skipped };
  });

  app.get(`${base}/download`, async (req, reply) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager' });
    const q = parse(qDownload, req.query, req);
    const r = await resolvePath(account, cleanRel(q.path), { mustExist: true, type: 'file' });
    const st = r.stat!;
    const name = basename(r.rel);
    const inline = q.inline ? inlineMime(name) : null;
    reply.header('x-content-type-options', 'nosniff');
    reply.header('accept-ranges', 'bytes');
    reply.header('content-type', inline ?? mimeOf(name));
    reply.header('content-disposition', disposition(inline ? 'inline' : 'attachment', name));
    if (inline) reply.header('content-security-policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src 'self'");
    let start = 0;
    let end = st.size - 1;
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (range && st.size > 0) {
      if (range[1] === '' && range[2] !== '') {
        start = Math.max(0, st.size - Number(range[2]));
      } else {
        start = Number(range[1]);
        if (range[2] !== '') end = Math.min(end, Number(range[2]));
      }
      if (start > end || start >= st.size) {
        reply.code(416).header('content-range', `bytes */${st.size}`);
        return reply.send();
      }
      reply.code(206).header('content-range', `bytes ${start}-${end}/${st.size}`);
    }
    reply.header('content-length', st.size === 0 ? 0 : end - start + 1);
    if (st.size === 0) return reply.send('');
    // O_NOFOLLOW + inode check: a symlink swapped in after the path was validated can not turn the download into an arbitrary root read
    const fh = await openChecked(r.machine, fsConstants.O_RDONLY, r.stat);
    return reply.send(fh.createReadStream({ start, end }));
  });

  // ------------------------------------------------------------ rename / copy / move / delete
  app.post(`${base}/rename`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager', write: true });
    const body = parse(z.object({ path: pathStr, new_name: z.string().min(1).max(255), overwrite: z.boolean().optional() }), req.body, req);
    const from = cleanRel(body.path);
    const entry = await renameItem(account, from, body.new_name, body.overwrite);
    audit(req, 'files.rename', { accountId: account.id, target: from, details: { to: entry.path } });
    return entry;
  });

  app.post(`${base}/move`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager', write: true });
    const body = parse(z.object({ paths: pathList, destination: pathStr, overwrite: z.boolean().optional() }), req.body, req);
    const { plan } = await planTransfers(account, body.paths.map(cleanRel), cleanRel(body.destination));
    const conflicts = await findConflicts(account, plan);
    if (conflicts.length && !body.overwrite) {
      throw httpError.conflict({ id: `${conflicts.length} item sudah ada di folder tujuan.`, en: `${conflicts.length} item(s) already exist in the destination.` }, { conflicts });
    }
    await moveItems(account, plan, !!body.overwrite);
    audit(req, 'files.move', { accountId: account.id, target: cleanRel(body.destination) || '/', details: { count: plan.length, paths: plan.map((p) => p.from).slice(0, 20) } });
    return { ok: true, moved: plan };
  });

  app.post(`${base}/copy`, async (req, reply) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager', write: true });
    const user = requireUser(req);
    const body = parse(z.object({ paths: pathList, destination: pathStr, overwrite: z.boolean().optional(), background: z.boolean().optional() }), req.body, req);
    const { plan } = await planTransfers(account, body.paths.map(cleanRel), cleanRel(body.destination));
    const conflicts = await findConflicts(account, plan);
    if (conflicts.length && !body.overwrite) {
      throw httpError.conflict({ id: `${conflicts.length} item sudah ada di folder tujuan.`, en: `${conflicts.length} item(s) already exist in the destination.` }, { conflicts });
    }
    audit(req, 'files.copy', { accountId: account.id, target: cleanRel(body.destination) || '/', details: { count: plan.length, paths: plan.map((p) => p.from).slice(0, 20) } });
    if (body.background || (await transferJobNeeded(account, plan.map((p) => p.from)))) {
      const id = enqueue('files.copy', { accountId: account.id, plan, overwrite: !!body.overwrite }, { title: `Salin ${plan.length} item`, accountId: account.id, userId: user.id });
      return jobReply(reply, id);
    }
    const stats = await copyItems(account, plan, !!body.overwrite);
    return { ok: true, copied: plan, ...stats };
  });

  app.post(`${base}/delete`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager', write: true });
    const user = requireUser(req);
    const body = parse(z.object({ paths: pathList, permanent: z.boolean().optional() }), req.body, req);
    const done: { path: string; trash_id?: number }[] = [];
    const failed: { path: string; error: string }[] = [];
    let firstError: unknown = null;
    for (const raw of new Set(body.paths.map(cleanRel))) {
      try {
        if (body.permanent) {
          await removeItem(account, raw);
          done.push({ path: raw });
        } else {
          const row = await moveToTrash(account, raw, user.id);
          done.push({ path: raw, trash_id: row.id });
        }
      } catch (err) {
        firstError ??= err;
        failed.push({ path: raw, error: err instanceof HttpError ? err.message : String(err) });
      }
    }
    if (!done.length && firstError) throw firstError;
    audit(req, body.permanent ? 'files.delete_permanent' : 'files.delete', { accountId: account.id, target: done[0]?.path ?? null, details: { count: done.length, paths: done.map((d) => d.path).slice(0, 20), failed: failed.length } });
    return { ok: true, deleted: done, failed, permanent: !!body.permanent };
  });

  app.post(`${base}/chmod`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager', write: true });
    const body = parse(
      z.object({
        paths: pathList,
        mode: z.string().regex(/^[0-7]{3,4}$/, 'Gunakan angka oktal, mis. 755 atau 0644. / Use an octal number, e.g. 755 or 0644.'),
        recursive: z.boolean().optional(),
        apply_to: z.enum(['all', 'files', 'dirs']).optional(),
      }),
      req.body, req,
    );
    const mode = parseInt(body.mode, 8);
    if (mode > 0o777) throw httpError.badRequest({ id: 'Bit khusus (setuid, setgid, sticky) tidak diizinkan.', en: 'Special bits (setuid, setgid, sticky) are not allowed.' });
    const changed = await chmodItems(account, body.paths.map(cleanRel), mode, { recursive: !!body.recursive, applyTo: body.apply_to ?? 'all' });
    audit(req, 'files.chmod', { accountId: account.id, target: cleanRel(body.paths[0]), details: { mode: body.mode, count: changed, recursive: !!body.recursive } });
    return { ok: true, changed, mode: mode.toString(8).padStart(4, '0') };
  });

  // ------------------------------------------------------------ archives (jobs)
  app.post(`${base}/compress`, async (req, reply) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager', write: true });
    const user = requireUser(req);
    const body = parse(
      z.object({ paths: pathList, destination: pathStr.optional(), format: z.enum(['zip', 'tar.gz']).default('zip'), overwrite: z.boolean().optional() }),
      req.body, req,
    );
    const paths = body.paths.map(cleanRel);
    for (const p of paths) await resolvePath(account, p, { followLast: false, mustExist: true });
    const dest = body.destination ? cleanRel(body.destination) : join(dirname(paths[0]), defaultArchiveName(paths, body.format));
    if (paths.some((p) => dest === p || dest.startsWith(`${p}/`))) {
      throw httpError.badRequest({ id: 'Arsip tidak boleh disimpan di dalam folder yang sedang dikompres.', en: 'The archive cannot be saved inside a folder that is being compressed.' });
    }
    const id = enqueue('files.compress', { accountId: account.id, paths, destination: dest, format: body.format satisfies ArchiveFormat, overwrite: !!body.overwrite }, { title: `Kompres ke ${basename(dest)}`, accountId: account.id, userId: user.id });
    audit(req, 'files.compress', { accountId: account.id, target: dest, details: { count: paths.length, format: body.format } });
    return jobReply(reply, id);
  });

  app.post(`${base}/extract`, async (req, reply) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager', write: true });
    const user = requireUser(req);
    const body = parse(z.object({ path: pathStr, destination: pathStr.optional(), overwrite: z.boolean().optional() }), req.body, req);
    const arc = await resolvePath(account, cleanRel(body.path), { mustExist: true, type: 'file' });
    const id = enqueue('files.extract', { accountId: account.id, path: arc.rel, destination: body.destination === undefined ? undefined : cleanRel(body.destination), overwrite: !!body.overwrite }, { title: `Ekstrak ${basename(arc.rel)}`, accountId: account.id, userId: user.id });
    audit(req, 'files.extract', { accountId: account.id, target: arc.rel, details: { destination: body.destination ?? dirname(arc.rel) } });
    return jobReply(reply, id);
  });

  // ------------------------------------------------------------ trash
  app.get(`${base}/trash`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager' });
    const q = parse(qTrash, req.query, req);
    const where = ['account_id = ?'];
    const params: (string | number)[] = [account.id];
    if (q.search) {
      where.push(`(name LIKE ? ESCAPE '\\' OR original_path LIKE ? ESCAPE '\\')`);
      params.push(likeTerm(q.search), likeTerm(q.search));
    }
    const res = paginate<TrashRow>(`SELECT * FROM files_trash WHERE ${where.join(' AND ')}`, params, {
      page: q.page ?? 1, perPage: q.perPage ?? 50, orderBy: 'deleted_at DESC, id DESC',
    });
    const totalSize = Number(get<{ s: number }>('SELECT COALESCE(SUM(size), 0) s FROM files_trash WHERE account_id = ?', account.id)?.s ?? 0);
    return {
      ...res,
      items: res.items.map((r) => ({ id: r.id, name: r.name, original_path: r.original_path, is_dir: !!r.is_dir, size: r.size, deleted_at: r.deleted_at })),
      total_size: totalSize,
      retention_days: 30,
    };
  });

  app.post(`${base}/trash/restore`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager', write: true });
    const body = parse(z.object({ ids: z.array(z.number().int().positive()).min(1).max(500), overwrite: z.boolean().optional(), restore_to: pathStr.optional() }), req.body, req);
    const restored: { id: number; path: string }[] = [];
    for (const id of body.ids) {
      const row = get<TrashRow>('SELECT * FROM files_trash WHERE id = ? AND account_id = ?', id, account.id);
      if (!row) throw httpError.notFound({ id: 'Item sampah tidak ditemukan.', en: 'Trash item not found.' });
      const restoreTo = body.restore_to !== undefined ? cleanRel(body.restore_to) : undefined;
      restored.push({ id, path: await restoreFromTrash(account, row, { overwrite: !!body.overwrite, restoreTo }) });
    }
    audit(req, 'files.trash_restore', { accountId: account.id, target: restored[0]?.path ?? null, details: { count: restored.length } });
    return { ok: true, restored };
  });

  app.post(`${base}/trash/empty`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'file_manager', write: true });
    const body = parse(z.object({ ids: z.array(z.number().int().positive()).max(5000).optional() }), req.body ?? {}, req);
    const rows = body.ids?.length
      ? all<TrashRow>(`SELECT * FROM files_trash WHERE account_id = ? AND id IN (${body.ids.map(() => '?').join(',')})`, account.id, ...body.ids)
      : all<TrashRow>('SELECT * FROM files_trash WHERE account_id = ?', account.id);
    let freed = 0;
    for (const row of rows) {
      await purgeTrashRow(account, row);
      freed += row.size;
    }
    audit(req, 'files.trash_empty', { accountId: account.id, details: { count: rows.length, bytes: freed } });
    return { ok: true, purged: rows.length, freed_bytes: freed };
  });

  // ------------------------------------------------------------ disk usage
  app.get(`${base}/disk-usage`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'disk_usage' });
    const q = parse(qPath, req.query, req);
    const usage = await usageOf(account, cleanRel(q.path));
    const limits = accountLimits(account);
    const row = get<{ disk_used_mb: number; inodes_used: number; usage_updated_at: string | null }>('SELECT disk_used_mb, inodes_used, usage_updated_at FROM accounts WHERE id = ?', account.id);
    return {
      ...usage,
      account: { limit_mb: limits.disk_mb, used_mb: row?.disk_used_mb ?? 0, inodes_limit: limits.inodes, inodes_used: row?.inodes_used ?? 0, updated_at: row?.usage_updated_at ?? null },
    };
  });

  app.get(`${base}/disk-usage/largest`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'disk_usage' });
    return largestItems(account, parse(qLargest, req.query, req).limit ?? 20);
  });
}

// helpers re-exported for jobs
export { assertNotSiteRoot, pipeline, zBool };
