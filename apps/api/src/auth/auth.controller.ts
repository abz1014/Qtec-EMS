import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import {
  LoginRequestSchema,
  MeResponse,
  SESSION_COOKIE,
  SessionInfo,
  permissionsForRole,
} from '@qtech-ems/contracts';
import type { FastifyReply } from 'fastify';
import { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { Public } from './auth.decorators';
import { ABSOLUTE_MS, AuthService } from './auth.service';
import { AuthedRequest, DEV_USER } from './auth.guard';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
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
      if (r.reason === 'throttled') {
        reply.header('retry-after', '900');
        throw new UnauthorizedException('Too many attempts, try again later');
      }
      throw new UnauthorizedException('Invalid username or password');
    }
    reply.setCookie(SESSION_COOKIE, r.token, {
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
      secure: Boolean(this.config.tlsCertFile || this.config.tlsOffload),
      maxAge: Math.floor(ABSOLUTE_MS / 1000),
    });
    reply.header('cache-control', 'no-store');
    return this.me(r.user);
  }

  @Post('logout')
  @HttpCode(204)
  async logout(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    if (req.session) await this.auth.logout(req.session.id);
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
