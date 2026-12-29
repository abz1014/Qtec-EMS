/**
 * Replaced meters in the reports (plan item F-11, piece R5-4). A place is one line under its present name, each of its
 * meters counts for its own time there (the energy, cost and demand reads do that), and the report says when the meter
 * was changed. With no link every function here changes nothing.
 *
 * The note wording and the power factor rule are orchestrator suggestions, to be confirmed by the owner.
 */
import {
  metersBefore,
  placeSegments,
  siteParts,
  successorsAsTotals,
  type PlaceLink,
  type RetirementLike,
} from '@qtech-ems/contracts';
import { nodesUnder } from '../../cost/cost.service';
import { placeRetired, placeSpareWarnings } from '../../history/place-energy';
import {
  abortable,
  retiredSet,
  snapshotForWindow,
  type HierarchySnapshot,
  type ScopePorts,
  type SourceRef,
} from './report-scope';

type Window = { from: number; to: number };

/** A report's view of the site: `site` is the snapshot every rule of the template works on. */
export interface PlacedSite {
  site: HierarchySnapshot;
  links: PlaceLink[];
  /** As read, with each meter's own switch and retirement date. */
  raw: HierarchySnapshot;
}

/**
 * The snapshot for the report's window, with the retired rule of places (`placeRetired`, the one of the energy screens): a current meter counts
 * while any meter of its place counts, and an old meter that still has its own node is not counted a second time.
 */
export async function placedSite(
  ports: ScopePorts,
  raw: HierarchySnapshot,
  win: Window,
  signal: AbortSignal,
): Promise<PlacedSite> {
  const links = ports.places
    ? await abortable(signal, () => ports.places!(raw.siteId, signal))
    : [];
  if (links.length === 0) return { site: snapshotForWindow(raw, win.from, win.to), links, raw };
  // a successor beside the old meter's node holds its Total (`successorsAsTotals`)
  const off = new Set(raw.devices.filter((d) => !d.enabled).map((d) => d.id));
  raw = { ...raw, nodes: successorsAsTotals(raw.nodes, links, off) };
  const snap = snapshotForWindow(raw, win.from, win.to);
  const before = retiredSet(snap);
  const after = placeRetired(
    new Set(before),
    links,
    asDevices(snap),
    snap.nodes,
    new Date(win.from),
    new Date(win.to),
  );
  const added = snap.devices.filter((d) => after.has(d.id) && !before.has(d.id));
  const back = new Set([...before].filter((id) => !after.has(id)));
  const nodeOf = new Map(snap.nodes.map((n) => [n.deviceId, n.id]));
  const partOf = new Map<string, string>();
  const meters = new Map<string, RetirementLike>(
    snap.devices.map((d) => [d.id, { enabled: d.enabled, retiredAt: d.retiredAt ?? null }]),
  );
  for (const id of new Set(links.map((l) => l.newDeviceId))) {
    if (links.some((l) => l.oldDeviceId === id)) continue;
    for (const s of placeSegments(id, links, meters, new Date(win.from), new Date(win.to)))
      if (s.deviceId !== id) partOf.set(s.deviceId, id);
  }
  return {
    links,
    raw,
    site: {
      ...snap,
      partOf,
      retired: [
        ...snap.retired.filter((r) => !back.has(r.id)),
        ...added.map((d) => ({
          id: d.id,
          name: d.name,
          enabled: false as const,
          nodeId: nodeOf.get(d.id) ?? '',
          retiredAt: null,
        })),
      ],
      devices: snap.devices.map((d) =>
        back.has(d.id)
          ? { ...d, enabled: true }
          : after.has(d.id) && !before.has(d.id)
            ? { ...d, enabled: false }
            : d,
      ),
    },
  };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');

/** "10 Mar 05:30" in site time. */
function when(at: string | Date): string {
  const ms = new Date(at).getTime();
  const p = siteParts(ms);
  return `${two(p.d)} ${MONTHS[p.m]} ${two(p.h)}:${two(new Date(ms).getUTCMinutes())}`;
}

/** "1 minute", "45 minutes", "1 h 30 min", "9 days 23 h 30 min". */
function duration(minutes: number): string {
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const days = Math.floor(minutes / 1440);
  const h = Math.floor(minutes / 60) % 24;
  const min = minutes % 60;
  return [
    days ? `${days} ${days === 1 ? 'day' : 'days'}` : '',
    h ? `${h} h` : '',
    min ? `${min} min` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

const nameOf = (snap: HierarchySnapshot) => {
  const names = new Map(snap.devices.map((d) => [d.id, d.name]));
  return (id: string) => names.get(id) ?? id;
};

const asDevices = (snap: HierarchySnapshot) =>
  snap.devices.map((d) => ({
    id: d.id,
    name: d.name,
    enabled: d.enabled,
    retired_at: d.retiredAt ? new Date(d.retiredAt) : null,
  })) as unknown as Parameters<typeof placeRetired>[2];

/**
 * A replaced meter that is used again elsewhere, under the chosen sources: the energy screens' line, so a report says
 * what it does not count.
 */
export function spareNotes(
  placed: PlacedSite,
  sources: readonly SourceRef[],
  win: Window,
): string[] {
  if (placed.links.length === 0) return [];
  const { raw } = placed;
  const nodeIds = sources.map((s) =>
    s.kind === 'node' ? s.id : (raw.nodes.find((n) => n.deviceId === s.id)?.id ?? s.id),
  );
  return placeSpareWarnings(
    placed.links,
    asDevices(raw),
    raw.nodes,
    new Date(win.from),
    new Date(win.to),
    nodesUnder(raw.nodes, nodeIds),
  );
}

/**
 * One line per place of the report's meters that was changed in the period: both meters, when, and how long there was
 * no meter. An old meter asked for alone says when it was replaced.
 */
export function replacedNotes(
  snap: HierarchySnapshot,
  links: readonly PlaceLink[],
  deviceIds: readonly string[],
  win: Window,
  now: number,
): string[] {
  if (links.length === 0) return [];
  const name = nameOf(snap);
  const to = Math.min(win.to, now);
  const out: string[] = [];
  for (const id of deviceIds) {
    const own = links.find((l) => l.oldDeviceId === id);
    if (own) {
      out.push(`Meter replaced on ${when(own.oldEndAt)}: ${name(id)} by ${name(own.newDeviceId)}.`);
      continue;
    }
    const place = new Set([id, ...metersBefore(id, links)]);
    const changes = links
      .filter((l) => place.has(l.newDeviceId))
      .map((l) => ({
        l,
        end: new Date(l.oldEndAt).getTime(),
        start: new Date(l.newStartAt).getTime(),
      }))
      // the change, or the time with no meter, lies inside the period
      .filter((c) => (c.end < to && c.start > win.from) || (c.end > win.from && c.end < to))
      .sort((a, b) => a.end - b.end);
    if (changes.length === 0) continue;
    const gap = changes.reduce(
      (sum, c) => sum + Math.max(0, Math.min(c.start, to) - Math.max(c.end, win.from)),
      0,
    );
    const parts = changes.map(
      (c) => `on ${when(c.l.oldEndAt)}: ${name(c.l.oldDeviceId)} by ${name(c.l.newDeviceId)}`,
    );
    const missing = gap > 0 ? `; no data for ${duration(Math.round(gap / 60_000))}` : '';
    out.push(`Meter replaced ${parts.join('; ')}${missing}.`);
  }
  return out;
}

/**
 * Where the reactive energy of a place is incomplete: the time of each meter that has no such counter, at a place where
 * another meter of the period has it. A period of the report that touches that time gets no power factor from the
 * place, so kWh of one meter is never set against kvarh of another.
 */
export async function noReactive(
  ports: ScopePorts,
  snap: HierarchySnapshot,
  links: readonly PlaceLink[],
  deviceIds: readonly string[],
  tagKey: string,
  win: Window,
  signal: AbortSignal,
): Promise<{ covers: (deviceId: string, from: number, to: number) => boolean; notes: string[] }> {
  const blind = new Map<string, [number, number][]>();
  const notes: string[] = [];
  const places = deviceIds.filter((id) => metersBefore(id, links).length > 0);
  if (places.length > 0 && ports.countersOf) {
    const meters = new Map<string, RetirementLike>(
      snap.devices.map((d) => [d.id, { enabled: d.enabled, retiredAt: d.retiredAt ?? null }]),
    );
    const name = nameOf(snap);
    for (const id of places) {
      // the meters of this place, the newest first
      const mine = [id, ...metersBefore(id, links)];
      const has = new Set(await abortable(signal, () => ports.countersOf!(mine, tagKey, signal)));
      const parts = placeSegments(id, links, meters, win.from, win.to);
      const without = parts.filter((p) => !has.has(p.deviceId));
      if (without.length === 0 || without.length === parts.length) continue;
      blind.set(
        id,
        without.map((p) => [p.from.getTime(), p.to.getTime()]),
      );
      for (const p of without)
        notes.push(
          `${name(id)}: ${name(p.deviceId)} has no reactive energy counter, so no power factor is worked out ` +
            'for the periods it was there.',
        );
    }
  }
  return {
    covers: (id, from, to) => (blind.get(id) ?? []).some(([a, b]) => a < to && b > from),
    notes,
  };
}
