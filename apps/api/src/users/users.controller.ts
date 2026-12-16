import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  AUDIT_EXPORT_MAX_ROWS,
  toSiteIso,
  AuditListQuery,
  AuditListQuerySchema,
  AuditPage,
  CreateUserRequestSchema,
  RevokeSessionsResponse,
  SetPasswordRequestSchema,
  UpdateUserRequestSchema,
  UserDto,
} from '@qtech-ems/contracts';
import type { FastifyReply } from 'fastify';
import { Readable } from 'node:stream';
import { AuditFilter, AuditRepository } from '../app-db/app.repositories';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import {
  PasswordHistoryUnavailableError,
  PasswordPolicyError,
} from '../auth/password-policy.service';
import type { AuthedRequest } from '../auth/auth.guard';
import { formatIssues } from '../common/zod';
import { auditCsvChunks } from './audit-csv';
import { UsersService, toUserDto } from './users.service';

@Controller()
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly audit: AuditService,
    private readonly auditRepo: AuditRepository,
  ) {}

  /** Records a policy refusal (the reason code only, never the password) and rethrows the error. */
  private async auditRejection(
    req: AuthedRequest,
    targetId: string | undefined,
    err: unknown,
  ): Promise<never> {
    if (err instanceof PasswordPolicyError || err instanceof PasswordHistoryUnavailableError) {
      await this.audit.record(req, {
        action: 'password_policy_rejected',
        targetType: 'user',
        targetId,
        detail: { reason: err.reason },
      });
    }
    throw err;
  }

  @Get('users')
  @Requires('users.manage')
  async list(): Promise<UserDto[]> {
    return (await this.users.list()).map(toUserDto);
  }

  @Post('users')
  @Requires('users.manage')
  async create(@Body() body: unknown, @Req() req: AuthedRequest): Promise<UserDto> {
    const parsed = CreateUserRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const user = await this.users
      .create(parsed.data)
      .catch((err) => this.auditRejection(req, undefined, err));
    await this.audit.record(req, {
      action: 'user_create',
      targetType: 'user',
      targetId: user.id,
      detail: { username: user.username, role: user.role },
    });
    return toUserDto(user);
  }

  @Patch('users/:id')
  @Requires('users.manage')
  async update(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<UserDto> {
    const parsed = UpdateUserRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const r = await this.users.update(req.user?.id ?? '', id, parsed.data);
    await this.audit.record(req, {
      action: 'user_update',
      targetType: 'user',
      targetId: id,
      detail: { ...r.changes, sessionsRevoked: r.sessionsRevoked },
    });
    return toUserDto(r.user);
  }

  @Post('users/:id/password')
  @HttpCode(204)
  @Requires('users.manage')
  async setPassword(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<void> {
    const parsed = SetPasswordRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const revoked = await this.users
      .resetPassword(id, parsed.data.password)
      .catch((err) => this.auditRejection(req, id, err));
    await this.audit.record(req, {
      action: 'user_password_reset',
      targetType: 'user',
      targetId: id,
      detail: { sessionsRevoked: revoked },
    });
  }

  @Delete('users/:id/sessions')
  @Requires('users.manage')
  async revokeSessions(
    @Param('id') id: string,
    @Req() req: AuthedRequest,
  ): Promise<RevokeSessionsResponse> {
    const revoked = await this.users.revokeSessions(id);
    await this.audit.record(req, {
      action: 'user_sessions_revoke',
      targetType: 'user',
      targetId: id,
      detail: { sessionsRevoked: revoked },
    });
    return { revoked };
  }

  @Get('audit')
  @Requires('audit.read')
  async auditLog(@Query() query: Record<string, unknown>): Promise<AuditPage> {
    const q = this.parseAuditQuery(query);
    const n = q.limit;
    const rows = await this.auditRepo.list(this.toFilter(q, n));
    return {
      events: rows.map((r) => ({
        id: r.id,
        time: r.time.toISOString(),
        action: r.action,
        actorId: r.actorId,
        actorName: r.actorName,
        targetType: r.targetType,
        targetId: r.targetId,
        detail: r.detail ?? {},
        ip: r.ip,
      })),
      nextBefore: rows.length === n ? rows[rows.length - 1].id : null,
    };
  }

  /** CSV of the filtered log (newest first), at most AUDIT_EXPORT_MAX_ROWS rows. `limit` is ignored. */
  @Get('audit/export')
  @Requires('audit.read')
  async auditExport(
    @Req() req: AuthedRequest,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<StreamableFile> {
    const q = this.parseAuditQuery(query);
    await this.audit.record(req, {
      action: 'audit_export',
      targetType: 'audit',
      detail: {
        from: q.from ?? null,
        to: q.to ?? null,
        actions: q.action ?? null,
        actor: q.actor ?? null,
        targetType: q.targetType ?? null,
        targetId: q.targetId ?? null,
        maxRows: AUDIT_EXPORT_MAX_ROWS,
      },
    });
    const csv = auditCsvChunks(
      this.auditRepo,
      (before, limit) => this.toFilter({ ...q, before: before ?? q.before }, limit),
      AUDIT_EXPORT_MAX_ROWS,
    );
    const stamp = toSiteIso(Date.now()).slice(0, 10).replace(/-/g, '');
    reply.header('Cache-Control', 'no-store');
    return new StreamableFile(Readable.from(csv), {
      type: 'text/csv; charset=utf-8',
      disposition: `attachment; filename="audit-${stamp}.csv"`,
    });
  }

  private parseAuditQuery(query: Record<string, unknown>): AuditListQuery {
    const parsed = AuditListQuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const q = parsed.data;
    if (q.from && q.to && Date.parse(q.from) >= Date.parse(q.to)) {
      throw new BadRequestException('from must be earlier than to');
    }
    return q;
  }

  private toFilter(q: AuditListQuery, limit: number): AuditFilter {
    return {
      from: q.from ? new Date(q.from) : undefined,
      to: q.to ? new Date(q.to) : undefined,
      actions: q.action,
      actor: q.actor,
      targetType: q.targetType,
      targetId: q.targetId,
      beforeId: q.before,
      limit,
    };
  }
}
