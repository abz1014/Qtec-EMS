import { HealthController } from './health.controller';

describe('GET /health: alarm write queue (System Health)', () => {
  const reply = { code: jest.fn() } as never;
  const db = { ping: async () => true } as never;
  const live = { status: () => 'up' } as never;

  it('reports queued, coalesced, dropped and dead-lettered writes', async () => {
    const alarms = {
      writeStats: () => ({
        queued: 3,
        coalesced: 41,
        extremesMerged: 5,
        dropped: 2,
        deadLetters: 1,
      }),
    };
    const body = await new HealthController(db, live, alarms as never).health(reply);
    expect(body).toMatchObject({
      status: 'ok',
      alarmWrites: { queued: 3, coalesced: 41, extremesMerged: 5, dropped: 2, deadLetters: 1 },
    });
  });

  it('leaves the field out when the alarm engine is not running', async () => {
    const body = await new HealthController(db, live).health(reply);
    expect(body).not.toHaveProperty('alarmWrites');
  });
});
