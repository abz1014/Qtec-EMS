import { Injectable, Logger } from '@nestjs/common';
import type { AuditAction } from '@qtech-ems/contracts';
import { AuditEvent, AuditRepository } from '../app-db/app.repositories';
import type { AuthedRequest } from './auth.guard';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface AuditInput {
  action: AuditAction;
  /** Who did it; defaults to the authenticated user of `req`. */
  actor?: { id: string; username: string } | null;
  targetType?: string;
  targetId?: string;
  /** Small JSON object. Never put passwords, tokens or hashes in here. */
  detail?: Record<string, unknown>;
}

/** Best-effort audit trail: a failing audit write is logged and never breaks the request. */
@Injectable()
export class AuditService {
  private readonly log = new Logger('Audit');

  constructor(private readonly repo: AuditRepository) {}

  /** Whose name is on the newest audit row of a target; undefined when there is none or it cannot be read. */
  async lastActor(targetType: string, targetId: string): Promise<string | undefined> {
    try {
      const [last] = await this.repo.list({ targetType, targetId, limit: 1 });
      return last?.actorName ?? undefined;
    } catch {
      return undefined;
    }
  }

  /** The row for `e`, for a repository that writes it in the same transaction as the change. */
  event(req: AuthedRequest | null, e: AuditInput): AuditEvent {
    const actor = e.actor === undefined ? (req?.user ?? null) : e.actor;
    return {
      action: e.action,
      // The AUTH=off dev identity ("dev") is not a user row: store the name only.
      actorId: actor && UUID.test(actor.id) ? actor.id : null,
      actorName: actor?.username ?? null,
      targetType: e.targetType ?? null,
      targetId: e.targetId ?? null,
      detail: e.detail ?? {},
      ip: req?.ip ?? null,
    };
  }

  async record(req: AuthedRequest | null, e: AuditInput): Promise<void> {
    try {
      await this.repo.record(this.event(req, e));
    } catch (err) {
      this.log.warn(`audit write failed (${e.action}): ${(err as Error).message}`);
    }
  }
}
