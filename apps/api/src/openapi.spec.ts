import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

describe('openapi.yaml', () => {
  const doc = parse(readFileSync(join(__dirname, '..', 'openapi.yaml'), 'utf8'));

  it('documents exactly the routes the API serves', () => {
    expect(Object.keys(doc.paths).sort()).toEqual(
      [
        '/data-health',
        '/devices',
        '/devices/{id}',
        '/devices/{id}/tags',
        '/devices/{id}/tags/{key}/trend',
        '/energy',
        '/events',
        '/health',
        '/hierarchy',
        '/hierarchy/revisions',
        '/hierarchy/revisions/{revision}',
        '/devices/{id}/latest',
        '/live',
        '/overview',
      ].sort(),
    );
    for (const [path, item] of Object.entries(doc.paths) as [string, Record<string, unknown>][]) {
      expect(Object.keys(item)).toEqual(path === '/hierarchy' ? ['get', 'put'] : ['get']);
    }
  });

  it('resolves every $ref', () => {
    const text = readFileSync(join(__dirname, '..', 'openapi.yaml'), 'utf8');
    for (const [, ref] of text.matchAll(/\$ref: '#\/([^']+)'/g)) {
      let node = doc;
      for (const part of ref.split('/')) node = node?.[part];
      expect({ ref, found: node !== undefined }).toEqual({ ref, found: true });
    }
  });
});
