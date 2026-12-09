import type { HierarchyNode, ReportModel, ReportParams } from '@qtech-ems/contracts';
import type { ReportRequester, ReportTemplate } from '../report.model';
import {
  abortable,
  listScope,
  modelShell,
  numText,
  reportWindow,
  siteDateTimeText,
  type HierarchySnapshot,
  type ScopePorts,
} from './report-scope';

/** One device's availability over the period, as `DataHealthService.summary` returns it (DEV-005). */
export interface AvailabilityRow {
  id: string;
  /** Percentage 0-100. */
  pct: number;
  /** Newest good minute in range (ISO UTC), or null. */
  lastGood: string | null;
}

/** Where a device is and whether it reports now (the topology view: connection, online, last good sample). */
export interface DeviceLiveStatus {
  id: string;
  /** The connection (gateway) the device is on, or null when unknown. */
  gateway: string | null;
  online: boolean;
  /** Newest good sample (ISO), or null. */
  lastSeen: string | null;
}

export interface DataHealthPorts extends ScopePorts {
  /** `DataHealthService.summary` for the site: every device that has analog tags. `to` is never in the future. */
  availability(
    q: { siteId: string; from: Date; to: Date },
    signal: AbortSignal,
  ): Promise<AvailabilityRow[]>;
  liveStatus(siteId: string, signal: AbortSignal): Promise<DeviceLiveStatus[]>;
}

const HEADERS = ['Meter', 'Area', 'Gateway', 'Status', 'Last seen', 'Availability (%)'];

/** Name of the nearest non-meter node above the device's node, or null when the device is not placed. */
function areaOf(
  byId: ReadonlyMap<string, HierarchyNode>,
  nodeOfDevice: ReadonlyMap<string, HierarchyNode>,
  deviceId: string,
): string | null {
  const node = nodeOfDevice.get(deviceId);
  if (!node) return null;
  let p = node.parentId === null ? undefined : byId.get(node.parentId);
  for (let hops = 0; p && hops <= byId.size; hops++) {
    if (p.kind !== 'meter') return p.name;
    p = p.parentId === null ? undefined : byId.get(p.parentId);
  }
  return null;
}

async function build(
  ports: DataHealthPorts,
  params: ReportParams,
  signal: AbortSignal,
  requester?: ReportRequester,
): Promise<ReportModel> {
  const now = ports.now();
  const w = reportWindow(params, now);
  const snap = await abortable(signal, () => ports.hierarchy(params.siteId, signal));
  const scope = listScope(snap, params.sources);

  const end = Math.min(w.to, now);
  const notes = [...w.notes, ...scope.notes];
  const wantAvail = end > w.from && scope.active.length > 0;
  if (end <= w.from) notes.push('The period has not started yet, so there is no availability.');
  const [availRows, liveRows] = await Promise.all([
    wantAvail
      ? abortable(signal, () =>
          ports.availability(
            { siteId: snap.siteId, from: new Date(w.from), to: new Date(end) },
            signal,
          ),
        )
      : Promise.resolve([] as AvailabilityRow[]),
    abortable(signal, () => ports.liveStatus(snap.siteId, signal)),
  ]);
  const avail = new Map(availRows.map((r) => [r.id, r]));
  const live = new Map(liveRows.map((s) => [s.id, s]));
  const byId = new Map(snap.nodes.map((n) => [n.id, n]));
  const nodeOfDevice = new Map<string, HierarchyNode>();
  for (const nd of snap.nodes)
    if (nd.deviceId && !nodeOfDevice.has(nd.deviceId)) nodeOfDevice.set(nd.deviceId, nd);

  const rows = scope.active.map((d) => {
    const st = live.get(d.id);
    const a = avail.get(d.id);
    const pct = a ? Math.round(a.pct * 10) / 10 : null;
    return {
      name: d.name,
      /** null = unknown (no live-status row). */
      online: st ? st.online : null,
      pct,
      cells: [
        d.name,
        areaOf(byId, nodeOfDevice, d.id),
        st?.gateway ?? null,
        st ? (st.online ? 'Online' : 'Offline') : null,
        st
          ? st.online
            ? 'Now'
            : st.lastSeen
              ? siteDateTimeText(Date.parse(st.lastSeen))
              : null
          : null,
        pct,
      ] as (string | number | null)[],
    };
  });

  const n = rows.length;
  const onlineN = rows.filter((r) => r.online === true).length;
  const offlineN = rows.filter((r) => r.online === false).length;
  if (n - onlineN - offlineN > 0)
    notes.push(
      `${n - onlineN - offlineN} meter${n - onlineN - offlineN === 1 ? ' has' : 's have'} no live status and ${n - onlineN - offlineN === 1 ? 'is' : 'are'} shown as unknown.`,
    );
  const measured = rows.filter((r): r is typeof r & { pct: number } => r.pct !== null);
  const avg = measured.length ? measured.reduce((s, r) => s + r.pct, 0) / measured.length : null;
  if (measured.length < n)
    notes.push(
      `${n - measured.length} meter${n - measured.length === 1 ? ' has' : 's have'} no availability figure (no analog data in the period) and ${n - measured.length === 1 ? 'is' : 'are'} left out of the chart and the average.`,
    );
  // hbar values cannot be null: a meter without an availability figure is left out, never shown as 0.
  const worst = measured.slice().sort((a, b) => a.pct - b.pct || a.name.localeCompare(b.name));

  return {
    ...modelShell(
      'Data Health',
      `Data availability, ${w.periodText}`,
      snap,
      w,
      scope.sourcesText,
      now,
      requester,
    ),
    kpis: [
      {
        label: 'Meters in scope',
        value: String(n),
        unit: '',
        note: `${scope.retiredIds.length} retired excluded`,
      },
      { label: 'Online now', value: String(onlineN), unit: `of ${n}` },
      { label: 'Offline now', value: String(offlineN), unit: '' },
      {
        label: 'Average availability',
        value: numText(avg === null ? null : Math.round(avg * 10) / 10, 1),
        unit: avg === null ? '' : '%',
      },
    ],
    chart: {
      kind: 'hbar',
      categories: worst.map((r) => r.name),
      values: worst.map((r) => r.pct),
      unit: '%',
    },
    table: { headers: HEADERS, rows: rows.map((r) => r.cells) },
    subTables: [],
    notes,
  };
}

export const dataHealthTemplate: ReportTemplate<DataHealthPorts> = {
  id: 'data_health',
  label: 'Data Health',
  description: 'How complete the data of each meter is.',
  build,
};
