import { isFixtureMode } from '../fixtureMode';
import { getMockupData } from '../fixtures/mockup/demo-data';
import { fixtureHierarchyDoc } from '../fixtures/mockup/handlers/topology';
import { fixtureAlarmsSource, w5AlarmsSource, type AlarmsV2Source } from './alarms';
import { groupIncidents } from './incidentModel';
import { withAlloff } from './mockAlloff';
import { json, notFound, type MockHandler } from './types';

const bad = (message: string) => json({ statusCode: 400, error: 'Bad Request', message }, 400);

let fixtureSource: AlarmsV2Source | null = null;
const currentSource = (): AlarmsV2Source =>
  isFixtureMode()
    ? (fixtureSource ??= fixtureAlarmsSource(getMockupData(), fixtureHierarchyDoc()))
    : w5AlarmsSource;

/**
 * `GET /incidents` (keyset on newest first; `open`, `from`, `to`, `limit` 1..200, `cursor`) and
 * `GET /incidents/:id` (with `alarmIds`) and `GET /incidents/:id/alarms` over the same correlator mock the alarm detail uses.
 */
export function createIncidentsHandler(source: () => AlarmsV2Source): MockHandler {
  return ({ path, method, url }) => {
    if (method !== 'GET') return undefined;
    if (path === '/incidents') {
      const q = url.searchParams;
      const limit = q.get('limit') === null ? 50 : Number(q.get('limit'));
      if (!Number.isInteger(limit) || limit < 1 || limit > 200)
        return bad('limit must be between 1 and 200');
      const open = q.get('open');
      if (open !== null && open !== 'true' && open !== 'false')
        return bad('open must be a boolean');
      const from = q.get('from');
      const to = q.get('to');
      const start = Number(q.get('cursor') ?? 0);
      if (!Number.isInteger(start) || start < 0) return bad('invalid cursor');
      const list = groupIncidents(source().alarms()).filter(
        (i) =>
          (open === null || (open === 'true') === (i.endedAt === null)) &&
          (!from || i.startedAt >= from) &&
          (!to || i.startedAt < to),
      );
      const items = list.slice(start, start + limit).map(({ alarmIds: _ids, ...dto }) => {
        void _ids;
        return dto;
      });
      return json({
        items,
        nextCursor: start + limit < list.length ? String(start + limit) : null,
      });
    }
    const many = /^\/incidents\/([^/]+)\/alarms$/.exec(path);
    if (many) {
      const id = decodeURIComponent(many[1]!);
      const all = source().alarms();
      const inc = groupIncidents(all).find((i) => i.id === id);
      if (!inc) return notFound(`incident "${id}" not found`);
      const q = url.searchParams;
      const limit = q.get('limit') === null ? 50 : Number(q.get('limit'));
      if (!Number.isInteger(limit) || limit < 1 || limit > 200)
        return bad('limit must be between 1 and 200');
      const start = Number(q.get('cursor') ?? 0);
      if (!Number.isInteger(start) || start < 0) return bad('invalid cursor');
      const members = all
        .filter((a) => inc.alarmIds.includes(a.id))
        .sort((x, y) => y.startedAt.localeCompare(x.startedAt) || y.id.localeCompare(x.id));
      return json({
        items: members.slice(start, start + limit),
        nextCursor: start + limit < members.length ? String(start + limit) : null,
      });
    }
    const one = /^\/incidents\/([^/]+)$/.exec(path);
    if (one) {
      const id = decodeURIComponent(one[1]!);
      const inc = groupIncidents(source().alarms()).find((i) => i.id === id);
      return inc ? json(inc) : notFound(`incident "${id}" not found`);
    }
    return undefined;
  };
}

export const incidentsHandler: MockHandler = createIncidentsHandler(() =>
  withAlloff(currentSource()),
);
