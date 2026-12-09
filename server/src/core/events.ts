/**
 * In-process event bus for hosting lifecycle events. Modules subscribe through the
 * `hooks` field of their ModuleDef (preferred) or by calling on() in init().
 *
 * Handlers run sequentially in module order. A failing handler does not stop the
 * others; its error is returned by emit() so callers can surface warnings.
 */
import type { AccountRow, DomainRow, UserRow } from './types.ts';

export interface EventMap {
  'account.created': { account: AccountRow; password?: string };
  'account.updated': { account: AccountRow; changes: Record<string, unknown> };
  'account.suspended': { account: AccountRow; reason: string };
  'account.unsuspended': { account: AccountRow };
  /** Fired before an account is removed: delete everything the module created for it. */
  'account.deleting': { account: AccountRow };
  'account.deleted': { account: AccountRow };
  'account.package_changed': { account: AccountRow; oldPackageId: number | null; newPackageId: number | null };
  'account.password_changed': { account: AccountRow; password: string };
  'domain.created': { domain: DomainRow; account: AccountRow };
  'domain.updated': { domain: DomainRow; account: AccountRow; changes: Record<string, unknown> };
  /** Fired before a domain is removed. */
  'domain.deleting': { domain: DomainRow; account: AccountRow };
  'domain.deleted': { domain: DomainRow; account: AccountRow };
  'user.created': { user: UserRow };
  'user.deleting': { user: UserRow };
}

export type EventName = keyof EventMap;
export type EventHandler<K extends EventName> = (payload: EventMap[K]) => void | Promise<void>;

interface Entry {
  source: string;
  handler: (payload: any) => void | Promise<void>;
}

const handlers = new Map<EventName, Entry[]>();

export function on<K extends EventName>(event: K, handler: EventHandler<K>, source = 'core') {
  const list = handlers.get(event) ?? [];
  list.push({ source, handler });
  handlers.set(event, list);
}

export interface EmitError {
  source: string;
  event: EventName;
  message: string;
}

export async function emit<K extends EventName>(event: K, payload: EventMap[K]): Promise<EmitError[]> {
  const errors: EmitError[] = [];
  for (const { source, handler } of handlers.get(event) ?? []) {
    try {
      await handler(payload);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[event ${event}] handler from "${source}" failed:`, err);
      errors.push({ source, event, message });
    }
  }
  return errors;
}
