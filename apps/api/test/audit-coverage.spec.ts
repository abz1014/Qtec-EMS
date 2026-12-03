/**
 * G4, audited-writes guard: every non-GET route in ROUTE_ACCESS must map to a controller method that calls
 * `audit.record(...)`, or be listed in audit-allowlist.ts with a written reason. Read-only POSTs (for example
 * rule or report previews) are allowlisted by the task that adds them. Static scan of the controller sources,
 * so it needs no database.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ROUTE_ACCESS } from '@qtech-ems/contracts';
import { AUDIT_ALLOWLIST } from './audit-allowlist';

interface Handler {
  route: string;
  file: string;
  audited: boolean;
}

function controllerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return controllerFiles(p);
    return n.endsWith('.controller.ts') ? [p] : [];
  });
}

const joinPath = (...parts: string[]) =>
  '/' +
  parts
    .map((p) => p.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');

function scan(): Handler[] {
  const out: Handler[] = [];
  for (const file of controllerFiles(join(__dirname, '..', 'src'))) {
    const text = readFileSync(file, 'utf8');
    // One chunk per @Controller class.
    const classes = text.split(/(?=@Controller\()/).slice(1);
    for (const cls of classes) {
      const prefix = /^@Controller\((?:'([^']*)')?\)/.exec(cls)?.[1] ?? '';
      const verbs = [...cls.matchAll(/@(Get|Post|Put|Patch|Delete)\((?:'([^']*)')?\)/g)];
      verbs.forEach((m, i) => {
        const body = cls.slice(m.index!, verbs[i + 1]?.index ?? cls.length);
        out.push({
          route: `${m[1]!.toUpperCase()} ${joinPath(prefix, m[2] ?? '')}`,
          file,
          audited: /\baudit\.record\(/.test(body),
        });
      });
    }
  }
  return out;
}

describe('audited-writes guard (G4)', () => {
  const handlers = scan();
  const writes = Object.keys(ROUTE_ACCESS).filter((k) => !k.startsWith('GET '));

  it('finds a controller method for every write route', () => {
    const known = new Set(handlers.map((h) => h.route));
    expect(writes.filter((w) => !known.has(w))).toEqual([]);
  });

  it('every write route audits or is allowlisted with a reason', () => {
    const byRoute = new Map(handlers.map((h) => [h.route, h]));
    const missing = writes.filter((w) => !byRoute.get(w)?.audited && !AUDIT_ALLOWLIST[w]);
    expect(missing).toEqual([]);
  });

  it('the allowlist has no stale entries and every reason is written', () => {
    const byRoute = new Map(handlers.map((h) => [h.route, h]));
    const problems: string[] = [];
    for (const [route, reason] of Object.entries(AUDIT_ALLOWLIST)) {
      if (!writes.includes(route)) problems.push(`${route} is not a write route in ROUTE_ACCESS`);
      if (reason.trim().length <= 10) problems.push(`${route} needs a written reason`);
      if (byRoute.get(route)?.audited)
        problems.push(`${route} audits in the controller; remove it from the allowlist`);
    }
    expect(problems).toEqual([]);
  });
});
