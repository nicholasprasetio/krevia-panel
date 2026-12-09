/**
 * Branding / white-label: texts, colour, logo and favicon.
 *   GET    /api/admin/settings/branding            super admin
 *   PUT    /api/admin/settings/branding
 *   POST   /api/admin/settings/branding/logo       multipart (field "file")
 *   POST   /api/admin/settings/branding/favicon    multipart (field "file")
 *   DELETE /api/admin/settings/branding/logo|favicon
 *   GET    /api/branding/logo|favicon              public, strict content types
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { requireRole } from '../../core/auth.ts';
import { config } from '../../config.ts';
import { httpError, parse } from '../../core/http.ts';
import { getSetting, patchSetting, type BrandingSettings } from '../../core/settings.ts';
import { zEmail } from '../../core/validators.ts';
import { m, tr, zText } from './common.ts';
import { MAX_SVG_BYTES, sanitizeSvg } from './svg.ts';

export type BrandingFull = BrandingSettings & { login_message?: string };
type Kind = 'logo' | 'favicon';
type Ext = 'png' | 'jpg' | 'webp' | 'ico' | 'svg';

const MIME: Record<Ext, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', ico: 'image/x-icon', svg: 'image/svg+xml' };
const LIMITS: Record<Kind, number> = { logo: 2 * 1024 * 1024, favicon: 512 * 1024 };
const EXTS = Object.keys(MIME) as Ext[];

export const brandingDir = () => join(config.dataDir, 'branding');

/** Detect the real image type from the first bytes (the client's file name / content type is never trusted). */
export function sniffImage(buf: Buffer): Ext | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (buf.length >= 22 && buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0 && buf.readUInt16LE(4) > 0) return 'ico';
  const head = buf.subarray(0, 512).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (head.startsWith('<')) return 'svg';
  return null;
}

async function findFile(kind: Kind): Promise<{ path: string; ext: Ext } | null> {
  let names: string[] = [];
  try {
    names = await readdir(brandingDir());
  } catch {
    return null;
  }
  for (const ext of EXTS) if (names.includes(`${kind}.${ext}`)) return { path: join(brandingDir(), `${kind}.${ext}`), ext };
  return null;
}

async function removeFiles(kind: Kind) {
  for (const ext of EXTS) await rm(join(brandingDir(), `${kind}.${ext}`), { force: true });
}

async function describeFile(kind: Kind) {
  const f = await findFile(kind);
  if (!f) return { set: false, type: null, size: 0, updated_at: null };
  const st = await stat(f.path);
  return { set: true, type: MIME[f.ext], size: st.size, updated_at: st.mtime.toISOString().slice(0, 19).replace('T', ' ') };
}

/** Relative luminance (0 dark .. 1 light) of #rrggbb. */
function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

export const brandingSchema = z
  .object({
    company_name: zText(120, 1),
    panel_name: zText(60, 1),
    short_name: zText(20, 1),
    tagline: zText(160),
    primary_color: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, { message: 'Warna harus berformat #RRGGBB. / Colour must be #RRGGBB.' }).transform((v) => v.toLowerCase()),
    support_email: z.union([z.literal(''), zEmail]),
    support_url: z
      .string()
      .trim()
      .max(300)
      .refine((v) => v === '' || /^https?:\/\/[^\s/$.?#][^\s]*$/i.test(v), { message: 'URL harus diawali http:// atau https://. / URL must start with http:// or https://.' }),
    footer_text: zText(300),
    login_message: zText(500),
  })
  .partial()
  .strict();

export function brandingView() {
  const b = getSetting<BrandingFull>('branding');
  return { ...b, login_message: b.login_message ?? '' };
}

async function saveImage(kind: Kind, buf: Buffer, ext: Ext, body: Buffer | string) {
  await mkdir(brandingDir(), { recursive: true });
  const target = join(brandingDir(), `${kind}.${ext}`);
  const tmp = `${target}.${process.pid}.tmp`;
  await writeFile(tmp, body, { mode: 0o640 });
  await rename(tmp, target);
  for (const other of EXTS) if (other !== ext) await rm(join(brandingDir(), `${kind}.${other}`), { force: true });
  const v = createHash('sha256').update(buf).digest('hex').slice(0, 10);
  patchSetting<BrandingSettings>('branding', { [`${kind}_url`]: `/api/branding/${kind}?v=${v}` } as Partial<BrandingSettings>);
}

export function registerBranding(app: FastifyInstance) {
  const B = '/admin/settings/branding';

  const overview = async () => ({ ...brandingView(), logo: await describeFile('logo'), favicon: await describeFile('favicon') });

  app.get(B, async (req) => {
    requireRole(req, 'super_admin');
    return overview();
  });

  app.put(B, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(brandingSchema, req.body, req);
    const before = brandingView();
    patchSetting('branding', body as Partial<BrandingSettings>);
    const changed = Object.keys(body).filter((k) => (body as any)[k] !== (before as any)[k]);
    audit(req, 'settings.branding.update', { target: 'branding', details: { changed } });
    const result = await overview();
    const warnings: string[] = [];
    // White text needs a contrast of at least 3:1 (WCAG AA for large text / UI): (1.05) / (L + 0.05) >= 3  =>  L <= 0.30.
    if (body.primary_color && luminance(body.primary_color) > 0.3) {
      warnings.push(tr(req, m('Warna utama terlalu terang; teks putih pada tombol akan sulit dibaca.', 'The primary colour is very light; white text on buttons will be hard to read.')));
    }
    return { ...result, warnings };
  });

  for (const kind of ['logo', 'favicon'] as const) {
    app.post(`${B}/${kind}`, { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
      requireRole(req, 'super_admin');
      if (!req.isMultipart()) {
        throw httpError.badRequest(m('Unggah berkas gambar sebagai multipart/form-data (kolom "file").', 'Upload the image as multipart/form-data (field "file").'));
      }
      const part = await req.file({ limits: { fileSize: LIMITS[kind] + 1, files: 1 } });
      if (!part) throw httpError.badRequest(m('Pilih berkas gambar terlebih dahulu.', 'Choose an image file first.'));
      const buf = await part.toBuffer();
      const tooBig = part.file.truncated || buf.length > LIMITS[kind];
      if (tooBig) {
        throw httpError.badRequest(m(`Ukuran berkas terlalu besar (maks ${LIMITS[kind] / 1024} KB).`, `The file is too large (max ${LIMITS[kind] / 1024} KB).`));
      }
      if (buf.length === 0) throw httpError.badRequest(m('Berkas kosong.', 'The file is empty.'));
      const ext = sniffImage(buf);
      if (!ext) {
        throw httpError.badRequest(m('Format tidak didukung. Gunakan PNG, JPG, WebP, ICO, atau SVG yang sudah bersih.', 'Unsupported format. Use PNG, JPG, WebP, ICO, or a clean SVG.'));
      }
      if (ext === 'ico' && kind === 'logo') {
        throw httpError.badRequest(m('Format ICO hanya untuk favicon. Gunakan PNG, JPG, WebP, atau SVG untuk logo.', 'ICO is for favicons only. Use PNG, JPG, WebP or SVG for the logo.'));
      }
      let payload: Buffer | string = buf;
      if (ext === 'svg') {
        if (buf.length > MAX_SVG_BYTES) throw httpError.badRequest(m(`SVG terlalu besar (maks ${MAX_SVG_BYTES / 1024} KB).`, `The SVG is too large (max ${MAX_SVG_BYTES / 1024} KB).`));
        const res = sanitizeSvg(buf.toString('utf8'));
        if (!res.ok) throw httpError.badRequest(res.reason);
        payload = res.svg;
      }
      await saveImage(kind, buf, ext, payload);
      audit(req, `settings.branding.${kind}`, { target: kind, details: { type: MIME[ext], bytes: buf.length } });
      return overview();
    });

    app.delete(`${B}/${kind}`, async (req) => {
      requireRole(req, 'super_admin');
      await removeFiles(kind);
      patchSetting<BrandingSettings>('branding', { [`${kind}_url`]: null } as Partial<BrandingSettings>);
      audit(req, `settings.branding.${kind}_remove`, { target: kind });
      return overview();
    });

    // Public: used by the login page, the app shell and e-mail templates.
    app.get(`/branding/${kind}`, async (req, reply) => {
      const f = await findFile(kind);
      if (!f) throw httpError.notFound(m('Belum ada gambar yang diunggah.', 'No image has been uploaded.'));
      const buf = await readFile(f.path);
      const etag = `"${createHash('sha256').update(buf).digest('hex').slice(0, 32)}"`;
      reply
        .header('x-content-type-options', 'nosniff')
        .header('cross-origin-resource-policy', 'cross-origin')
        .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
        .header('cache-control', 'public, max-age=300')
        .header('etag', etag);
      if (req.headers['if-none-match'] === etag) return reply.code(304).send();
      return reply.type(MIME[f.ext]).send(buf);
    });
  }
}
