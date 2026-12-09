/**
 * Certificate helpers: parsing/validation (node:crypto X509Certificate) and generation (node-forge).
 * Pure functions — no database, no filesystem.
 */
import {
  X509Certificate,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPair,
  randomBytes,
  type KeyObject,
} from 'node:crypto';
import { promisify } from 'node:util';
import forge from 'node-forge';
import { httpError } from '../../core/http.ts';
import { sqlDate } from '../../core/util.ts';

const generateKeyPairAsync = promisify(generateKeyPair);

export interface CertInfo {
  subject_cn: string;
  issuer_cn: string;
  issuer_org: string;
  names: string[];
  serial: string;
  fingerprint: string;
  key_type: string;
  key_bits: number;
  not_before: string;
  not_after: string;
  self_signed: boolean;
  is_ca: boolean;
}

const PEM_CERT = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

/** Split a PEM bundle into individual certificate blocks (normalised line endings). */
export function splitPem(text: string): string[] {
  const out: string[] = [];
  for (const m of (text ?? '').replace(/\r/g, '').matchAll(PEM_CERT)) {
    const body = m[0].replace(/-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----/g, '').replace(/\s+/g, '');
    if (!body) continue;
    out.push(`-----BEGIN CERTIFICATE-----\n${body.match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`);
  }
  return out;
}

/** Parse the multi-line DN that node:crypto returns ("C=ID\nO=Foo\nCN=bar"). */
export function parseDn(dn: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of (dn ?? '').split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

export function parseX509(pem: string): X509Certificate {
  try {
    return new X509Certificate(pem);
  } catch {
    throw httpError.badRequest({
      id: 'Sertifikat tidak dapat dibaca. Pastikan Anda menempelkan sertifikat dalam format PEM (diawali "-----BEGIN CERTIFICATE-----").',
      en: 'The certificate could not be read. Paste it in PEM format (starting with "-----BEGIN CERTIFICATE-----").',
    });
  }
}

function sanNames(cert: X509Certificate): string[] {
  const names: string[] = [];
  for (const part of (cert.subjectAltName ?? '').split(/,\s*(?=DNS:|IP Address:|email:|URI:)/)) {
    const m = /^DNS:(.+)$/.exec(part.trim());
    if (m) names.push(m[1].replace(/^"|"$/g, '').toLowerCase());
  }
  return names;
}

const CURVE_BITS: Record<string, number> = { prime256v1: 256, secp384r1: 384, secp521r1: 521 };

export function describeCert(pem: string): CertInfo {
  const cert = parseX509(pem);
  const subject = parseDn(cert.subject);
  const issuer = parseDn(cert.issuer);
  const names = sanNames(cert);
  if (!names.length && subject.CN) names.push(subject.CN.toLowerCase());
  const details = cert.publicKey.asymmetricKeyDetails;
  const type = cert.publicKey.asymmetricKeyType ?? 'rsa';
  const bits = type === 'rsa' ? Number(details?.modulusLength ?? 0) : (CURVE_BITS[details?.namedCurve ?? ''] ?? 0);
  let selfSigned = false;
  try {
    selfSigned = cert.subject === cert.issuer && cert.verify(cert.publicKey);
  } catch {
    /* ignore */
  }
  return {
    subject_cn: subject.CN ?? names[0] ?? '',
    issuer_cn: issuer.CN ?? issuer.O ?? '',
    issuer_org: issuer.O ?? '',
    names: [...new Set(names)],
    serial: cert.serialNumber,
    fingerprint: cert.fingerprint256.replace(/:/g, ''),
    key_type: type,
    key_bits: bits,
    not_before: sqlDate(new Date(cert.validFrom)),
    not_after: sqlDate(new Date(cert.validTo)),
    self_signed: selfSigned,
    is_ca: !!cert.ca,
  };
}

/** Does the certificate cover this host name (SAN / single-label wildcard aware)? */
export function certCoversHost(pem: string, host: string): boolean {
  try {
    return !!new X509Certificate(pem).checkHost(host, { wildcards: true, partialWildcards: false, multiLabelWildcards: false });
  } catch {
    return false;
  }
}

/** Parse + normalise a private key to unencrypted PKCS#8 PEM. Friendly errors for passphrase-protected keys. */
export function normalizePrivateKey(pem: string): { pem: string; key: KeyObject } {
  const text = (pem ?? '').trim();
  if (/ENCRYPTED PRIVATE KEY|Proc-Type:\s*4,ENCRYPTED/.test(text)) {
    throw httpError.badRequest({
      id: 'Kunci privat dilindungi kata sandi. Buka dahulu kata sandinya (openssl rsa -in kunci.pem -out kunci-terbuka.pem) lalu coba lagi.',
      en: 'The private key is passphrase-protected. Remove the passphrase first (openssl rsa -in key.pem -out key-open.pem) and try again.',
    });
  }
  if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) {
    throw httpError.badRequest({
      id: 'Kunci privat tidak valid. Gunakan format PEM (diawali "-----BEGIN PRIVATE KEY-----").',
      en: 'Invalid private key. Use PEM format (starting with "-----BEGIN PRIVATE KEY-----").',
    });
  }
  let key: KeyObject;
  try {
    key = createPrivateKey(text);
  } catch {
    throw httpError.badRequest({
      id: 'Kunci privat tidak dapat dibaca. Pastikan isinya lengkap dan tidak terpotong.',
      en: 'The private key could not be read. Make sure it is complete and not truncated.',
    });
  }
  const type = key.asymmetricKeyType;
  if (type !== 'rsa' && type !== 'ec') {
    throw httpError.badRequest({ id: 'Jenis kunci tidak didukung. Gunakan RSA atau ECDSA.', en: 'Unsupported key type. Use RSA or ECDSA.' });
  }
  const bits = key.asymmetricKeyDetails?.modulusLength ?? 256;
  if (type === 'rsa' && bits < 2048) {
    throw httpError.badRequest({ id: 'Kunci RSA terlalu pendek. Gunakan minimal 2048 bit.', en: 'The RSA key is too short. Use at least 2048 bits.' });
  }
  return { pem: key.export({ type: 'pkcs8', format: 'pem' }).toString(), key };
}

export function keyMatchesCert(certPem: string, key: KeyObject): boolean {
  try {
    return new X509Certificate(certPem).checkPrivateKey(key);
  } catch {
    return false;
  }
}

/** sha256 over the SPKI DER of the public half of a key (hex). */
export function keyFingerprint(key: KeyObject): string {
  const pub = key.type === 'private' ? createPublicKey(key) : key;
  return createHash('sha256').update(pub.export({ type: 'spki', format: 'der' })).digest('hex');
}

export interface ChainResult {
  chain: string[];
  /** true when the chain reaches a self-signed root or at least one intermediate was supplied */
  complete: boolean;
  /** supplied certificates that are not part of this chain */
  unused: number;
}

/** Order the supplied intermediates leaf → root; ignore unrelated ones. */
export function buildChain(leafPem: string, pool: string[]): ChainResult {
  const leaf = parseX509(leafPem);
  const remaining = pool.map((pem) => ({ pem, cert: parseX509(pem) })).filter((c) => c.cert.fingerprint256 !== leaf.fingerprint256);
  const chain: string[] = [];
  let current = leaf;
  let reachedRoot = leaf.subject === leaf.issuer;
  for (let depth = 0; depth < 8 && !reachedRoot; depth++) {
    const idx = remaining.findIndex((c) => current.checkIssued(c.cert) && current.verify(c.cert.publicKey));
    if (idx < 0) break;
    const [next] = remaining.splice(idx, 1);
    chain.push(next.pem);
    current = next.cert;
    reachedRoot = current.subject === current.issuer;
  }
  return { chain, complete: reachedRoot || chain.length > 0, unused: remaining.length };
}

// ------------------------------------------------------------------ generation

export type RsaBits = 2048 | 3072 | 4096;

/** Generate an RSA key (native, async) → PKCS#8 PEM. */
export async function generateRsaKeyPem(bits: RsaBits = 2048): Promise<string> {
  const { privateKey } = await generateKeyPairAsync('rsa', {
    modulusLength: bits,
    publicExponent: 0x10001,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return privateKey;
}

function forgeKey(pem: string): forge.pki.rsa.PrivateKey {
  const pkcs1 = createPrivateKey(pem).export({ type: 'pkcs1', format: 'pem' }).toString();
  return forge.pki.privateKeyFromPem(pkcs1) as forge.pki.rsa.PrivateKey;
}

interface SubjectFields {
  cn: string;
  o?: string;
  ou?: string;
  l?: string;
  st?: string;
  c?: string;
  email?: string;
}

function subjectAttrs(s: SubjectFields) {
  const attrs: forge.pki.CertificateField[] = [{ name: 'commonName', value: s.cn }];
  if (s.o) attrs.push({ name: 'organizationName', value: s.o });
  if (s.ou) attrs.push({ shortName: 'OU', value: s.ou });
  if (s.l) attrs.push({ name: 'localityName', value: s.l });
  if (s.st) attrs.push({ shortName: 'ST', value: s.st });
  if (s.c) attrs.push({ name: 'countryName', value: s.c.toUpperCase() });
  if (s.email) attrs.push({ name: 'emailAddress', value: s.email });
  return attrs;
}

export interface CsrInput {
  keyPem: string;
  commonName: string;
  names: string[];
  organization?: string;
  organizationUnit?: string;
  city?: string;
  state?: string;
  country?: string;
  email?: string;
}

export function createCsr(input: CsrInput): string {
  const priv = forgeKey(input.keyPem);
  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = forge.pki.setRsaPublicKey(priv.n, priv.e);
  csr.setSubject(
    subjectAttrs({
      cn: input.commonName,
      o: input.organization,
      ou: input.organizationUnit,
      l: input.city,
      st: input.state,
      c: input.country,
      email: input.email,
    }),
  );
  csr.setAttributes([
    {
      name: 'extensionRequest',
      extensions: [{ name: 'subjectAltName', altNames: input.names.map((value) => ({ type: 2, value })) }],
    },
  ]);
  csr.sign(priv, forge.md.sha256.create());
  if (!csr.verify()) throw httpError.server({ id: 'Gagal membuat CSR.', en: 'Failed to create the CSR.' });
  return forge.pki.certificationRequestToPem(csr);
}

export interface LeafInput {
  /** private key of the certificate (RSA, PEM) */
  keyPem: string;
  names: string[];
  days: number;
  /** make the certificate start this many days in the past (demo data) */
  backdateDays?: number;
  subject?: Omit<SubjectFields, 'cn'>;
  /** sign with this CA instead of self-signing */
  ca?: { keyPem: string; certPem: string };
}

function serialHex(): string {
  // positive serial: first byte < 0x80
  return '01' + randomBytes(15).toString('hex');
}

/** Create a leaf certificate, self-signed or signed by `ca`. Returns the certificate PEM. */
export function createLeafCertificate(input: LeafInput): string {
  const priv = forgeKey(input.keyPem);
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.setRsaPublicKey(priv.n, priv.e);
  cert.serialNumber = serialHex();
  const now = Date.now();
  cert.validity.notBefore = new Date(now - 5 * 60_000 - (input.backdateDays ?? 0) * 86400_000);
  cert.validity.notAfter = new Date(now + input.days * 86400_000);
  const subject = subjectAttrs({ cn: input.names[0], ...input.subject });
  cert.setSubject(subject);
  const signerKey = input.ca ? forgeKey(input.ca.keyPem) : priv;
  cert.setIssuer(input.ca ? forge.pki.certificateFromPem(input.ca.certPem).subject.attributes : subject);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
    { name: 'extKeyUsage', serverAuth: true, clientAuth: true },
    { name: 'subjectAltName', altNames: input.names.map((value) => ({ type: 2, value })) },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(signerKey, forge.md.sha256.create());
  return forge.pki.certificateToPem(cert);
}

/** Create a self-signed CA certificate (used by the sim-mode fake CA). */
export function createCaCertificate(keyPem: string, cn: string, org: string, days = 3650): string {
  const priv = forgeKey(keyPem);
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.setRsaPublicKey(priv.n, priv.e);
  cert.serialNumber = serialHex();
  cert.validity.notBefore = new Date(Date.now() - 86400_000);
  cert.validity.notAfter = new Date(Date.now() + days * 86400_000);
  const attrs = subjectAttrs({ cn, o: org });
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: true, pathLenConstraint: 0 },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, digitalSignature: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(priv, forge.md.sha256.create());
  return forge.pki.certificateToPem(cert);
}
