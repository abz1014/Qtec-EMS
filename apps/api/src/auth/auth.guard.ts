import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { IS_PUBLIC_KEY } from './auth.decorators';

/** Identity attached to the request by the guard. */
export interface AuthUser {
  id: string;
  username: string;
  role: 'viewer' | 'operator' | 'engineer' | 'admin';
}

/** Identity used when AUTH=off (loopback dev/demo only). */
export const DEV_USER: AuthUser = { id: 'dev', username: 'dev', role: 'engineer' };

/**
 * Global guard. AUTH=off: every request acts as `dev (engineer)`. AUTH=on: deny by default
 * (only @Public() routes pass) until A9 adds session validation and @Roles enforcement here.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ user?: AuthUser }>();
    if ((this.config.auth ?? 'on') === 'off') {
      req.user = DEV_USER;
      return true;
    }
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    throw new UnauthorizedException();
  }
}
