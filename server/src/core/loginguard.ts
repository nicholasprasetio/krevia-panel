/**
 * Login guard registry — lets feature modules (e.g. `security`) veto or whitelist panel logins by IP/username
 * without modules/auth knowing about them. A guard throws an HttpError to block the attempt, or returns
 * `{ whitelisted: true }` to exempt the IP from the built-in IP throttle.
 */
import type { FastifyRequest } from 'fastify';

export interface LoginGuardContext {
  ip: string;
  username: string;
  req: FastifyRequest;
}
export interface LoginGuardResult {
  whitelisted?: boolean;
}
export type LoginGuard = (ctx: LoginGuardContext) => LoginGuardResult | void;

const guards = new Map<string, LoginGuard>();

export function registerLoginGuard(name: string, fn: LoginGuard) {
  guards.set(name, fn);
}

/** Run all guards in registration order. Throws when a guard blocks the login. */
export function runLoginGuards(ctx: LoginGuardContext): { whitelisted: boolean } {
  let whitelisted = false;
  for (const fn of guards.values()) {
    const res = fn(ctx);
    if (res?.whitelisted) whitelisted = true;
  }
  return { whitelisted };
}
