import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import {
  SETTING_CONTRACT_MDI_KW,
  sanctionedLoadOn,
  settingNumber,
  SITE_TIMEZONE,
  zonedParts,
  type SanctionedLoad,
} from '@qtech-ems/contracts';
import type { AppDbService, AppTx } from './app-db.service';

/**
 * Contract maximum demand and sanctioned load are one figure (owner answer N-4, plan item F-4). On a site with one
 * utility connection it is the sanctioned load in force today (site time), and every reader of the setting
 * `contract_mdi_kw` gets it from here. A site with two or more connections has no single sanctioned load: it keeps
 * the stored setting until the owner decides otherwise. SQL Server has no connections and keeps the setting.
 */

/** One lock per site for every change of its connections, so two people saving at once take turns. */
export const BILLING_LOCK = `SELECT pg_advisory_xact_lock(hashtextextended('utility_billing:' || $1, 0))`;

const CONNECTIONS = `SELECT c.id, s.timezone,
  (SELECT COALESCE(json_agg(json_build_object('id', l.id, 'startDate', to_char(l.start_date, 'YYYY-MM-DD'), 'kw', l.kw)
                            ORDER BY l.start_date NULLS FIRST), '[]'::json)
     FROM sanctioned_load l WHERE l.connection_id = c.id) AS loads,
  GREATEST(c.updated_at, c.created_at) AS updated_at
  FROM utility_connection c JOIN public.site s ON s.id = c.site_id WHERE c.site_id = $1`;

interface OnlyConnection {
  id: string;
  loads: SanctionedLoad[];
  /** The value in force today, or null. */
  kw: number | null;
  updatedAt: Date;
}

const siteDate = (timeZone: string | null): string => {
  let p: { y: number; m: number; d: number };
  try {
    p = zonedParts(Date.now(), timeZone || SITE_TIMEZONE);
  } catch {
    p = zonedParts(Date.now(), SITE_TIMEZONE);
  }
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
};

/** The site's connection when it has exactly one, else null. */
export async function onlyConnection(
  db: Pick<AppDbService, 'query'> | AppTx,
  siteId: string,
): Promise<OnlyConnection | null> {
  const rows = await db.query<{
    id: string;
    timezone: string | null;
    loads: SanctionedLoad[];
    updated_at: Date;
  }>(CONNECTIONS, [siteId]);
  const c = rows.length === 1 ? rows[0]! : null;
  if (!c) return null;
  const kw = sanctionedLoadOn(c.loads, siteDate(c.timezone))?.kw ?? null;
  return { id: c.id, loads: c.loads, kw, updatedAt: c.updated_at };
}

/** Stores the setting's row (read only by sites without exactly one connection, and by the QA SQL checks). */
export async function storeContractMdi(tx: AppTx, siteId: string, value: unknown): Promise<void> {
  await tx.execute(
    `INSERT INTO site_setting (site_id, key, value) VALUES ($1, $2, $3)
     ON CONFLICT (site_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [siteId, SETTING_CONTRACT_MDI_KW, JSON.stringify(value)],
  );
}

/**
 * A save of the contract maximum demand (the settings route and the CLI). It writes the sanctioned load only where
 * that cannot change its history: no load yet, or one value "from the beginning". With dated values it refuses.
 */
export async function writeContractMdi(
  tx: AppTx,
  siteId: string,
  value: unknown,
  by: string | null = null,
): Promise<void> {
  await tx.query(BILLING_LOCK, [siteId]);
  const c = await onlyConnection(tx, siteId);
  const next = settingNumber(value);
  if (c && next !== c.kw) {
    const [first, ...more] = c.loads;
    if (more.length > 0 || (first && first.startDate !== null)) {
      throw new ConflictException(
        'The contract maximum demand is the sanctioned load, which has dated values. ' +
          'Change it on the Setup > Utility connection (bill) page.',
      );
    }
    if (next === null) {
      await tx.execute('DELETE FROM sanctioned_load WHERE connection_id = $1', [c.id]);
    } else if (first) {
      await tx.execute(
        'UPDATE sanctioned_load SET kw = $2, updated_at = now(), updated_by = $3 WHERE id = $1',
        [first.id, next, by],
      );
    } else {
      await tx.execute(
        `INSERT INTO sanctioned_load (id, connection_id, kw, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $4)`,
        [randomUUID(), c.id, next, by],
      );
    }
    await tx.execute(
      `UPDATE utility_connection SET revision = revision + 1, updated_at = now(), updated_by = $2
        WHERE id = $1`,
      [c.id, by],
    );
  }
  await storeContractMdi(tx, siteId, value);
}
