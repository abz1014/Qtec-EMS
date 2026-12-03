import { Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';

/**
 * argon2id, 64 MiB / 3 passes / 1 lane (the OWASP "stronger" profile; the library default of 19 MiB /
 * 2 passes verifies in about 6 ms on the dev PC, too cheap against an offline attack on a stolen
 * database). About 40 ms on the dev PC, well inside the 300 ms login budget. Hashes created with other
 * parameters still verify (the parameters are stored in the hash).
 */
export const ARGON2_OPTIONS = { memoryCost: 65_536, timeCost: 3, parallelism: 1 } as const;

@Injectable()
export class PasswordService {
  private dummy: Promise<string> | undefined;

  hash(password: string): Promise<string> {
    return hash(password, ARGON2_OPTIONS);
  }

  async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }

  /** Burn the same CPU time as a real check so unknown usernames are not distinguishable by timing. */
  async verifyDummy(password: string): Promise<void> {
    this.dummy ??= hash('ems-timing-equalizer', ARGON2_OPTIONS);
    await this.verify(await this.dummy, password);
  }
}
