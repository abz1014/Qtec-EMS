import { Client } from 'pg';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const ins = (id: string, ruleId: string | null, device: string, level = '', phase = 'NULL') =>
  `INSERT INTO app.alarm (id, site_id, rule_id, kind, device_id, priority, state, started_at, direction, level, extreme_value, extreme_phase)
   VALUES ('${id}', 's1', ${ruleId ? `'${ruleId}'` : 'NULL'}, 'voltage_ln', '${device}', 'high', 'active', now(), 'low', '${level}', 180, ${phase})`;
const u = (n: number) =>
  `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;

describe('alarm schema v2 (migration 0009)', () => {
  let fixture: Fixture;
  let c: Client;
  beforeAll(async () => {
    fixture = await createFixture(adminDsn as string);
    c = new Client({ connectionString: fixture.dsn });
    await c.connect();
  });
  afterAll(async () => {
    await c.end();
    await fixture.drop();
  });

  it('allows one active alarm per rule, device and level', async () => {
    await c.query(ins(u(1), u(9), 'mtr-10', 'lo', `'L2'`));
    await expect(c.query(ins(u(2), u(9), 'mtr-10', 'lo'))).rejects.toThrow(/alarm_active_key/);
    await c.query(ins(u(3), u(9), 'mtr-10', 'lolo'));
  });

  it('treats a NULL rule_id as equal (same as SQL Server)', async () => {
    await c.query(ins(u(4), null, 'mtr-11'));
    await expect(c.query(ins(u(5), null, 'mtr-11'))).rejects.toThrow(/alarm_active_key/);
  });

  it('restricts extreme_phase to L1, L2, L3', async () => {
    await expect(c.query(ins(u(6), u(8), 'mtr-10', '', `'L4'`))).rejects.toThrow(
      /alarm_extreme_phase_check/,
    );
  });
});
