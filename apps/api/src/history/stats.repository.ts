import { NotImplementedException } from '@nestjs/common';

/** Which aggregate table a stats query reads. */
export type StatsSource = '1m' | '1h';

export interface StatsRecord {
  tag_id: number;
  min: number | null;
  max: number | null;
  avg: number | null;
  /** Good samples behind `avg`: the weight when the parts of a place are put together (F-11). */
  n?: number;
  /** Bucket start of the lowest / highest value (minute when source is 1m, else the hour). */
  min_at: Date | null;
  max_at: Date | null;
}

/** One (window, tag) maximum of `windowMax`; `w` is the index into the windows passed in. */
export interface WindowMaxRecord {
  w: number;
  tag_id: number;
  max: number | null;
  /** Bucket start of the highest value (minute when source is 1m, else the hour). */
  max_at: Date | null;
}

/**
 * Min / max (with time) / average per analog tag over [from, to). Separate from HistoryRepository so
 * B1.6 and B3.1 do not touch the same file. PostgreSQL implementation: pg-stats.repository.ts.
 *
 * T-SQL equivalent for a future MSSQL engine (ids via STRING_SPLIT or a table-valued parameter):
 *
 *   SELECT s.tag_id, MIN(s.[min]) AS [min], MAX(s.[max]) AS [max],
 *          SUM(s.[avg] * s.n_good) / NULLIF(SUM(s.n_good), 0) AS [avg]
 *     FROM sample_1m AS s
 *    WHERE s.tag_id IN (SELECT value FROM STRING_SPLIT(@tag_ids, ','))
 *      AND s.bucket >= @from AND s.bucket < @to AND s.n_good > 0
 *    GROUP BY s.tag_id;
 *   -- minAt: TOP 1 bucket per tag ORDER BY [min] ASC, bucket ASC (CROSS APPLY); maxAt: ORDER BY [max] DESC, bucket ASC.
 */
/** What the demand readings of one tag add up to in one site month; it changes when a reading is added or changed. */
export interface MonthDemandRecord {
  month: Date;
  tag_id: number;
  /** The tag's unit: a corrected one changes the figures without a new reading. */
  unit: string | null;
  max: number;
  n_good: number;
  total: number;
}

export abstract class StatsRepository {
  /** Per tag of these keys (all devices) and site month, over `[from, to)`, from `sample_1d`. */
  abstract demandByMonth(keys: string[], from: Date, to: Date): Promise<MonthDemandRecord[]>;
  abstract stats(
    tagIds: number[],
    from: Date,
    to: Date,
    source: StatsSource,
  ): Promise<StatsRecord[]>;
  /**
   * `stats(...)` maximum and its time for many windows in one round trip: for every window `[from, to)` and every
   * tag that has data, the same `max` / `max_at` that `stats(tagIds, from, to, source)` returns for that window.
   * Windows without data for a tag produce no row.
   */
  abstract windowMax(
    tagIds: number[],
    windows: ReadonlyArray<{ from: Date; to: Date }>,
    source: StatsSource,
  ): Promise<WindowMaxRecord[]>;
  /** `refineMinute` for many (tag, hour, value) triples in one round trip; same order, null where it finds none. */
  abstract refineMinutes(
    items: ReadonlyArray<{ tagId: number; hour: Date; value: number }>,
  ): Promise<Array<Date | null>>;
  /**
   * Narrows an hour bucket to the minute holding the extreme value (`which`), reading sample_1m.
   * Returns null when no 1-minute row matches (retention expired).
   */
  abstract refineMinute(
    tagId: number,
    hour: Date,
    which: 'min' | 'max',
    value: number,
  ): Promise<Date | null>;
}

/** Used when DB_ENGINE has no stats implementation: answers 501 with a clear message. */
export class UnsupportedStatsRepository extends StatsRepository {
  constructor(private readonly engine: string) {
    super();
  }

  private fail(): never {
    throw new NotImplementedException(
      `device stats are not implemented for DB_ENGINE "${this.engine}" (PostgreSQL only)`,
    );
  }

  stats(): Promise<StatsRecord[]> {
    return this.fail();
  }

  demandByMonth(): Promise<MonthDemandRecord[]> {
    return this.fail();
  }

  refineMinute(): Promise<Date | null> {
    return this.fail();
  }

  windowMax(): Promise<WindowMaxRecord[]> {
    return this.fail();
  }

  refineMinutes(): Promise<Array<Date | null>> {
    return this.fail();
  }
}
