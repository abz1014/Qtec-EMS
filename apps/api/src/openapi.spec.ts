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
        '/energy/nodes',
        '/events',
        '/health',
        '/hierarchy',
        '/hierarchy/revisions',
        '/nodes/{id}/energy-balance',
        '/settings/site/{id}',
        '/hierarchy/revisions/{revision}',
        '/devices/{id}/latest',
        '/live',
        '/overview',
        '/sites',
        '/auth/login',
        '/auth/logout',
        '/auth/me',
        '/auth/sessions',
        '/auth/sessions/{id}',
        '/auth/password',
        '/users',
        '/users/{id}',
        '/users/{id}/password',
        '/users/{id}/sessions',
        '/audit',
        '/library',
        '/library/items',
        '/library/items/{id}',
        '/alarms/active',
        '/alarms/history',
        '/alarms/rules',
        '/alarms/rules/{id}',
        '/alarms/{id}/ack',
        '/alarm-outputs',
        '/alarm-outputs/status',
        '/alarm-outputs/{id}/test',
      ].sort(),
    );
    const methods: Record<string, string[]> = {
      '/auth/login': ['post'],
      '/auth/logout': ['post'],
      '/auth/sessions/{id}': ['delete'],
      '/auth/password': ['post'],
      '/users': ['get', 'post'],
      '/users/{id}': ['patch'],
      '/users/{id}/password': ['post'],
      '/users/{id}/sessions': ['delete'],
      '/hierarchy': ['get', 'put'],
      '/library/items': ['post'],
      '/library/items/{id}': ['get', 'put', 'patch', 'delete'],
      '/settings/site/{id}': ['get', 'put'],
      '/alarms/rules': ['get', 'post'],
      '/alarms/rules/{id}': ['put', 'delete'],
      '/alarms/{id}/ack': ['post'],
      '/alarm-outputs': ['get', 'put'],
      '/alarm-outputs/{id}/test': ['post'],
    };
    for (const [path, item] of Object.entries(doc.paths) as [string, Record<string, unknown>][]) {
      expect(Object.keys(item)).toEqual(methods[path] ?? ['get']);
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
