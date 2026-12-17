import path from 'node:path';

/**
 * Dewacloud (Virtuozzo/Jelastic) and similar platforms log in as root with a key they placed in
 * `/root/.ssh` when the VM was created (`authorized_keys`, `id_rsa`, and the rest). The SSH Gate
 * and dashboard Web SSH use that key. Nothing in the panel may create, truncate, or replace those files.
 */
export function isPlatformSshPath(file: string): boolean {
  const norm = path.posix.normalize(file).replace(/\/+$/, '') || '/';
  return norm === '/root/.ssh' || norm.startsWith('/root/.ssh/');
}

export function assertNotPlatformSsh(file: string): void {
  if (isPlatformSshPath(file)) {
    throw new Error(`Refusing to write ${path.posix.normalize(file)}: /root/.ssh is reserved for platform SSH access`);
  }
}

/** True for any account's `authorized_keys` (hosting homes included). */
export function isAuthorizedKeysPath(file: string): boolean {
  return path.posix.normalize(file).endsWith('/.ssh/authorized_keys');
}
