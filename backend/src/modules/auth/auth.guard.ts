import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC, ROLES, Role } from '../../common/actor';
import { forbidden, unauthorized } from '../../common/errors';
import { AuthService } from './auth.service';
import { CSRF_HEADER, CSRF_VALUE, readSessionToken } from './session-cookie';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global guard: every route requires a valid session cookie unless marked @Public().
 * State-changing requests (including sign-in) must also carry the anti-CSRF header.
 * Role checks (@Roles) run here too, on the server, regardless of what the UI shows.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<{ method: string; headers: Record<string, string | undefined>; ip?: string; actor?: unknown }>();
    if (!SAFE_METHODS.has(req.method) && req.headers[CSRF_HEADER] !== CSRF_VALUE) {
      throw forbidden('Request blocked: missing anti-forgery header.', 'CSRF_CHECK_FAILED');
    }

    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const token = readSessionToken(req.headers['cookie']);
    if (!token) throw unauthorized();
    const actor = await this.auth.validateSession(token, req.ip);
    req.actor = actor;

    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES, targets);
    if (roles && !roles.includes(actor.role)) throw forbidden();
    return true;
  }
}
