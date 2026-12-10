import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { forbidden } from './errors';

export type Role = 'OWNER' | 'CASHIER';

/** The authenticated caller, resolved from the session on every request. */
export interface Actor {
  userId: string;
  username: string;
  fullName: string;
  role: Role;
  sessionId: string;
  /** Outlets this session may touch. null = every outlet (owner). */
  outletIds: string[] | null;
  ip?: string;
}

export const IS_PUBLIC = 'bms:isPublic';
export const ROLES = 'bms:roles';

/** Route needs no session (health, login, logout). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Route restricted to the given roles. Without it, any signed-in user passes the role check. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);

export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext): Actor => {
  return ctx.switchToHttp().getRequest().actor;
});

export const isOwner = (a: Actor) => a.role === 'OWNER';

export function canAccessOutlet(a: Actor, outletId: string): boolean {
  return a.outletIds === null || a.outletIds.includes(outletId);
}

export function assertOutletAccess(a: Actor, outletId: string): void {
  if (!canAccessOutlet(a, outletId)) throw forbidden('You cannot access this outlet.', 'OUTLET_FORBIDDEN');
}

export function assertOwner(a: Actor): void {
  if (!isOwner(a)) throw forbidden('Only the owner can do this.');
}

/**
 * Outlets a list query may cover. If the caller asked for one outlet it must be allowed;
 * otherwise a cashier is limited to their own outlet(s). Returns null for "all outlets".
 */
export function outletScope(a: Actor, requested?: string): string[] | null {
  if (requested) {
    assertOutletAccess(a, requested);
    return [requested];
  }
  return a.outletIds;
}
