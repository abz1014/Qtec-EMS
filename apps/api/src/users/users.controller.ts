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
} from '@nestjs/common';
import {
  AuditPage,
  CreateUserRequestSchema,
  RevokeSessionsResponse,
  SetPasswordRequestSchema,
  UpdateUserRequestSchema,
  UserDto,
} from '@qtech-ems/contracts';
import { AuditRepository } from '../app-db/app.repositories';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { formatIssues } from '../common/zod';
import { UsersService, toUserDto } from './users.service';

@Controller()
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly audit: AuditService,
    private readonly auditRepo: AuditRepository,
  ) {}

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
    const user = await this.users.create(parsed.data);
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
    const revoked = await this.users.resetPassword(id, parsed.data.password);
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
  async auditLog(
    @Query('limit') limit?: string,
    @Query('before') before?: string,
  ): Promise<AuditPage> {
    const n = limit === undefined ? 100 : Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 500) {
      throw new BadRequestException('limit must be an integer 1-500');
    }
    if (before !== undefined && !/^\d{1,18}$/.test(before)) {
      throw new BadRequestException('before must be an audit event id');
    }
    const rows = await this.auditRepo.list(n, before);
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
}
