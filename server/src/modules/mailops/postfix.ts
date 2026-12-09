/** Postfix tunables (message size, queue lifetime, smarthost relay) and Rspamd controller / status helpers. */
import { isIP } from 'node:net';
import { scalar } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { getSetting } from '../../core/settings.ts';
import type { ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { HEADER, POSTFIX_DIR, SASL_PASSWD, execDetail, mailopsSettings, serial, writeTransaction, type FileSpec, type MailopsSettings } from './common.ts';

export const POSTFIX_MANAGED = `${POSTFIX_DIR}/mailops.cf`;
export const RSPAMD_CONTROLLER = '/etc/rspamd/local.d/worker-controller.inc';

/** "[host]:port" (IPv6 literals as "[ipv6:2001:db8::1]:port"); also the lookup key in sasl_passwd. */
export const relayKey = (s: MailopsSettings) => `[${isIP(s.relay.host) === 6 ? `ipv6:${s.relay.host}` : s.relay.host}]:${s.relay.port}`;

/** Postfix parameters owned by mailops (name -> value). Empty string resets a parameter. */
export function managedParams(s: MailopsSettings, hasSasl: boolean): Record<string, string> {
  const days = `${s.queue_lifetime_days}d`;
  const p: Record<string, string> = {
    message_size_limit: String(s.max_message_size_mb * 1024 * 1024),
    maximal_queue_lifetime: days,
    bounce_queue_lifetime: days,
  };
  if (s.relay.enabled && s.relay.host) {
    p.relayhost = relayKey(s);
    // port 465 = implicit TLS (SMTPS): Postfix needs wrapper mode and an encrypted session
    p.smtp_tls_wrappermode = s.relay.port === 465 ? 'yes' : 'no';
    p.smtp_tls_security_level = s.relay.port === 465 ? 'encrypt' : s.relay.tls === 'none' ? 'none' : s.relay.tls;
    if (hasSasl) {
      p.smtp_sasl_auth_enable = 'yes';
      p.smtp_sasl_password_maps = `hash:${SASL_PASSWD}`;
      p.smtp_sasl_security_options = 'noanonymous';
      p.smtp_sasl_tls_security_options = 'noanonymous';
    } else {
      p.smtp_sasl_auth_enable = 'no';
      p.smtp_sasl_password_maps = '';
    }
  } else {
    p.relayhost = '';
    p.smtp_tls_wrappermode = 'no';
    p.smtp_tls_security_level = 'may';
    p.smtp_sasl_auth_enable = 'no';
    p.smtp_sasl_password_maps = '';
  }
  return p;
}

export const renderManagedCf = (params: Record<string, string>) =>
  `${HEADER}# Salinan informasi (tidak dibaca Postfix). Nilai ini dipasang dengan "postconf -e".\n# Reference copy (not read by Postfix). These values are applied with "postconf -e".\n${Object.entries(params).map(([k, v]) => `${k} = ${v}`).join('\n')}\n`;

/** Password stored in the sasl_passwd file (the only place the relay password lives). */
export async function readRelayPassword(): Promise<string | null> {
  const text = await sys.readFile(SASL_PASSWD);
  if (!text) return null;
  const line = text.split('\n').find((l) => l.trim() && !l.startsWith('#'));
  if (!line) return null;
  const rest = line.slice(line.indexOf(' ') + 1).trim();
  const i = rest.indexOf(':');
  return i < 0 ? null : rest.slice(i + 1);
}

export async function relayHasPassword(): Promise<boolean> {
  return !!(await readRelayPassword());
}

async function currentValues(names: string[]): Promise<Record<string, string>> {
  const r = await sys.exec('postconf', ['-h', ...names], { allowFail: true, simulate: () => ({ stdout: names.map(() => '').join('\n') }) });
  const lines = r.stdout.split('\n');
  return Object.fromEntries(names.map((n, i) => [n, (lines[i] ?? '').trim()]));
}

const postconfSet = async (values: Record<string, string>) => {
  if (!Object.keys(values).length) return;
  await sys.exec('postconf', ['-e', ...Object.entries(values).map(([k, v]) => `${k}=${v}`)], { timeoutMs: 30_000 });
};

/**
 * Apply message size / queue lifetime / relay settings. `relayPassword`: string = set, null = remove, undefined = keep.
 * Previous parameter values are restored when `postfix check` fails.
 */
export function applyPostfix(opts: { relayPassword?: string | null; force?: boolean } = {}): Promise<string[]> {
  return serial(async () => {
    const s = mailopsSettings();
    const keep = opts.relayPassword === undefined ? await readRelayPassword() : opts.relayPassword;
    const useSasl = s.relay.enabled && !!s.relay.host && !!s.relay.username && !!keep;
    const params = managedParams(s, useSasl);
    const files: FileSpec[] = [{ path: POSTFIX_MANAGED, content: renderManagedCf(params), mode: 0o644 }];
    const prior = await sys.readFile(SASL_PASSWD);
    if (useSasl) files.push({ path: SASL_PASSWD, content: `${HEADER}${relayKey(s)} ${s.relay.username}:${keep}\n`, mode: 0o600 });
    else if (prior !== null) {
      // relay disabled or without credentials: do not keep stale credentials on disk
      await sys.remove(SASL_PASSWD);
      await sys.remove(`${SASL_PASSWD}.db`).catch(() => undefined);
    }
    const before = await currentValues(Object.keys(params));
    const wanted = Object.entries(params).some(([k, v]) => (before[k] ?? '') !== v);
    return writeTransaction('Postfix', files, {
      force: opts.force || wanted,
      validate: async () => {
        try {
          if (useSasl) await sys.exec('postmap', [`hash:${SASL_PASSWD}`], { timeoutMs: 30_000 });
          await postconfSet(params);
          await sys.exec('postfix', ['check'], { timeoutMs: 30_000, simulate: () => ({ stdout: '' }) });
        } catch (e) {
          await postconfSet(before).catch(() => undefined);
          throw e;
        }
      },
      activate: async () => {
        await sys.service('postfix', 'reload');
      },
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Rspamd controller (web UI) and statistics
// ---------------------------------------------------------------------------------------------

export function rspamdUrl(): string {
  const host = getSetting<ServerSettings>('server').hostname || 'localhost';
  return `https://${host}/rspamd/`;
}

export async function setControllerPassword(password: string): Promise<void> {
  if (password.length < 10 || password.length > 128 || /[\r\n"\\]/.test(password)) {
    throw httpError.badRequest({ id: 'Kata sandi Rspamd minimal 10 karakter dan tidak boleh memuat tanda kutip, garis miring terbalik atau baris baru.', en: 'The Rspamd password needs at least 10 characters and must not contain quotes, backslashes or line breaks.' });
  }
  const r = await sys.exec('rspamadm', ['pw', '--encrypt', '-p', password], {
    sensitive: true,
    simulate: () => ({ stdout: '$2$kpsimulatedhashxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n' }),
  });
  const hash = r.stdout.trim().split('\n').pop()?.trim() ?? '';
  if (!/^\$\d\$[\w./$-]+$/.test(hash)) {
    throw httpError.server({ id: 'Rspamd tidak dapat membuat hash kata sandi.', en: 'Rspamd could not create the password hash.' }, { detail: execDetail(r.stderr) });
  }
  await serial(() =>
    writeTransaction('Rspamd (antarmuka web)', [{
      path: RSPAMD_CONTROLLER,
      content: `${HEADER}bind_socket = "127.0.0.1:11334";\npassword = "${hash}";\nenable_password = "${hash}";\n`,
      mode: 0o640,
      owner: 'root',
    }], {
      validate: async () => {
        await sys.exec('rspamadm', ['configtest'], { timeoutMs: 60_000, simulate: () => ({ stdout: 'syntax OK' }) });
      },
      activate: async () => {
        await sys.service('rspamd', 'reload');
      },
    }),
  );
}

export async function controllerPasswordSet(): Promise<boolean> {
  const t = await sys.readFile(RSPAMD_CONTROLLER);
  return !!t && /password\s*=\s*"\$\d\$/.test(t);
}

export interface RspamdStats { scanned: number; ham: number; spam: number; greylisted: number; rejected: number; learned: number }

export function parseRspamcStat(text: string): RspamdStats {
  const n = (re: RegExp) => Number(re.exec(text)?.[1] ?? 0);
  return {
    scanned: n(/Messages scanned:\s*(\d+)/),
    ham: n(/Messages with action no action:\s*(\d+)/),
    spam: n(/Messages with action add header:\s*(\d+)/) + n(/Messages with action rewrite subject:\s*(\d+)/),
    greylisted: n(/Messages with action greylist:\s*(\d+)/) + n(/Messages with action soft reject:\s*(\d+)/),
    rejected: n(/Messages with action reject:\s*(\d+)/),
    learned: n(/Messages learned:\s*(\d+)/),
  };
}

export async function rspamdInfo() {
  const [active, version, stat] = await Promise.all([
    sys.service('rspamd', 'is-active', { allowFail: true }),
    sys.exec('rspamadm', ['--version'], { allowFail: true, simulate: () => ({ stdout: 'Rspamd 3.8.1\n' }) }),
    sys.exec('rspamc', ['stat'], {
      allowFail: true,
      timeoutMs: 15_000,
      simulate: () => {
        const sent = Number(scalar("SELECT COUNT(*) FROM mailops_deliveries WHERE direction = 'inbound' AND status = 'sent'"));
        const rejected = Number(scalar("SELECT COUNT(*) FROM mailops_deliveries WHERE status = 'rejected'"));
        const spam = Math.round(sent * 0.07);
        return { stdout: `Results for command: stat (0.002 seconds)\nMessages scanned: ${sent + rejected}\nMessages with action reject: ${rejected}, ${((rejected / Math.max(1, sent + rejected)) * 100).toFixed(2)}%\nMessages with action soft reject: 0, 0.00%\nMessages with action rewrite subject: 0, 0.00%\nMessages with action add header: ${spam}, 7.00%\nMessages with action greylist: 0, 0.00%\nMessages with action no action: ${sent - spam}, 93.00%\nMessages treated as spam: ${spam + rejected}, 0.00%\nMessages treated as ham: ${sent - spam}, 0.00%\nMessages learned: 0\n` };
      },
    }),
  ]);
  return {
    running: active.code === 0,
    version: version.stdout.trim().split('\n')[0] || null,
    web_url: rspamdUrl(),
    controller_password_set: await controllerPasswordSet(),
    stats: parseRspamcStat(stat.stdout),
  };
}

export interface SystemCheck { key: string; ok: boolean; label: { id: string; en: string }; detail: string | null }

/** Health checks of everything the module depends on (one-time installer steps included). */
export async function systemChecks(): Promise<SystemCheck[]> {
  const svc = async (name: string) => (await sys.service(name, 'is-active', { allowFail: true })).code === 0;
  const [rspamd, postfix, dovecot, milter, sieve, redis] = await Promise.all([
    svc('rspamd'),
    svc('postfix'),
    svc('dovecot'),
    sys.exec('postconf', ['-h', 'smtpd_milters'], { allowFail: true, simulate: () => ({ stdout: 'inet:127.0.0.1:11332' }) }),
    sys.exec('doveconf', ['-n'], { allowFail: true, simulate: () => ({ stdout: 'sieve_script before {\n  type = before\n  driver = file\n  path = /etc/dovecot/krevia/sieve-before\n}\n' }) }),
    sys.exec('redis-cli', ['ping'], { allowFail: true, simulate: () => ({ stdout: 'PONG' }) }),
  ]);
  const logStat = await sys.stat('/var/log/mail.log');
  const items: SystemCheck[] = [
    { key: 'rspamd', ok: rspamd, label: { id: 'Rspamd berjalan', en: 'Rspamd is running' }, detail: null },
    { key: 'postfix', ok: postfix, label: { id: 'Postfix berjalan', en: 'Postfix is running' }, detail: null },
    { key: 'dovecot', ok: dovecot, label: { id: 'Dovecot berjalan', en: 'Dovecot is running' }, detail: null },
    { key: 'milter', ok: /11332|rspamd/.test(milter.stdout), label: { id: 'Postfix terhubung ke Rspamd (milter)', en: 'Postfix is connected to Rspamd (milter)' }, detail: milter.stdout.trim() || null },
    { key: 'sieve_before', ok: [...sieve.stdout.matchAll(/sieve_script\s+\S+\s*\{([^}]*)\}/g)].some((m) => /type\s*=\s*before/.test(m[1]!) && /krevia\/sieve-before/.test(m[1]!)), label: { id: 'Dovecot memakai skrip Sieve global (spam ke Junk)', en: 'Dovecot uses the global Sieve script (spam to Junk)' }, detail: null },
    { key: 'redis', ok: /PONG/.test(redis.stdout), label: { id: 'Redis aktif (dibutuhkan batas kirim & greylisting)', en: 'Redis is running (needed for rate limits and greylisting)' }, detail: null },
    { key: 'maillog', ok: sys.isSim || !!logStat, label: { id: 'Log email dapat dibaca', en: 'The mail log is readable' }, detail: '/var/log/mail.log' },
  ];
  return items;
}
