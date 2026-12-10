import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE, roleAtLeast } from '@qtech-ems/contracts';
import type { FastifyRequest } from 'fastify';
import { AppConfig, isLoopbackHost } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { Role } from '../app-db/app.repositories';
import { BACKGROUND_ROUTE_KEY, IS_PUBLIC_KEY, ROLES_KEY } from './auth.decorators';
import { AuthService } from './auth.service';

/** Identity attached to the request by the guard. */
export interface AuthUser {
  id: string;
  username: string;
  displayName?: string;
  role: Role;
}

/** The session behind the request (absent when AUTH=off). */
export interface AuthSession {
  id: string;
  tokenHash: string;
}

export type AuthedRequest = FastifyRequest & { user?: AuthUser; session?: AuthSession };

/** Identity used when AUTH=off (loopback dev/demo only). */
export const DEV_USER: AuthUser = {
  id: 'dev',
  username: 'dev',
  displayName: 'dev',
  role: 'engineer',
};

/** Sent by the web app on automatic refreshes: they must not count as user activity. */
export const BACKGROUND_HEADER = 'x-background';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global guard, deny by default. AUTH=off: every request acts as `dev (engineer)`. AUTH=on:
 *  1. state-changing requests need `X-EMS-CSRF: 1` and a same-origin Origin (403 otherwise, also for
 *     public routes);
 *  2. @Public() routes pass;
 *  3. everything else needs a valid ems_session cookie (401), then the @Roles/@Requires minimum (403).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    if ((this.config.auth ?? 'on') === 'off') {
      // No login in this mode, so the browser's same-origin rules are the only protection:
      // a page on another site (CSRF) or a rebound DNS name (Host is not loopback) must not drive it.
      this.checkLoopbackHost(req);
      if (!SAFE_METHODS.has(req.method.toUpperCase())) this.checkOrigin(req);
      req.user = DEV_USER;
      return true;
    }

    if (!SAFE_METHODS.has(req.method.toUpperCase())) this.checkCsrf(req);

    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;

    const token = (req.cookies as Record<string, string | undefined> | undefined)?.[SESSION_COOKIE];
    // An automatic poll marks itself `X-Background: 1`; only safe (read) methods may, so a write always counts.
    // @BackgroundRoute() routes (the live stream) are always background.
    const background =
      SAFE_METHODS.has(req.method.toUpperCase()) &&
      (req.headers[BACKGROUND_HEADER] === '1' ||
        this.reflector.getAllAndOverride<boolean>(BACKGROUND_ROUTE_KEY, targets) === true);
    const ctx = await this.auth.authenticate(token, background);
    if (!ctx) throw new UnauthorizedException();
    req.user = {
      id: ctx.user.id,
      username: ctx.user.username,
      displayName: ctx.user.displayName,
      role: ctx.user.role,
    };
    req.session = { id: ctx.session.id, tokenHash: ctx.session.tokenHash };

    const minimum = this.reflector.getAllAndOverride<Role | undefined>(ROLES_KEY, targets);
    if (minimum && !roleAtLeast(ctx.user.role, minimum)) {
      throw new ForbiddenException('Insufficient role');
    }
    return true;
  }

  private checkCsrf(req: FastifyRequest): void {
    if (req.headers[CSRF_HEADER] !== CSRF_VALUE) {
      throw new ForbiddenException(`Missing ${CSRF_HEADER} header`);
    }
    this.checkOrigin(req);
  }

  /** A present Origin must name this very host (browsers always send it on cross-site writes). */
  private checkOrigin(req: FastifyRequest): void {
    const origin = req.headers.origin;
    if (origin === undefined) return;
    let host: string | null = null;
    try {
      host = new URL(origin).host;
    } catch {
      /* malformed Origin is rejected below */
    }
    if (host === null || host !== req.headers.host) {
      throw new ForbiddenException('Cross-origin request rejected');
    }
  }

  /** AUTH=off serves loopback names only (DNS-rebinding defence). */
  private checkLoopbackHost(req: FastifyRequest): void {
    let hostname = '';
    try {
      hostname = new URL(`http://${req.headers.host ?? ''}`).hostname;
    } catch {
      /* rejected below */
    }
    if (!isLoopbackHost(hostname)) throw new ForbiddenException('Host not allowed');
  }
}
