/**
 * Service certificates: the panel hostname (nginx) and the mail hostname (Postfix + Dovecot, SNI).
 * Files live in /etc/krevia/ssl/_service/<service>/{fullchain,privkey}.pem — stable paths the installer
 * references from the panel's nginx vhost / Postfix main.cf / Dovecot (see docs/api/ssl.md).
 */
import { auditSystem } from '../../core/audit.ts';
import { get, insert, run, tx, update } from '../../core/db.ts';
import { httpError, type Msg } from '../../core/http.ts';
import { sys } from '../../core/system.ts';
import { tlsListen } from '../../core/webserver.ts';
import { AcmeError, acmeIssue, checkDns, dnsProblemMsg } from './acme.ts';
import { buildChain, certCoversHost, createLeafCertificate, describeCert, generateRsaKeyPem, keyMatchesCert, normalizePrivateKey, splitPem } from './certs.ts';
import { rebuildMailSni } from './mailsni.ts';
import {
  ACME_WEBROOT,
  DOVECOT_SNI_CONF,
  NGINX_ACME_CATCHALL,
  NGINX_ACME_SNIPPET,
  POSTFIX_SNI_MAP,
  SERVICE_ROOT,
  serverSettings,
  serviceHostname,
  sslSettings,
} from './settings.ts';
import { certFiles, daysLeft, forgetAcmeName, recordHistory, removeCertFiles, serializeCert, writeCertFiles, type CertRow, type Source } from './store.ts';

export const SERVICES = ['panel', 'mail'] as const;
export type ServiceName = (typeof SERVICES)[number];

export const SERVICE_LABEL: Record<ServiceName, Msg> = {
  panel: { id: 'Panel kontrol (nama host server)', en: 'Control panel (server hostname)' },
  mail: { id: 'Email (Postfix & Dovecot)', en: 'Mail (Postfix & Dovecot)' },
};

export const serviceDir = (service: ServiceName) => `${SERVICE_ROOT}/${service}`;
export const serviceCert = (service: ServiceName) => get<CertRow>('SELECT * FROM ssl_certs WHERE service = ?', service);

const SNIPPET = `# Managed by Krevia Panel (modul SSL) — jangan diedit manual.
# Sertakan di blok server port 80 untuk nama host yang tidak punya situs sendiri.
location ^~ /.well-known/acme-challenge/ {
    root ${ACME_WEBROOT};
    default_type text/plain;
    try_files $uri =404;
}
`;

const HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/**
 * The mail.* catch-all vhost. Port 80 answers ACME challenges and mail-client auto-configuration; anything else is sent
 * to webmail on the server hostname (the name the installer renders the webmail vhost for, with the panel certificate).
 * The server's own mail hostname also gets a 443 block with the mail service certificate, so https://mail.<server>/
 * opens webmail too, unless that name already has a 443 vhost (the webmail or panel hostname).
 */
export function catchallConf(webmailHost: string, mailHost: string, panelHost = webmailHost): string {
  const panel = HOST_RE.test(webmailHost) ? webmailHost : '';
  const mail = HOST_RE.test(mailHost) && mailHost !== panel && mailHost !== panelHost ? mailHost : '';
  const root = panel ? `return 301 https://${panel}/webmail/;` : 'return 404;';
  let conf = `# Managed by Krevia Panel (modul SSL) — jangan diedit manual.
# Menjawab tantangan ACME untuk mail.<domain> dan sejenisnya yang tidak punya situs sendiri.
server {
    listen 80;
    listen [::]:80;
    server_name ~^(mail|smtp|imap|pop|pop3|autoconfig|autodiscover)\\..+$;
    include ${NGINX_ACME_SNIPPET};
    # Thunderbird / Outlook auto-configuration (email module public endpoints), upstream is defined by the panel vhost file
    location = /mail/config-v1.1.xml {
        proxy_pass http://krevia_panel_backend/api/public/email/autoconfig;
        proxy_set_header Host $http_host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
    }
    location = /autodiscover/autodiscover.xml {
        proxy_pass http://krevia_panel_backend/api/public/email/autodiscover;
        proxy_set_header Host $http_host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header x-kp-client autodiscover;
        proxy_set_header Connection "";
    }
    location / { __ROOT__ }
}
`.replace('__ROOT__', root);
  if (panel && mail) {
    conf += `
server {
${tlsListen(443).map((l) => `    ${l}`).join('\n')}
    server_name ${mail};
    ssl_certificate     ${serviceDir('mail')}/fullchain.pem;
    ssl_certificate_key ${serviceDir('mail')}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    server_tokens off;
    location / { ${root} }
}
`;
  }
  return conf;
}

async function nginxReload(): Promise<void> {
  const t = await sys.exec('nginx', ['-t'], { allowFail: true, simulate: () => ({ stderr: 'nginx: configuration file test is successful' }) });
  if (t.code !== 0) {
    throw httpError.server({ id: `Nginx menolak konfigurasi: ${t.stderr.slice(0, 300)}`, en: `Nginx rejected the configuration: ${t.stderr.slice(0, 300)}` });
  }
  await sys.service('nginx', 'reload');
}

/** Idempotently write the ACME webroot, snippet and the mail.* catch-all vhost. Rolls back when nginx -t fails. */
export async function ensureAcmeWebroot(): Promise<void> {
  await sys.mkdir(`${ACME_WEBROOT}/.well-known/acme-challenge`, { mode: 0o755 });
  const prevSnippet = await sys.readFile(NGINX_ACME_SNIPPET);
  const prevCatch = await sys.readFile(NGINX_ACME_CATCHALL);
  const s = sslSettings();
  const catchall = catchallConf((serverSettings().hostname || serviceHostname('panel', s)).toLowerCase(), serviceHostname('mail', s), serviceHostname('panel', s));
  if (prevSnippet === SNIPPET && prevCatch === catchall) return;
  await sys.writeFile(NGINX_ACME_SNIPPET, SNIPPET, { mode: 0o644, mkdir: true });
  await sys.writeFile(NGINX_ACME_CATCHALL, catchall, { mode: 0o644, mkdir: true });
  try {
    await nginxReload();
  } catch (err) {
    for (const [p, prev] of [[NGINX_ACME_SNIPPET, prevSnippet], [NGINX_ACME_CATCHALL, prevCatch]] as const) {
      if (prev === null) await sys.remove(p).catch(() => undefined);
      else await sys.writeFile(p, prev, { mode: 0o644 });
    }
    throw err;
  }
}

/** Apply a service certificate to the running service. */
export async function applyService(service: ServiceName): Promise<void> {
  // the catch-all names both hostnames and serves the mail certificate on 443: rewrite it (a no-op when unchanged) and reload nginx
  if (sys.isLinux) await ensureAcmeWebroot().catch((err) => console.error('[ssl] mail catch-all vhost update failed:', err.message));
  if (service === 'panel') await nginxReload();
  else {
    await rebuildMailSni();
    if (sys.isLinux) await nginxReload().catch((err) => console.error('[ssl] nginx reload after the mail certificate failed:', err.message));
  }
}

// ------------------------------------------------------------------ status

export async function serviceOverview() {
  const s = sslSettings();
  const postconf = await sys.exec('postconf', ['-h', 'tls_server_sni_maps'], { allowFail: true, simulate: () => ({ stdout: `hash:${POSTFIX_SNI_MAP}` }) });
  const wiring = {
    acme_snippet: await sys.exists(NGINX_ACME_SNIPPET),
    acme_catchall: await sys.exists(NGINX_ACME_CATCHALL),
    dovecot_sni_conf: await sys.exists(DOVECOT_SNI_CONF),
    postfix_sni_map: await sys.exists(POSTFIX_SNI_MAP),
    postfix_sni_configured: postconf.code === 0 ? postconf.stdout.includes(POSTFIX_SNI_MAP) : null,
  };
  return {
    items: SERVICES.map((service) => {
      const row = serviceCert(service);
      return {
        service,
        label: SERVICE_LABEL[service],
        hostname: serviceHostname(service, s),
        configured_hostname: service === 'panel' ? s.panel_hostname : s.mail_hostname,
        directory: serviceDir(service),
        files: { fullchain: certFiles(serviceDir(service)).fullchain, privkey: certFiles(serviceDir(service)).key },
        certificate: row ? serializeCert(row, { staff: true }) : null,
      };
    }),
    wiring,
  };
}

// ------------------------------------------------------------------ install

export interface ServiceInstallArgs {
  service: ServiceName;
  hostname: string;
  certPem: string;
  chainPems: string[];
  keyPem: string;
  kind: 'autossl' | 'custom' | 'selfsigned';
  provider: string;
  simulated?: boolean;
  chainComplete?: boolean;
  action: 'issue' | 'renew' | 'install' | 'selfsigned';
  source: Source;
  userId?: number | null;
  detail?: string;
}

export async function installServiceCert(a: ServiceInstallArgs): Promise<CertRow> {
  const info = describeCert(a.certPem);
  const dir = serviceDir(a.service);
  const f = certFiles(dir);
  const prev = serviceCert(a.service);
  const prevFiles: Record<string, string | null> = {};
  for (const p of Object.values(f)) prevFiles[p] = await sys.readFile(p);

  await writeCertFiles(dir, { leaf: a.certPem, chain: a.chainPems, keyPem: a.keyPem });
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const data = {
    scope: 'service', account_id: null, domain_id: null, service: a.service, name: a.hostname, kind: a.kind, provider: a.provider,
    names: info.names, subject_cn: info.subject_cn, issuer_cn: info.issuer_cn, issuer_org: info.issuer_org, serial: info.serial,
    fingerprint: info.fingerprint, key_type: info.key_type, key_bits: info.key_bits, not_before: info.not_before, not_after: info.not_after,
    auto_renew: a.kind === 'autossl', simulated: a.simulated ?? false, chain_complete: a.chainComplete ?? true, notified_days: null,
    last_renewed_at: a.action === 'issue' || a.action === 'renew' ? now : (prev?.last_renewed_at ?? null), last_error: null,
  };
  let id = prev?.id ?? 0;
  tx(() => {
    if (prev) update('ssl_certs', prev.id, data);
    else id = insert('ssl_certs', data);
  });
  try {
    await applyService(a.service);
  } catch (err) {
    for (const [p, content] of Object.entries(prevFiles)) {
      if (content === null) await sys.remove(p).catch(() => undefined);
      else await sys.writeFile(p, content, { mode: p.endsWith('privkey.pem') ? 0o600 : 0o644 });
    }
    tx(() => {
      if (prev) {
        run('DELETE FROM ssl_certs WHERE id = ?', prev.id);
        insert('ssl_certs', { ...(prev as unknown as Record<string, any>) });
      } else run('DELETE FROM ssl_certs WHERE id = ?', id);
    });
    if (!prev && prevFiles[f.fullchain] === null) await removeCertFiles(dir);
    throw err;
  }
  recordHistory({
    domain_name: a.hostname,
    action: a.action,
    kind: a.kind,
    provider: a.provider,
    status: 'success',
    message: { id: `Sertifikat layanan ${a.service} untuk ${a.hostname} dipasang.`, en: `Service certificate (${a.service}) for ${a.hostname} installed.` },
    detail: a.detail,
    names: info.names,
    not_after: info.not_after,
    simulated: a.simulated,
    source: a.source,
    user_id: a.userId,
  });
  return get<CertRow>('SELECT * FROM ssl_certs WHERE id = ?', id)!;
}

/** Issue a Let's Encrypt/ZeroSSL certificate for a service hostname (HTTP-01 through the shared ACME webroot). */
export async function issueServiceCert(service: ServiceName, opts: { hostname?: string; source: Source; userId?: number | null }): Promise<CertRow> {
  const s = sslSettings();
  const hostname = (opts.hostname || serviceHostname(service, s)).toLowerCase();
  if (!hostname) throw httpError.badRequest({ id: 'Nama host layanan belum diatur. Isi nama host server di pengaturan.', en: 'The service hostname is not set. Configure the server hostname first.' });
  const prev = serviceCert(service);
  const fail = (message: Msg, detail = ''): never => {
    recordHistory({ domain_name: hostname, action: prev ? 'renew' : 'issue', kind: 'autossl', provider: s.provider, status: 'failed', message, detail, source: opts.source, user_id: opts.userId });
    if (prev) run('UPDATE ssl_certs SET last_error = ? WHERE id = ?', typeof message === 'string' ? message : message.id, prev.id);
    throw httpError.badRequest(message);
  };
  const [check] = await checkDns([hostname]);
  if (!check.ok) fail(dnsProblemMsg(check));
  await ensureAcmeWebroot();
  let issued;
  try {
    issued = await acmeIssue([{ name: hostname, webroot: ACME_WEBROOT }], { stage: `_service-${service}` });
  } catch (err) {
    if (err instanceof AcmeError) return fail(err.msg, err.output);
    throw err;
  }
  const key = normalizePrivateKey(issued.keyPem);
  if (!keyMatchesCert(issued.certPem, key.key) || !certCoversHost(issued.certPem, hostname)) {
    fail({ id: 'Sertifikat yang diterima tidak cocok dengan kunci atau nama host.', en: 'The received certificate does not match the key or hostname.' }, issued.output);
  }
  const chain = buildChain(issued.certPem, issued.chainPems);
  const row = await installServiceCert({
    service, hostname, certPem: issued.certPem, chainPems: chain.chain, keyPem: key.pem, kind: 'autossl', provider: s.provider,
    simulated: issued.simulated, chainComplete: chain.complete, action: prev ? 'renew' : 'issue', source: opts.source, userId: opts.userId, detail: issued.output,
  });
  auditSystem('ssl.service_issue', { target: `${service}:${hostname}`, details: { provider: s.provider, simulated: issued.simulated, source: opts.source } });
  return row;
}

export async function selfSignedServiceCert(service: ServiceName, opts: { hostname?: string; days?: number; source: Source; userId?: number | null }): Promise<CertRow> {
  const hostname = (opts.hostname || serviceHostname(service)).toLowerCase();
  if (!hostname) throw httpError.badRequest({ id: 'Nama host layanan belum diatur.', en: 'The service hostname is not set.' });
  const keyPem = await generateRsaKeyPem(2048);
  const certPem = createLeafCertificate({ keyPem, names: [hostname], days: opts.days ?? 365, subject: { o: 'Krevia Panel' } });
  return installServiceCert({ service, hostname, certPem, chainPems: [], keyPem, kind: 'selfsigned', provider: 'self', action: 'selfsigned', source: opts.source, userId: opts.userId });
}

export async function installCustomServiceCert(
  service: ServiceName,
  input: { certificate: string; private_key: string; ca_bundle?: string; hostname?: string },
  opts: { source: Source; userId?: number | null },
): Promise<{ row: CertRow; warnings: Msg[] }> {
  const certs = splitPem(input.certificate);
  if (!certs.length) throw httpError.badRequest({ id: 'Sertifikat tidak ditemukan pada teks yang ditempel.', en: 'No certificate found in the pasted text.' });
  const leaf = certs[0];
  const info = describeCert(leaf);
  const key = normalizePrivateKey(input.private_key);
  if (!keyMatchesCert(leaf, key.key)) throw httpError.badRequest({ id: 'Kunci privat tidak cocok dengan sertifikat.', en: 'The private key does not match the certificate.' });
  if (daysLeft(info.not_after) < 0) throw httpError.badRequest({ id: 'Sertifikat sudah kedaluwarsa.', en: 'The certificate has expired.' });
  const hostname = (input.hostname || serviceHostname(service)).toLowerCase();
  if (!certCoversHost(leaf, hostname)) {
    throw httpError.badRequest({ id: `Sertifikat tidak mencakup nama host ${hostname}. Nama pada sertifikat: ${info.names.join(', ')}.`, en: `The certificate does not cover ${hostname}. Names on the certificate: ${info.names.join(', ')}.` });
  }
  const chain = buildChain(leaf, [...certs.slice(1), ...splitPem(input.ca_bundle ?? '')]);
  const warnings: Msg[] = [];
  if (!chain.complete) warnings.push({ id: 'Rantai sertifikat (CA bundle) belum lengkap; sebagian klien surel mungkin menolak koneksi.', en: 'The certificate chain (CA bundle) is incomplete; some mail clients may refuse the connection.' });
  const row = await installServiceCert({ service, hostname, certPem: leaf, chainPems: chain.chain, keyPem: key.pem, kind: info.self_signed ? 'selfsigned' : 'custom', provider: 'custom', chainComplete: chain.complete, action: 'install', source: opts.source, userId: opts.userId });
  return { row, warnings };
}

export async function removeServiceCert(service: ServiceName, opts: { source: Source; userId?: number | null }): Promise<boolean> {
  const row = serviceCert(service);
  if (!row) return false;
  run('DELETE FROM ssl_certs WHERE id = ?', row.id);
  if (row.kind === 'autossl' && !row.simulated && !get('SELECT id FROM ssl_certs WHERE service IS NULL AND name = ?', row.name)) await forgetAcmeName(row.name, null).catch(() => undefined);
  // The panel nginx vhost and Postfix (smtpd_tls_chain_files) reference these exact paths: deleting the files would make
  // `nginx -t` / Postfix fail on the next reload or restart. Keep a self-signed placeholder there instead.
  const hostname = serviceHostname(service) || row.name;
  const keyPem = await generateRsaKeyPem(2048);
  const certPem = createLeafCertificate({ keyPem, names: [hostname], days: 3650, subject: { o: 'Krevia Panel (placeholder)' } });
  await writeCertFiles(serviceDir(service), { leaf: certPem, chain: [], keyPem });
  await applyService(service).catch((err) => console.error('[ssl] service apply after delete failed', err));
  recordHistory({ domain_name: row.name, action: 'delete', kind: row.kind, provider: row.provider, status: 'success', message: { id: `Sertifikat layanan ${service} dihapus; sementara dipakai sertifikat self-signed pengganti.`, en: `Service certificate (${service}) removed; a self-signed placeholder is used meanwhile.` }, source: opts.source, user_id: opts.userId });
  return true;
}

/** Renew service certificates issued by AutoSSL that are inside the renewal window. Returns how many were renewed. */
export async function renewServiceCerts(source: Source): Promise<number> {
  const s = sslSettings();
  let n = 0;
  for (const service of SERVICES) {
    const row = serviceCert(service);
    if (!row || row.kind !== 'autossl' || !row.auto_renew || daysLeft(row.not_after) > s.renew_days_before) continue;
    try {
      await issueServiceCert(service, { hostname: row.name, source });
      n++;
    } catch (err) {
      console.error(`[ssl] renew service ${service} failed`, err);
    }
  }
  await rebuildMailSni().catch((err) => console.error('[ssl] mail SNI refresh failed', err));
  return n;
}
