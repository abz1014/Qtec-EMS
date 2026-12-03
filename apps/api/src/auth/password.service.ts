import { Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';

/** argon2id (the @node-rs/argon2 default algorithm and parameters). */
@Injectable()
export class PasswordService {
  private dummy: Promise<string> | undefined;

  hash(password: string): Promise<string> {
    return hash(password);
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
    this.dummy ??= hash('ems-timing-equalizer');
    await this.verify(await this.dummy, password);
  }
}
