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

/** Index just past the bracket that closes the one at `open` (naive: no brackets inside strings here). */
function matchClose(text: string, open: number): number {
  const pairs: Record<string, string> = { '(': ')', '{': '}' };
  const o = text[open]!;
  const c = pairs[o]!;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === o) depth++;
    else if (text[i] === c && --depth === 0) return i + 1;
  }
  return text.length;
}

/** The method body that belongs to the verb decorator ending at `from`: up to the method's closing brace. */
export function methodBody(cls: string, from: number): string {
  const name = /\n\s*(?:(?:public|private|protected|async)\s+)*[A-Za-z_]\w*\s*\(/.exec(
    cls.slice(from),
  );
  if (!name) return '';
  const paren = from + name.index + name[0].length - 1;
  const afterParams = matchClose(cls, paren);
  // The body brace is the first `{` after the parameter list that does not open a return type.
  let open = afterParams;
  for (; open < cls.length; open++) {
    if (cls[open] !== '{') continue;
    const before = cls.slice(afterParams, open).trimEnd().slice(-1);
    if (before !== ':' && before !== '<' && before !== ',' && before !== '|' && before !== '&')
      break;
  }
  return cls.slice(open, matchClose(cls, open));
}

export function scanSource(text: string, file = ''): Handler[] {
  const out: Handler[] = [];
  // One chunk per @Controller class.
  const classes = text.split(/(?=@Controller\()/).filter((c) => c.startsWith('@Controller('));
  for (const cls of classes) {
    const prefix = /^@Controller\((?:'([^']*)')?\)/.exec(cls)?.[1] ?? '';
    for (const m of cls.matchAll(/@(Get|Post|Put|Patch|Delete)\((?:'([^']*)')?\)/g)) {
      out.push({
        route: `${m[1]!.toUpperCase()} ${joinPath(prefix, m[2] ?? '')}`,
        file,
        audited: /audit\.record\(/.test(methodBody(cls, m.index! + m[0].length)),
      });
    }
  }
  return out;
}

function scan(): Handler[] {
  return controllerFiles(join(__dirname, '..', 'src')).flatMap((file) =>
    scanSource(readFileSync(file, 'utf8'), file),
  );
}

describe('audit scanner', () => {
  const src = `
@Controller('things')
export class ThingsController {
  @Post()
  @Requires('x.write')
  async create(@Req() req: { user?: unknown }, @Body() b: unknown): Promise<{ ok: boolean }> {
    await this.svc.create(b);
    return { ok: true };
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    await this.audit.record(req, { action: 'thing_delete' });
    return { ok: true };
  }

  /** Not a route, but it audits: must not count for the handler above. */
  private async note(req: unknown) {
    await this.audit.record(req, { action: 'unrelated' });
  }
}
`;
  it('slices each handler at its own closing brace', () => {
    const h = scanSource(src);
    expect(h.map((x) => [x.route, x.audited])).toEqual([
      ['POST /things', false],
      ['DELETE /things/:id', true],
    ]);
  });
  it('does not credit a trailing private method to the last handler', () => {
    const last = scanSource(
      src.replace("    await this.audit.record(req, { action: 'thing_delete' });\n", ''),
    );
    expect(last.find((x) => x.route === 'DELETE /things/:id')?.audited).toBe(false);
  });
});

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
