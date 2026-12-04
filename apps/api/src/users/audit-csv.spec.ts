import type { AuditRecord } from '../app-db/app.repositories';
import { auditCsvChunks, auditCsvRow, csvCell, flattenDetail } from './audit-csv';

const rec = (id: number, over: Partial<AuditRecord> = {}): AuditRecord => ({
  id: String(id),
  time: new Date('2026-12-04T19:30:00Z'),
  action: 'user_create',
  actorId: null,
  actorName: 'root',
  targetType: 'user',
  targetId: 'u-1',
  detail: {},
  ip: '127.0.0.1',
  ...over,
});

describe('audit csv', () => {
  it('prefixes formula cells and quotes specials', () => {
    for (const c of ['=1+1', '+1', '-1', '@SUM(A1)']) expect(csvCell(c)).toBe(`'${c}`);
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=a,b')).toBe(`"'=a,b"`);
    expect(csvCell(null)).toBe('');
    expect(csvCell('safe')).toBe('safe');
  });

  it('flattens detail', () => {
    expect(flattenDetail({ a: 1, b: { c: 'x', d: [1, 2] }, e: null })).toBe(
      'a=1; b.c=x; b.d.0=1; b.d.1=2; e=',
    );
    expect(flattenDetail({})).toBe('');
  });

  it('writes UTC and PKT time and the label', () => {
    const row = auditCsvRow(rec(7, { actorName: '=cmd', detail: { n: 1 } }));
    expect(row).toBe(
      "7,2026-12-04T19:30:00.000Z,2026-12-05T00:30:00+05:00,'=cmd,user_create,User created,user,u-1,127.0.0.1,n=1\r\n",
    );
  });

  it('stops at the row cap', async () => {
    const all = Array.from({ length: 25 }, (_, i) => rec(100 - i));
    const list = jest.fn(async (f: { beforeId?: string; limit: number }) => {
      const rest = f.beforeId ? all.filter((r) => Number(r.id) < Number(f.beforeId)) : all;
      return rest.slice(0, f.limit);
    });
    const chunks: string[] = [];
    for await (const c of auditCsvChunks(
      { list },
      (before, limit) => ({ beforeId: before, limit }),
      12,
      5,
    ))
      chunks.push(c);
    const text = chunks.join('');
    expect(text.startsWith('﻿id,time_utc,time_pkt,actor,')).toBe(true);
    expect(text.trimEnd().split('\r\n')).toHaveLength(1 + 12 + 1);
    expect(text.trimEnd().split('\r\n').pop()).toBe('# truncated at 12 rows');
    expect(list).toHaveBeenCalledTimes(4);
  });

  it('does not flag truncation when the cap equals the row count', async () => {
    const all = Array.from({ length: 10 }, (_, i) => rec(100 - i));
    const list = async (f: { beforeId?: string; limit: number }) =>
      (f.beforeId ? all.filter((r) => Number(r.id) < Number(f.beforeId)) : all).slice(0, f.limit);
    let text = '';
    for await (const c of auditCsvChunks(
      { list },
      (before, limit) => ({ beforeId: before, limit }),
      10,
      5,
    ))
      text += c;
    expect(text).not.toContain('# truncated');
  });
});
