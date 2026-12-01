import { Client } from 'pg';

/**
 * Seed history data on top of createFixture(): device hist-1 with an analog tag, three counter
 * tags, minute aggregates, counter readings (with a reset), computed energy and events.
 * All timestamps lie in March 2025 so no wall-clock dependency exists.
 */
export async function seedHistory(dsn: string): Promise<void> {
  const c = new Client({ connectionString: dsn });
  await c.connect();
  try {
    // Background jobs (policies, energy recompute) must not touch the seeded data.
    await c.query(
      `SELECT alter_job(job_id, scheduled => false)
         FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );

    await c.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ('hist-1', 's1', 'History meter', 'generic', 20, 'tcp1', true)`,
    );
    await c.query(
      `INSERT INTO tag (device_id, key, unit, is_counter) VALUES
         ('hist-1', 'p_total',  'W',    false),
         ('hist-1', 'e_import', 'Wh',   true),
         ('hist-1', 'e_export', 'Wh',   true),
         ('hist-1', 'e_react',  'VARh', true)`,
    );

    // 180 minutes of analog data from 2025-03-10T00:00Z; minute 5 is a comm failure.
    await c.query(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT t0 + i * INTERVAL '1 minute', t.id,
              CASE WHEN i = 5 THEN NULL ELSE 100 + i END,
              CASE WHEN i = 5 THEN NULL ELSE 99 + i END,
              CASE WHEN i = 5 THEN NULL ELSE 101 + i END,
              CASE WHEN i = 5 THEN 0 ELSE 6 END, 6,
              CASE WHEN i = 5 THEN 2 ELSE 0 END
         FROM generate_series(0, 179) AS i
         CROSS JOIN (SELECT TIMESTAMPTZ '2025-03-10T00:00:00Z' AS t0) AS s
         CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'hist-1' AND key = 'p_total') t`,
    );
    await c.query(
      `CALL refresh_continuous_aggregate('sample_1h', '2025-03-01T00:00:00Z'::timestamptz, '2025-03-20T00:00:00Z'::timestamptz)`,
    );
    await c.query(
      `CALL refresh_continuous_aggregate('sample_1d', '2025-03-01T00:00:00Z'::timestamptz, '2025-03-20T00:00:00Z'::timestamptz)`,
    );

    // e_import: one reading per minute for the whole Asia/Karachi day 2025-03-11 (+1 closing reading).
    await c.query(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT TIMESTAMPTZ '2025-03-10T19:00:00Z' + i * INTERVAL '1 minute', t.id, 10000 + 10 * i, 0
         FROM generate_series(0, 1440) AS i
         CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'hist-1' AND key = 'e_import') t`,
    );
    // e_export: counter reset between 06:04 and 06:05 on 2025-03-12; e_react: same without reset.
    await c.query(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT TIMESTAMPTZ '2025-03-12T06:00:00Z' + i * INTERVAL '1 minute', t.id,
              CASE WHEN i < 5 THEN 1000 + 10 * i ELSE 5 + 10 * (i - 5) END, 0
         FROM generate_series(0, 9) AS i
         CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'hist-1' AND key = 'e_export') t`,
    );
    await c.query(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT TIMESTAMPTZ '2025-03-12T06:00:00Z' + i * INTERVAL '1 minute', t.id, 500 + 10 * i, 0
         FROM generate_series(0, 9) AS i
         CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'hist-1' AND key = 'e_react') t`,
    );
    await c.query(
      `SELECT ems_compute_energy('2025-03-10T00:00:00Z'::timestamptz, '2025-03-13T00:00:00Z'::timestamptz)`,
    );
    for (const cagg of ['energy_1h', 'energy_1d']) {
      await c.query(
        `CALL refresh_continuous_aggregate('${cagg}', '2025-03-01T00:00:00Z'::timestamptz, '2025-03-20T00:00:00Z'::timestamptz)`,
      );
    }

    // 30 events on hist-1, three per distinct minute (identical timestamps exercise the id
    // tie-break), plus three microsecond-apart events and one service-level event.
    await c.query(
      `INSERT INTO event (id, time, device_id, kind, detail)
       SELECT ('00000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid,
              TIMESTAMPTZ '2025-03-10T00:00:00Z' + (i / 3) * INTERVAL '1 minute',
              'hist-1',
              (ARRAY['comm_fail', 'comm_restored', 'counter_reset'])[1 + i % 3],
              jsonb_build_object('n', i, 'nested', jsonb_build_object('ok', i % 2 = 0))
         FROM generate_series(1, 30) AS i`,
    );
    await c.query(
      `INSERT INTO event (id, time, device_id, kind, detail) VALUES
         ('00000000-0000-0000-0001-000000000001', '2025-03-10T00:30:00.000001Z', 'hist-1', 'tick', '{}'),
         ('00000000-0000-0000-0001-000000000002', '2025-03-10T00:30:00.000002Z', 'hist-1', 'tick', '{}'),
         ('00000000-0000-0000-0001-000000000003', '2025-03-10T00:30:00.000003Z', 'hist-1', 'tick', '{}'),
         ('00000000-0000-0000-0002-000000000001', '2025-03-10T12:00:00.123456Z', NULL, 'service_start', '{"version": "1"}')`,
    );
  } finally {
    await c.end();
  }
}
