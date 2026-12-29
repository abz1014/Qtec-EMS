import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { DEVICE_SETTING_FIELDS, DEVICE_SETTING_MAX, ROUTE_ACCESS } from '@qtech-ems/contracts';

/** Base file plus one fragment per feature (`openapi/<feature>.yaml`, each with a `paths` map). */
function loadMerged(): { paths: Record<string, Record<string, unknown>>; dup: string[] } {
  const base = parse(readFileSync(join(__dirname, '..', 'openapi.yaml'), 'utf8'));
  const paths: Record<string, Record<string, unknown>> = { ...base.paths };
  const dup: string[] = [];
  const dir = join(__dirname, '..', 'openapi');
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.yaml'))) {
    const frag = parse(readFileSync(join(dir, f), 'utf8')) as {
      paths?: Record<string, Record<string, unknown>>;
    };
    for (const [p, item] of Object.entries(frag.paths ?? {})) {
      if (paths[p]) dup.push(`${f}: ${p}`);
      paths[p] = { ...(paths[p] ?? {}), ...item };
    }
  }
  return { paths, dup };
}

const HTTP = ['get', 'put', 'post', 'delete', 'patch'];

describe('openapi.yaml', () => {
  const doc = parse(readFileSync(join(__dirname, '..', 'openapi.yaml'), 'utf8'));

  it('documents exactly the routes in ROUTE_ACCESS (paths and methods, :p mapped to {p})', () => {
    const { paths, dup } = loadMerged();
    expect(dup).toEqual([]);
    const documented = Object.entries(paths)
      .flatMap(([p, item]) =>
        Object.keys(item)
          .filter((m) => HTTP.includes(m))
          .map((m) => `${m.toUpperCase()} ${p}`),
      )
      .sort();
    const registered = Object.keys(ROUTE_ACCESS)
      .map((k) => k.replace(/:([A-Za-z]+)/g, '{$1}'))
      .sort();
    expect(documented).toEqual(registered);
  });

  it('documents exactly the keys PUT /devices/{id}/settings takes, with their bounds', () => {
    const put = loadMerged().paths['/devices/{id}/settings'].put as {
      requestBody: {
        content: { 'application/json': { schema: { properties: Record<string, unknown> } } };
      };
    };
    const props = put.requestBody.content['application/json'].schema.properties;
    expect(Object.keys(props).sort()).toEqual(Object.values(DEVICE_SETTING_FIELDS).sort());
    for (const [key, max] of Object.entries(DEVICE_SETTING_MAX)) {
      expect({ key, max: (props[key] as { maximum?: number }).maximum }).toEqual({ key, max });
    }
  });

  it('lists no value twice in any enum', () => {
    const twice: unknown[] = [];
    const walk = (node: unknown): void => {
      if (node === null || typeof node !== 'object') return;
      for (const [key, v] of Object.entries(node)) {
        if (key === 'enum' && Array.isArray(v) && new Set(v).size !== v.length) twice.push(v);
        walk(v);
      }
    };
    walk([loadMerged().paths, doc.components]);
    expect(twice).toEqual([]);
  });

  it('resolves every $ref', () => {
    const text = readFileSync(join(__dirname, '..', 'openapi.yaml'), 'utf8');
    for (const [, ref] of text.matchAll(/\$ref: '#\/([^']+)'/g)) {
      let node = doc;
      for (const part of ref.split('/')) node = node?.[part];
      expect({ ref, found: node !== undefined }).toEqual({ ref, found: true });
    }
  });

  it('GET /energy/nodes lists its seven parameters (a long description must not swallow them)', () => {
    const params = doc.paths['/energy/nodes'].get.parameters as Array<{
      name?: string;
      $ref?: string;
    }>;
    expect(params.map((p) => p.name ?? p.$ref)).toEqual([
      '#/components/parameters/SiteId',
      'tagKey',
      'deviceId',
      '#/components/parameters/From',
      '#/components/parameters/To',
      'grain',
      'dayCut',
    ]);
  });
});
