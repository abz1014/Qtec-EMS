import type { INestApplication } from '@nestjs/common';
import { UserRepository } from '../app-db/app.repositories';
import { AppConfig } from '../config';

/**
 * Refuses to serve a non-loopback API (API_ALLOW_REMOTE=1) that nobody can log in to or that has no
 * authentication. Call after the app is created and before listen().
 */
export async function assertRemoteReady(app: INestApplication, config: AppConfig): Promise<void> {
  if (!config.allowRemote) return;
  if ((config.auth ?? 'on') === 'off') {
    throw new Error('API_ALLOW_REMOTE=1 requires AUTH=on');
  }
  const admins = await app.get(UserRepository).countActiveAdmins();
  if (admins === 0) {
    throw new Error(
      'API_ALLOW_REMOTE=1 requires at least one active admin user. Create one with: ' +
        'pnpm --filter @qtech-ems/api cli users add <username> --role admin',
    );
  }
}
