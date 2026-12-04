import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DEV_USER, type AuthedRequest } from '../auth/auth.guard';
import { parseIfMatch } from '../hierarchy/hierarchy.service';
import type { AckWho } from './alarms.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Ids are lowercase uuids; anything else cannot exist (404, never a database error). */
export const idParam = (id: string): string => {
  if (!UUID.test(id)) throw new NotFoundException(`"${id}" not found`);
  return id;
};

/** Rule ids are uuids or the key of a built-in rule (`sys.comm_lost`). */
export const ruleIdParam = (id: string): string => {
  if (!UUID.test(id) && !/^sys\.[a-z_]{1,40}$/.test(id)) {
    throw new NotFoundException(`"${id}" not found`);
  }
  return id;
};

/** `If-Match: <revision>` (optional): null when absent, 400 when malformed. */
export function optionalIfMatch(header: string | undefined): number | null {
  if (header === undefined) return null;
  const n = parseIfMatch(header);
  if (n === null) throw new BadRequestException('If-Match must be a revision number');
  return n;
}

export function whoAcks(req: AuthedRequest): AckWho {
  const user = req.user ?? DEV_USER;
  return {
    by: user.displayName ?? user.username,
    actorId: UUID.test(user.id) ? user.id : null,
  };
}
