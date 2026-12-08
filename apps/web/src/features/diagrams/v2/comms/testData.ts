import type { TopologyDto, TopologyConnectionType } from '@qtech-ems/contracts';

/** Generated topology of `conns` connections with `perConn` devices each. Names are generic. */
export function genTopology(
  conns: number,
  perConn: number,
  over: { type?: TopologyConnectionType; offline?: (id: string) => boolean; now?: number } = {},
): TopologyDto {
  const now = over.now ?? Date.UTC(2026, 11, 7, 10, 0, 0);
  const iso = (ms: number) => new Date(ms).toISOString();
  return {
    siteId: 's1',
    generatedAt: iso(now),
    source: over.type ? 'config' : 'devices',
    server: { version: 'test', online: true },
    collector: { online: true, lastSeen: iso(now - 2000), configAppliedAt: null },
    connections: Array.from({ length: conns }, (_, c) => ({
      id: `conn-${c + 1}`,
      type: over.type ?? 'unknown',
      endpoint: null,
      online: true,
      devices: Array.from({ length: perConn }, (_, d) => {
        const id = `dev-${c + 1}-${d + 1}`;
        const off = over.offline?.(id) ?? false;
        return {
          id,
          name: `Meter ${c + 1}.${d + 1}`,
          template: 'generic',
          unitId: d + 1,
          nodeId: null,
          online: !off,
          lastSeen: iso(off ? now - 3 * 3_600_000 : now - 1000),
          worstQuality: off ? ('comm_fail' as const) : ('good' as const),
          activeAlarms: 0,
        };
      }),
    })),
  };
}
