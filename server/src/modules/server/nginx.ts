/** Global Nginx settings (http{} level) rendered into Krevia-managed config files. */
import { z } from 'zod';
import { badRequest, conflict, pickMsg, type Locale } from '../../core/http.ts';
import { getSetting, registerSettingDefaults, setSetting } from '../../core/settings.ts';
import { allowCommands, sys } from '../../core/system.ts';
import { zBool } from '../../core/validators.ts';
import { applyFiles, boolOf, intIn, m, serial, tail } from './common.ts';

allowCommands(['nginx']);

export interface NginxSettings {
  worker_processes: string;
  worker_connections: number;
  client_max_body_size: string;
  keepalive_timeout: number;
  keepalive_requests: number;
  server_tokens: boolean;
  gzip: boolean;
  gzip_comp_level: number;
  gzip_min_length: number;
  fastcgi_read_timeout: number;
  server_names_hash_bucket_size: number;
  custom_http: string;
}

export const NGINX_DEFAULTS: NginxSettings = {
  worker_processes: 'auto',
  worker_connections: 2048,
  client_max_body_size: '128m',
  keepalive_timeout: 30,
  keepalive_requests: 1000,
  server_tokens: false,
  gzip: true,
  gzip_comp_level: 5,
  gzip_min_length: 1024,
  fastcgi_read_timeout: 120,
  server_names_hash_bucket_size: 128,
  custom_http: '',
};
registerSettingDefaults<NginxSettings>('server_nginx', NGINX_DEFAULTS);

export const NGINX_MAIN = '/etc/nginx/nginx.conf';
export const NGINX_MAIN_BACKUP = '/etc/nginx/nginx.conf.krevia-orig';
export const NGINX_GLOBAL = '/etc/nginx/conf.d/00-krevia-global.conf';
export const NGINX_CUSTOM = '/etc/nginx/conf.d/90-krevia-custom.conf';
const MARKER = '# Managed by Krevia Panel';

export const nginxSettings = () => ({ ...NGINX_DEFAULTS, ...getSetting<Partial<NginxSettings>>('server_nginx') });

const BODY = /^([1-9]\d{0,4})([kKmMgG])$/;
export function bodySizeBytes(v: string): number | null {
  const mm = BODY.exec(v);
  if (!mm) return null;
  const unit = mm[2].toLowerCase();
  return Number(mm[1]) * (unit === 'k' ? 1024 : unit === 'm' ? 1024 ** 2 : 1024 ** 3);
}

/** Directives a custom http{} snippet may not contain (they load code, read/write arbitrary files as root, or leave http{}). */
const FORBIDDEN_DIRECTIVE = /^(include|load_module|env|daemon|master_process|user|pid|lock_file|working_directory|worker_\w+|error_log|access_log|ssl_engine|ssl_certificate|ssl_certificate_key|ssl_password_file|ssl_dhparam|perl\w*|js_\w+|lua_\w+|\w+_by_lua\w*|thread_pool|debug_points|google_perftools_profiles)$/;
/** Blocks that are never valid inside a managed http{} snippet. `server` stays allowed as a plain directive (upstream members). */
const FORBIDDEN_BLOCK = /^(events|http|stream|mail|server|location|if|types)$/;

export interface NginxStatement { name: string; block: boolean }

/**
 * Split an nginx snippet into statements the way nginx's own tokenizer does: quotes and `#` comments only start at a
 * token boundary, a backslash escapes the next character, `${var}` does not open a block. Returns null on a syntax
 * problem the validator must reject (unbalanced braces/quotes, a directive without its `;`).
 */
export function nginxStatements(text: string): { statements: NginxStatement[]; error: 'braces' | 'quotes' | 'syntax' | null } {
  const statements: NginxStatement[] = [];
  let cur = '';
  let depth = 0;
  let lastSpace = true;
  let variable = false;
  let quote: string | null = null;
  const push = (block: boolean) => {
    const name = cur.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    statements.push({ name, block });
    cur = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) { quote = null; lastSpace = false; }
      continue;
    }
    if (ch === '\\') { cur += 'x'; i++; lastSpace = false; variable = false; continue; }
    if (/\s/.test(ch)) { cur += ' '; lastSpace = true; variable = false; continue; }
    if (lastSpace && ch === '#') {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (lastSpace && (ch === '"' || ch === "'")) { quote = ch; cur += ' q'; lastSpace = false; continue; }
    if (ch === '{' && variable) { cur += ch; continue; }
    if (ch === ';') { if (!cur.trim()) return { statements, error: 'syntax' }; push(false); lastSpace = true; variable = false; continue; }
    if (ch === '{') { if (!cur.trim()) return { statements, error: 'syntax' }; push(true); depth++; lastSpace = true; variable = false; continue; }
    if (ch === '}') {
      if (cur.trim()) return { statements, error: 'syntax' };
      depth--;
      if (depth < 0) return { statements, error: 'braces' };
      lastSpace = true;
      variable = false;
      continue;
    }
    variable = ch === '$' || (variable && /[A-Za-z0-9_]/.test(ch));
    cur += ch;
    lastSpace = false;
  }
  if (quote) return { statements, error: 'quotes' };
  if (depth !== 0) return { statements, error: 'braces' };
  if (cur.trim()) return { statements, error: 'syntax' };
  return { statements, error: null };
}

export function validateCustom(text: string): string | null {
  if (text.length > 20_000) return 'too_long';
  if (text.includes('\0')) return 'nul';
  const { statements, error } = nginxStatements(text);
  if (error === 'quotes' || error === 'braces') return 'braces';
  if (error) return 'syntax';
  if (statements.some((st) => FORBIDDEN_DIRECTIVE.test(st.name) || (st.block && FORBIDDEN_BLOCK.test(st.name)))) return 'forbidden';
  return null;
}

export const nginxPatchSchema = z
  .object({
    worker_processes: z.union([z.literal('auto'), intIn(1, 128).transform(String)], { error: 'Isi "auto" atau angka 1 sampai 128. / Enter "auto" or a number from 1 to 128.' }),
    worker_connections: intIn(128, 65536),
    client_max_body_size: z.string().trim().regex(BODY, 'Gunakan angka diikuti k, m, atau g, contoh 128m. / Use a number followed by k, m or g, e.g. 128m.'),
    keepalive_timeout: intIn(0, 3600),
    keepalive_requests: intIn(1, 100000),
    server_tokens: zBool,
    gzip: zBool,
    gzip_comp_level: intIn(1, 9),
    gzip_min_length: intIn(0, 1_048_576),
    fastcgi_read_timeout: intIn(5, 3600),
    server_names_hash_bucket_size: z.union([z.literal(32), z.literal(64), z.literal(128), z.literal(256), z.literal(512)], { error: 'Pilih 32, 64, 128, 256, atau 512. / Choose 32, 64, 128, 256 or 512.' }),
    custom_http: z.string().max(20_000),
  })
  .partial()
  .strict();

export function renderMain(s: NginxSettings): string {
  return [
    MARKER + ' - ubah lewat menu Server > Nginx. Salinan asli: ' + NGINX_MAIN_BACKUP,
    'user www-data;',
    `worker_processes ${s.worker_processes};`,
    `worker_rlimit_nofile ${Math.min(1_048_576, s.worker_connections * 4)};`,
    'pid /run/nginx.pid;',
    'error_log /var/log/nginx/error.log;',
    'include /etc/nginx/modules-enabled/*.conf;',
    '',
    'events {',
    `    worker_connections ${s.worker_connections};`,
    '    multi_accept on;',
    '}',
    '',
    'http {',
    '    sendfile on;',
    '    tcp_nopush on;',
    '    tcp_nodelay on;',
    '    types_hash_max_size 2048;',
    '    include /etc/nginx/mime.types;',
    '    default_type application/octet-stream;',
    '    access_log /var/log/nginx/access.log;',
    '    include /etc/nginx/conf.d/*.conf;',
    '    include /etc/nginx/sites-enabled/*;',
    '}',
    '',
  ].join('\n');
}

export function renderGlobal(s: NginxSettings): string {
  const lines = [
    MARKER,
    `client_max_body_size ${s.client_max_body_size};`,
    `keepalive_timeout ${s.keepalive_timeout}s;`,
    `keepalive_requests ${s.keepalive_requests};`,
    `server_tokens ${s.server_tokens ? 'on' : 'off'};`,
    `server_names_hash_bucket_size ${s.server_names_hash_bucket_size};`,
    `fastcgi_read_timeout ${s.fastcgi_read_timeout}s;`,
    `gzip ${s.gzip ? 'on' : 'off'};`,
  ];
  if (s.gzip) {
    lines.push(
      'gzip_vary on;',
      'gzip_proxied any;',
      `gzip_comp_level ${s.gzip_comp_level};`,
      `gzip_min_length ${s.gzip_min_length};`,
      'gzip_types text/plain text/css text/xml text/javascript application/json application/javascript application/xml application/rss+xml application/atom+xml image/svg+xml font/ttf font/otf application/vnd.ms-fontobject;',
    );
  }
  return lines.join('\n') + '\n';
}

export function renderCustom(s: NginxSettings): string {
  return `${MARKER} (snippet khusus http{} / custom http{} snippet)\n${s.custom_http.trim()}\n`;
}

async function nginxTest(): Promise<{ ok: boolean; output: string }> {
  const r = await sys.exec('nginx', ['-t'], {
    allowFail: true,
    timeoutMs: 30_000,
    simulate: () => ({ stderr: 'nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful' }),
  });
  return { ok: r.code === 0, output: tail(r.stderr || r.stdout, 10) };
}

export async function testNginx() {
  return nginxTest();
}

export async function nginxVersion(): Promise<string | null> {
  const r = await sys.exec('nginx', ['-v'], { allowFail: true, timeoutMs: 10_000, simulate: () => ({ stderr: 'nginx version: nginx/1.28.3 (Ubuntu)' }) });
  return /nginx\/([\w.]+)/.exec(r.stderr || r.stdout)?.[1] ?? null;
}

export async function nginxState() {
  const s = nginxSettings();
  return {
    settings: s,
    defaults: NGINX_DEFAULTS,
    version: await nginxVersion(),
    files: { main: NGINX_MAIN, global: NGINX_GLOBAL, custom: NGINX_CUSTOM, original_backup: NGINX_MAIN_BACKUP },
    managed: ((await sys.readFile(NGINX_MAIN)) ?? '').startsWith(MARKER),
  };
}

/** Merge a validated patch into the settings, write the files, test, reload. Restores everything on failure. */
export function applyNginx(patch: z.infer<typeof nginxPatchSchema>, opts: { reset?: boolean; locale?: Locale } = {}): Promise<NginxSettings> {
  return serial('nginx', () => applyNginxNow(patch, opts));
}

async function applyNginxNow(patch: z.infer<typeof nginxPatchSchema>, opts: { reset?: boolean; locale?: Locale }): Promise<NginxSettings> {
  const next: NginxSettings = { ...(opts.reset ? NGINX_DEFAULTS : nginxSettings()) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    (next as any)[k] = k === 'server_tokens' || k === 'gzip' ? boolOf(v) : v;
  }
  const bytes = bodySizeBytes(next.client_max_body_size);
  if (bytes === null || bytes > 10 * 1024 ** 3) {
    throw badRequest(m('Ukuran unggah maksimum tidak valid (paling besar 10g).', 'Invalid maximum upload size (10g at most).'), {
      fields: { client_max_body_size: pickMsg(m('Paling besar 10g', 'At most 10g'), opts.locale ?? 'id') },
    });
  }
  const bad = validateCustom(next.custom_http);
  if (bad) {
    const msg =
      bad === 'forbidden'
        ? m('Snippet khusus tidak boleh memakai include, load_module, access_log/error_log, blok server/events, dan direktif tingkat atas lainnya.', 'The custom snippet may not use include, load_module, access_log/error_log, server/events blocks or other top-level directives.')
        : bad === 'braces'
          ? m('Tanda kurung kurawal atau tanda kutip pada snippet khusus tidak seimbang.', 'The braces or quotes in the custom snippet are unbalanced.')
          : bad === 'syntax'
            ? m('Setiap direktif pada snippet khusus harus diakhiri titik koma (;).', 'Every directive in the custom snippet must end with a semicolon (;).')
          : m('Snippet khusus terlalu panjang atau berisi karakter tidak valid.', 'The custom snippet is too long or contains invalid characters.');
    throw badRequest(msg, { fields: { custom_http: msg.id } });
  }

  const currentMain = await sys.readFile(NGINX_MAIN);
  if (currentMain && !currentMain.startsWith(MARKER) && !(await sys.exists(NGINX_MAIN_BACKUP))) {
    await sys.writeFile(NGINX_MAIN_BACKUP, currentMain, { mode: 0o644, mkdir: true });
  }
  const res = await applyFiles(
    [
      { path: NGINX_MAIN, content: renderMain(next) },
      { path: NGINX_GLOBAL, content: renderGlobal(next) },
      { path: NGINX_CUSTOM, content: renderCustom(next) },
    ],
    nginxTest,
  );
  if (!res.ok) {
    throw conflict(
      m(`Nginx menolak pengaturan ini sehingga perubahan dibatalkan: ${res.output}`, `Nginx rejected these settings, so the change was rolled back: ${res.output}`),
      { output: res.output },
    );
  }
  const reload = await sys.service('nginx', 'reload', { allowFail: true });
  if (reload.code !== 0) {
    await applyFiles(
      [
        { path: NGINX_MAIN, content: currentMain ?? renderMain(nginxSettings()) },
        { path: NGINX_GLOBAL, content: renderGlobal(nginxSettings()) },
        { path: NGINX_CUSTOM, content: renderCustom(nginxSettings()) },
      ],
      async () => ({ ok: true, output: '' }),
    );
    await sys.service('nginx', 'reload', { allowFail: true });
    throw conflict(
      m(`Nginx gagal dimuat ulang: ${tail(reload.stderr)}. Pengaturan lama dipulihkan.`, `Nginx failed to reload: ${tail(reload.stderr)}. The previous settings were restored.`),
    );
  }
  setSetting('server_nginx', next);
  return next;
}
