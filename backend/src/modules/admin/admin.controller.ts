import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Actor, CurrentActor, Roles } from '../../common/actor';
import { ZodPipe, zBool, zId, zOptText, zPage } from '../../common/zod.pipe';
import { AdminService } from './admin.service';

const password = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(200)
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), 'Use letters and numbers');

const createOutletSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,16}$/, '2-16 letters or digits'),
  name: z.string().trim().min(1).max(120),
  type: z.enum(['MAIN', 'SECONDARY']),
  address: zOptText(255),
  phone: zOptText(32),
});
const updateOutletSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  address: zOptText(255),
  phone: zOptText(32),
  isActive: z.boolean().optional(),
});
const employeeId = z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,20}$/, '3-20 letters, digits or dashes (e.g. EMP003)');
const createUserSchema = z.object({
  /** Optional: the next free EMPnnn number is assigned when left out. */
  employeeId: employeeId.optional(),
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,50}$/, '3-50 letters, digits, dot, dash or underscore'),
  fullName: z.string().trim().min(1).max(120),
  role: z.enum(['OWNER', 'CASHIER']),
  password,
  outletIds: z.array(zId).max(20).default([]),
});
const updateUserSchema = z.object({
  employeeId: employeeId.optional(),
  fullName: z.string().trim().min(1).max(120).optional(),
  isActive: z.boolean().optional(),
  outletIds: z.array(zId).max(20).optional(),
});
const auditQuery = zPage.extend({ entityType: zOptText(40), entityId: zOptText(64) });
const uuid = new ParseUUIDPipe({ version: '4' });

@Controller()
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('outlets/directory')
  outletDirectory() {
    return this.admin.outletDirectory();
  }

  @Get('outlets')
  outlets(@CurrentActor() actor: Actor) {
    return this.admin.listOutlets(actor);
  }

  @Roles('OWNER')
  @Post('outlets')
  createOutlet(@CurrentActor() actor: Actor, @Body(new ZodPipe(createOutletSchema)) body: z.infer<typeof createOutletSchema>) {
    return this.admin.createOutlet(actor, body);
  }

  @Roles('OWNER')
  @Patch('outlets/:id')
  updateOutlet(@CurrentActor() actor: Actor, @Param('id', uuid) id: string, @Body(new ZodPipe(updateOutletSchema)) body: z.infer<typeof updateOutletSchema>) {
    return this.admin.updateOutlet(actor, id, body);
  }

  @Roles('OWNER')
  @Get('users')
  users() {
    return this.admin.listUsers();
  }

  @Roles('OWNER')
  @Post('users')
  createUser(@CurrentActor() actor: Actor, @Body(new ZodPipe(createUserSchema)) body: z.infer<typeof createUserSchema>) {
    return this.admin.createUser(actor, body);
  }

  @Roles('OWNER')
  @Patch('users/:id')
  updateUser(@CurrentActor() actor: Actor, @Param('id', uuid) id: string, @Body(new ZodPipe(updateUserSchema)) body: z.infer<typeof updateUserSchema>) {
    return this.admin.updateUser(actor, id, body);
  }

  @Roles('OWNER')
  @Post('users/:id/password')
  @HttpCode(200)
  async resetPassword(@CurrentActor() actor: Actor, @Param('id', uuid) id: string, @Body(new ZodPipe(z.object({ password }))) body: { password: string }) {
    await this.admin.resetPassword(actor, id, body.password);
    return { ok: true };
  }

  @Roles('OWNER')
  @Get('audit-logs')
  auditLogs(@Query(new ZodPipe(auditQuery)) q: z.infer<typeof auditQuery>) {
    return this.admin.listAudit(q);
  }

  @Get('notifications')
  notifications(@CurrentActor() actor: Actor, @Query(new ZodPipe(z.object({ unreadOnly: zBool.default(false) }))) q: { unreadOnly: boolean }) {
    return this.admin.listNotifications(actor, q.unreadOnly);
  }

  @Post('notifications/read')
  @HttpCode(200)
  async markRead(@CurrentActor() actor: Actor, @Body(new ZodPipe(z.object({ ids: z.array(zId).max(100).optional() }))) body: { ids?: string[] }) {
    await this.admin.markNotificationsRead(actor, body.ids);
    return { ok: true };
  }
}
