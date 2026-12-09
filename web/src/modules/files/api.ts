import {
  Archive, File as FileIcon, FileAudio, FileCode, FileImage, FileText, FileVideo, Folder, FolderSymlink, Link2, Database, FileSpreadsheet,
  type LucideIcon,
} from 'lucide-react';
import { t } from '@/lib/i18n';

/** One entry of GET /files/list (docs/api/files.md). */
export interface Entry {
  name: string;
  path: string;
  type: 'dir' | 'file' | 'link';
  size: number;
  mtime: string;
  mtime_ms: number;
  mode: string;
  perms: string;
  /** null for folders and unknown types. */
  mime: string | null;
  kind: string;
  editable: boolean;
  hidden: boolean;
  target?: string;
  broken?: boolean;
}

export interface Crumb { name: string; path: string }

export interface ListResult {
  path: string;
  parent: string | null;
  breadcrumbs: Crumb[];
  items: Entry[];
  total: number;
  page: number;
  perPage: number;
  pages: number;
  folders: number;
  files: number;
}

export interface TreeNode { name: string; path: string; has_children: boolean }

export interface TrashItem { id: number; name: string; original_path: string; is_dir: boolean; size: number; deleted_at: string }

export interface Ftp {
  id: number;
  name: string;
  domain: string;
  login: string;
  directory: string;
  quota_mb: number;
  status: 'active' | 'suspended' | string;
  created_at: string;
}

export interface FtpSession {
  pid: number;
  login: string;
  state: string;
  file: string | null;
  peer: string;
  elapsed_seconds: number;
  local_port: number;
  current_bytes: number;
  total_bytes: number;
  percent: number;
  account_id?: number;
}

export interface PrivacyUser { id: number; username: string; created_at: string }
export interface Priv {
  id: number;
  path: string;
  label: string;
  enabled: boolean;
  protected: boolean;
  users: PrivacyUser[];
  locations: { domain: string; url: string }[];
  created_at: string;
  updated_at: string;
}

export const filesBase = (accountId: number | string) => `/api/accounts/${accountId}/files`;
export const accountBase = (accountId: number | string) => `/api/accounts/${accountId}`;

// ---------------------------------------------------------------- path helpers
export function joinPath(...parts: string[]): string {
  return parts
    .join('/')
    .split('/')
    .filter(Boolean)
    .join('/');
}
export function parentOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}
export function baseName(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? path : path.slice(i + 1);
}
export function displayPath(path: string): string {
  return path ? `~/${path}` : '~';
}
export function stripArchiveExt(name: string): string {
  return name.replace(/\.(tar\.gz|tgz|zip|tar)$/i, '');
}
export function isArchive(e: Pick<Entry, 'name' | 'type'>): boolean {
  return e.type === 'file' && /\.(zip|tar\.gz|tgz|tar)$/i.test(e.name);
}
export function isImage(e: Pick<Entry, 'mime' | 'kind'>): boolean {
  return e.kind === 'image' || (e.mime ?? '').startsWith('image/');
}
export function isPreviewable(e: Pick<Entry, 'mime' | 'kind' | 'name'>): 'image' | 'video' | 'audio' | 'pdf' | null {
  const mime = e.mime ?? '';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime === 'application/pdf' || /\.pdf$/i.test(e.name)) return 'pdf';
  return null;
}

/** Start a browser download of an API URL (content-disposition: attachment) without leaving the SPA. */
export function startDownload(url: string, filename?: string): void {
  const a = document.createElement('a');
  a.href = url;
  if (filename) a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function downloadUrl(accountId: number | string, path: string, inline = false): string {
  const qs = new URLSearchParams({ path });
  if (inline) qs.set('inline', '1');
  return `${filesBase(accountId)}/download?${qs.toString()}`;
}

// ---------------------------------------------------------------- icons
const KIND_ICON: Record<string, LucideIcon> = {
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  archive: Archive,
  code: FileCode,
  text: FileText,
  document: FileText,
  pdf: FileText,
  sheet: FileSpreadsheet,
  database: Database,
};

export function iconFor(e: Pick<Entry, 'type' | 'kind' | 'name' | 'broken'>): LucideIcon {
  if (e.type === 'dir') return Folder;
  if (e.type === 'link') return e.broken ? Link2 : FolderSymlink;
  if (KIND_ICON[e.kind]) return KIND_ICON[e.kind]!;
  if (/\.(php|js|ts|tsx|jsx|css|html|htm|json|xml|py|sh|sql|yml|yaml|conf|htaccess|ini|env)$/i.test(e.name)) return FileCode;
  if (/\.(zip|tar|gz|tgz|rar|7z)$/i.test(e.name)) return Archive;
  if (/\.(txt|md|log|csv)$/i.test(e.name)) return FileText;
  return FileIcon;
}

export function iconTone(e: Pick<Entry, 'type' | 'kind'>): string {
  if (e.type === 'dir') return 'text-primary-text';
  if (e.type === 'link') return 'text-info';
  switch (e.kind) {
    case 'image': return 'text-success';
    case 'archive': return 'text-warning';
    case 'code': return 'text-info';
    case 'video':
    case 'audio': return 'text-danger';
    default: return 'text-fg-muted';
  }
}

// ---------------------------------------------------------------- permissions
export const PERM_BITS = [
  { who: 'owner', label: () => t('Pemilik', 'Owner'), shift: 6 },
  { who: 'group', label: () => t('Grup', 'Group'), shift: 3 },
  { who: 'public', label: () => t('Publik', 'Public'), shift: 0 },
] as const;

export function octalToNumber(oct: string): number {
  return /^[0-7]{3,4}$/.test(oct) ? parseInt(oct, 8) & 0o777 : 0;
}
export function numberToOctal(n: number): string {
  return (n & 0o777).toString(8).padStart(3, '0');
}

/** Short Indonesian/English description of a mode for hints. */
export function describeMode(oct: string): string {
  switch (oct.replace(/^0/, '')) {
    case '644': return t('Umum untuk file: pemilik bisa mengubah, semua orang bisa membaca.', 'Typical for files: owner can edit, everyone can read.');
    case '755': return t('Umum untuk folder dan skrip: pemilik bisa mengubah, semua orang bisa membuka.', 'Typical for folders and scripts: owner can edit, everyone can open.');
    case '600': return t('Pribadi: hanya pemilik yang bisa membaca dan mengubah.', 'Private: only the owner can read and edit.');
    case '700': return t('Pribadi: hanya pemilik yang punya akses.', 'Private: only the owner has access.');
    case '777': return t('Berbahaya: siapa saja bisa mengubah. Hindari kecuali benar-benar perlu.', 'Dangerous: anyone can modify. Avoid unless truly needed.');
    default: return '';
  }
}

/** Parse a "hosting" error code/field text into a short helper for inline messages. */
export function entryKindLabel(e: Pick<Entry, 'type'>): string {
  return e.type === 'dir' ? t('folder', 'folder') : t('file', 'file');
}
