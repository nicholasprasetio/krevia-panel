/**
 * S3-compatible object storage client: AWS Signature Version 4 (node:crypto + fetch), single PUT for small files
 * and multipart upload for large ones. Works with AWS S3, MinIO, Wasabi, Backblaze B2, Cloudflare R2, IDCloudHost, ...
 */
import { createHash, createHmac } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface S3Config {
  endpoint?: string;
  region: string;
  bucket: string;
  prefix?: string;
  access_key: string;
  secret_key: string;
  path_style?: boolean;
}

/** Mutable so tests can exercise multipart with tiny files. Real S3 requires parts >= 5 MiB (except the last). */
export const s3Tuning = { multipartThreshold: 100 * 1024 * 1024, partSize: 64 * 1024 * 1024, retries: 3, retryDelayMs: 500 };

export class S3Error extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const sha256hex = (d: string | Buffer) => createHash('sha256').update(d).digest('hex');
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data, 'utf8').digest();
export const EMPTY_SHA256 = sha256hex('');

/** RFC 3986 percent-encoding as required by SigV4. */
export const uriEncode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
export const encodePath = (p: string) => p.split('/').map(uriEncode).join('/');

export interface SignInput {
  method: string;
  /** host header value (host[:port]) */
  host: string;
  /** already percent-encoded absolute path */
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  payloadHash: string;
  accessKey: string;
  secretKey: string;
  region: string;
  service?: string;
  date?: Date;
}

/** Returns the headers (including Authorization, x-amz-date, x-amz-content-sha256) to send. */
export function signV4(i: SignInput): Record<string, string> {
  const date = i.date ?? new Date();
  const amzDate = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const service = i.service ?? 's3';
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(i.headers ?? {})) headers[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' ');
  headers.host = i.host;
  headers['x-amz-date'] = amzDate;
  headers['x-amz-content-sha256'] = i.payloadHash;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${headers[n]}\n`).join('');
  const signedHeaders = names.join(';');
  const query = Object.entries(i.query ?? {})
    .map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonical = [i.method.toUpperCase(), i.path, query, canonicalHeaders, signedHeaders, i.payloadHash].join('\n');
  const scope = `${day}/${i.region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonical)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${i.secretKey}`, day), i.region), service), 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(toSign, 'utf8').digest('hex');
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${i.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return headers;
}

const xmlUnescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const tag = (xml: string, name: string) => {
  const r = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return r ? xmlUnescape(r[1]) : '';
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class S3Client {
  cfg: S3Config;
  constructor(cfg: S3Config) {
    this.cfg = cfg;
  }

  /** Full object key (prefix + key) without leading slash. */
  objectKey(key: string): string {
    const prefix = (this.cfg.prefix ?? '').replace(/^\/+|\/+$/g, '');
    return [prefix, key.replace(/^\/+/, '')].filter(Boolean).join('/');
  }

  private target(objKey: string): { url: URL; host: string; path: string } {
    const { endpoint, bucket, region } = this.cfg;
    let origin: string;
    let p: string;
    let pathStyle = this.cfg.path_style ?? !!endpoint;
    if (!endpoint) {
      origin = pathStyle ? `https://s3.${region}.amazonaws.com` : `https://${bucket}.s3.${region}.amazonaws.com`;
    } else {
      const u = new URL(endpoint);
      origin = pathStyle ? u.origin : `${u.protocol}//${bucket}.${u.host}`;
    }
    p = pathStyle ? `/${encodePath(bucket)}${objKey ? `/${encodePath(objKey)}` : ''}` : `/${encodePath(objKey)}`;
    const url = new URL(origin + p);
    return { url, host: url.host, path: p };
  }

  async request(method: string, objKey: string, o: { query?: Record<string, string>; body?: Buffer; headers?: Record<string, string>; payloadHash?: string; okStatus?: number[] } = {}): Promise<Response> {
    const t = this.target(objKey);
    const payloadHash = o.payloadHash ?? (o.body ? sha256hex(o.body) : EMPTY_SHA256);
    let last: unknown;
    for (let attempt = 0; attempt <= s3Tuning.retries; attempt++) {
      const headers = signV4({ method, host: t.host, path: t.path, query: o.query, headers: o.headers, payloadHash, accessKey: this.cfg.access_key, secretKey: this.cfg.secret_key, region: this.cfg.region });
      const { host: _host, ...send } = headers;
      const qs = Object.entries(o.query ?? {}).map(([k, v]) => `${uriEncode(k)}=${uriEncode(v)}`).join('&');
      try {
        const res = await fetch(t.url.origin + t.path + (qs ? `?${qs}` : ''), { method, headers: send, body: o.body ? new Uint8Array(o.body) : undefined, redirect: 'manual', signal: AbortSignal.timeout(30 * 60_000) });
        if (res.status >= 500 && attempt < s3Tuning.retries) {
          await res.arrayBuffer().catch(() => {});
          await sleep(s3Tuning.retryDelayMs * 2 ** attempt);
          continue;
        }
        if (!(o.okStatus ?? [200, 204]).includes(res.status)) {
          const text = await res.text().catch(() => '');
          throw new S3Error(res.status, tag(text, 'Code') || `HTTP${res.status}`, tag(text, 'Message') || res.statusText || `HTTP ${res.status}`);
        }
        return res;
      } catch (e) {
        last = e;
        if (e instanceof S3Error) throw e;
        if (attempt < s3Tuning.retries) await sleep(s3Tuning.retryDelayMs * 2 ** attempt);
      }
    }
    throw last instanceof Error ? last : new Error(String(last));
  }

  async putFile(localFile: string, key: string, opts: { onProgress?: (bytes: number, total: number) => void } = {}): Promise<void> {
    const objKey = this.objectKey(key);
    const size = (await fsp.stat(localFile)).size;
    if (size <= s3Tuning.multipartThreshold) {
      const body = await fsp.readFile(localFile);
      await this.request('PUT', objKey, { body, headers: { 'content-type': 'application/gzip' } });
      opts.onProgress?.(size, size);
      return;
    }
    const partSize = Math.max(s3Tuning.partSize, Math.ceil(size / 9000));
    const init = await this.request('POST', objKey, { query: { uploads: '' }, headers: { 'content-type': 'application/gzip' } });
    const uploadId = tag(await init.text(), 'UploadId');
    if (!uploadId) throw new S3Error(502, 'NoUploadId', 'The server did not return an upload id');
    const parts: { n: number; etag: string }[] = [];
    const fh = await fsp.open(localFile, 'r');
    try {
      let n = 0;
      for (let off = 0; off < size; off += partSize) {
        n++;
        const len = Math.min(partSize, size - off);
        const buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, off);
        const res = await this.request('PUT', objKey, { query: { partNumber: String(n), uploadId }, body: buf });
        parts.push({ n, etag: res.headers.get('etag') ?? '' });
        opts.onProgress?.(Math.min(size, off + len), size);
      }
      const xml = `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.n}</PartNumber><ETag>${xmlEscape(p.etag)}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
      const done = await this.request('POST', objKey, { query: { uploadId }, body: Buffer.from(xml), headers: { 'content-type': 'application/xml' } });
      const text = await done.text();
      if (/<Error>/.test(text)) throw new S3Error(500, tag(text, 'Code'), tag(text, 'Message'));
    } catch (e) {
      await this.request('DELETE', objKey, { query: { uploadId }, okStatus: [200, 204, 404] }).catch(() => {});
      throw e;
    } finally {
      await fh.close();
    }
  }

  async getFile(key: string, localFile: string): Promise<void> {
    const res = await this.request('GET', this.objectKey(key), { okStatus: [200] });
    await fsp.mkdir(path.dirname(localFile), { recursive: true });
    const tmp = `${localFile}.partial`;
    try {
      await pipeline(Readable.fromWeb(res.body as any), fs.createWriteStream(tmp, { mode: 0o600 }));
      await fsp.rename(tmp, localFile);
    } catch (e) {
      await fsp.rm(tmp, { force: true });
      throw e;
    }
  }

  async deleteObject(key: string): Promise<void> {
    await this.request('DELETE', this.objectKey(key), { okStatus: [200, 204, 404] });
  }

  async list(prefix: string, max = 1000): Promise<{ key: string; size: number; modified: string }[]> {
    const out: { key: string; size: number; modified: string }[] = [];
    const base = this.objectKey('');
    let token = '';
    do {
      const q: Record<string, string> = { 'list-type': '2', prefix: base ? `${base}/${prefix.replace(/^\/+/, '')}` : prefix.replace(/^\/+/, '') };
      if (token) q['continuation-token'] = token;
      const res = await this.request('GET', '', { query: q, okStatus: [200] });
      const xml = await res.text();
      for (const c of xml.match(/<Contents>[\s\S]*?<\/Contents>/g) ?? []) {
        const k = tag(c, 'Key');
        out.push({ key: base && k.startsWith(`${base}/`) ? k.slice(base.length + 1) : k, size: Number(tag(c, 'Size')) || 0, modified: tag(c, 'LastModified') });
      }
      token = tag(xml, 'IsTruncated') === 'true' ? tag(xml, 'NextContinuationToken') : '';
    } while (token && out.length < max);
    return out;
  }

  /** HEAD bucket: verifies credentials + bucket access. */
  async head(): Promise<void> {
    await this.request('HEAD', '', { okStatus: [200] });
  }
}
