import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ChangePasswordRequestSchema,
  LoginRequestSchema,
  MeResponse,
  SESSION_COOKIE,
  SessionInfo,
  permissionsForRole,
} from '@qtech-ems/contracts';
import type { FastifyReply } from 'fastify';
import { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { formatIssues } from '../common/zod';
import { LiveRelayService } from '../live/live-relay.service';
import { AuditService } from './audit.service';
import { Public } from './auth.decorators';
import { AuthService } from './auth.service';
import { PasswordHistoryUnavailableError, PasswordPolicyError } from './password-policy.service';
import { AuthedRequest, DEV_USER } from './auth.guard';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly live: LiveRelayService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private get authOn(): boolean {
    return (this.config.auth ?? 'on') === 'on';
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<MeResponse> {
    if (!this.authOn) throw new NotFoundException('Authentication is disabled (AUTH=off)');
    const parsed = LoginRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('username and password are required');
    const r = await this.auth.login(
      parsed.data.username,
      parsed.data.password,
      req.ip ?? null,
      req.headers['user-agent'] ?? null,
    );
    if (!r.ok) {
      // The typed username is only recorded when it is a real account (it may be a mistyped password).
      await this.audit.record(req, {
        action: r.reason === 'locked' || r.lockedNow ? 'login_locked' : 'login_fail',
        actor: r.user ? { id: r.user.id, username: r.user.username } : null,
        targetType: r.user ? 'user' : undefined,
        targetId: r.user?.id,
        detail: {
          reason: r.user ? r.reason : r.reason === 'throttled' ? 'throttled' : 'unknown_user',
        },
      });
      if (r.reason === 'throttled') {
        reply.header('retry-after', '900');
        throw new UnauthorizedException('Too many attempts, try again later');
      }
      throw new UnauthorizedException('Invalid username or password');
    }
    await this.audit.record(req, {
      action: 'login_ok',
      actor: { id: r.user.id, username: r.user.username },
      targetType: 'session',
      targetId: r.session.id,
    });
    this.setSessionCookie(reply, r.token);
    reply.header('cache-control', 'no-store');
    return this.me(r.user);
  }

  private setSessionCookie(reply: FastifyReply, token: string): void {
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
      secure: Boolean(this.config.tlsCertFile || this.config.tlsOffload),
      maxAge: Math.floor(this.auth.absoluteMs / 1000),
    });
  }

  @Post('logout')
  @HttpCode(204)
  async logout(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    if (req.session) {
      await this.auth.logout(req.session.id);
      void this.live.revalidateSessions(); // the other tabs of this session must not go on showing live data
      await this.audit.record(req, {
        action: 'logout',
        targetType: 'session',
        targetId: req.session.id,
      });
    }
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  @Get('me')
  meRoute(@Req() req: AuthedRequest, @Res({ passthrough: true }) reply: FastifyReply): MeResponse {
    reply.header('cache-control', 'no-store');
    return this.me(req.user ?? DEV_USER);
  }

  @Get('sessions')
  async sessions(@Req() req: AuthedRequest): Promise<SessionInfo[]> {
    if (!req.session || !req.user) return [];
    const list = await this.auth.listSessions(req.user.id);
    return list.map((s) => ({
      id: s.id,
      createdAt: s.createdAt.toISOString(),
      lastSeenAt: s.lastSeenAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      ip: s.ip,
      userAgent: s.userAgent,
      current: s.id === req.session?.id,
    }));
  }

  /** Revoke one of your own sessions (404 when it is not yours). */
  @Delete('sessions/:id')
  @HttpCode(204)
  async revoke(@Param('id') id: string, @Req() req: AuthedRequest): Promise<void> {
    if (!req.user || !(await this.auth.revokeOwn(req.user.id, id))) {
      throw new NotFoundException('Session not found');
    }
    void this.live.revalidateSessions();
    await this.audit.record(req, { action: 'session_revoke', targetType: 'session', targetId: id });
  }

  /**
   * Change your own password. Every session of yours is revoked and this response carries a fresh
   * session cookie (the old token is dead, so a leaked one cannot outlive the change).
   */
  @Post('password')
  @HttpCode(204)
  async changePassword(
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    if (!this.authOn || !req.user || !req.session) {
      throw new NotFoundException('Authentication is disabled (AUTH=off)');
    }
    const parsed = ChangePasswordRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    let r: Awaited<ReturnType<AuthService['changePassword']>>;
    try {
      r = await this.auth.changePassword(
        req.user.id,
        req.session.id,
        parsed.data.currentPassword,
        parsed.data.newPassword,
        req.ip ?? null,
        req.headers['user-agent'] ?? null,
        this.audit.event(req, {
          action: 'password_change',
          targetType: 'user',
          targetId: req.user.id,
        }),
      );
    } catch (err) {
      if (err instanceof PasswordPolicyError || err instanceof PasswordHistoryUnavailableError) {
        await this.audit.record(req, {
          action: 'password_policy_rejected',
          targetType: 'user',
          targetId: req.user.id,
          detail: { reason: err.reason },
        });
      }
      throw err;
    }
    if (!r.ok) {
      if (r.reason === 'throttled') {
        reply.header('retry-after', '900');
        // not 401: the caller is signed in, and stays signed in
        throw new HttpException('Too many attempts, try again later', 429);
      }
      if (r.reason === 'changed') {
        throw new ConflictException(
          'Your account was changed while you were saving, so your password was not changed. Sign in again.',
        );
      }
      if (r.reason === 'bad_current' && r.user) {
        await this.audit.record(req, {
          action: r.locked ? 'login_locked' : 'login_fail',
          targetType: 'user',
          targetId: r.user.id,
          detail: { reason: r.locked ? 'locked' : 'invalid', via: 'password_change' },
        });
      }
      throw new BadRequestException('Current password is incorrect');
    }
    // Live views of the ended sessions close now, without holding up this answer. Those of the asking session close
    // when the new one is first used: only then is it sure that the browser has its cookie and can connect again.
    void this.live.revalidateSessions(req.session.tokenHash);
    this.auth.onFirstUse(r.token, () => void this.live.revalidateSessions());
    this.setSessionCookie(reply, r.token);
    reply.header('cache-control', 'no-store');
  }

  private me(user: {
    id: string;
    username: string;
    displayName?: string;
    role: MeResponse['user']['role'];
  }): MeResponse {
    return {
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName ?? user.username,
        role: user.role,
      },
      permissions: permissionsForRole(user.role),
      authEnabled: this.authOn,
    };
  }
}
