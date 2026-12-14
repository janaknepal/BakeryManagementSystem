import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Actor, CurrentActor, Public } from '../../common/actor';
import { ZodPipe } from '../../common/zod.pipe';
import { CONFIG, type AppConfig } from '../../config';
import { AuthService } from './auth.service';
import { zNewPassword } from '../../common/passwords';
import { clearedSessionCookie, readSessionToken, sessionCookie } from './session-cookie';

const loginSchema = z.object({
  /** Employee ID (e.g. EMP002) or username. */
  identifier: z.string().trim().min(1, 'Enter your Employee ID or username').max(50),
  password: z.string().min(1, 'Enter your password').max(200),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password').max(200),
  newPassword: zNewPassword,
});

const uuid = new ParseUUIDPipe({ version: '4' });

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private get cookieOpts() {
    return { secure: this.config.cookieSecure };
  }

  /** Sets a fresh HttpOnly session cookie. The token itself is never returned in the body. */
  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body(new ZodPipe(loginSchema)) body: z.infer<typeof loginSchema>, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const prior = readSessionToken(req.headers.cookie);
    const { token, expiresAt, user } = await this.auth.login(body.identifier, body.password, req.ip, prior);
    reply.header('set-cookie', sessionCookie(token, expiresAt, this.cookieOpts));
    reply.header('cache-control', 'no-store');
    return { user, expiresAt };
  }

  @Get('me')
  me(@CurrentActor() actor: Actor, @Res({ passthrough: true }) reply: FastifyReply) {
    reply.header('cache-control', 'no-store');
    return this.auth.me(actor);
  }

  /** Public so that a browser holding an expired cookie can always clear it. */
  @Public()
  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const token = readSessionToken(req.headers.cookie);
    if (token) await this.auth.logoutByToken(token, req.ip);
    reply.header('set-cookie', clearedSessionCookie(this.cookieOpts));
    return { ok: true };
  }

  /** Any signed-in user changes their own password. Other sessions of that user are signed out. */
  @Post('password')
  @HttpCode(200)
  async changePassword(@CurrentActor() actor: Actor, @Body(new ZodPipe(changePasswordSchema)) body: z.infer<typeof changePasswordSchema>) {
    await this.auth.changeOwnPassword(actor, body.currentPassword, body.newPassword);
    return { ok: true };
  }

  @Get('sessions')
  sessions(@CurrentActor() actor: Actor) {
    return this.auth.listSessions(actor);
  }

  @Post('sessions/:id/revoke')
  @HttpCode(200)
  async revokeSession(@CurrentActor() actor: Actor, @Param('id', uuid) id: string) {
    await this.auth.revokeSession(actor, id);
    return { ok: true };
  }
}
