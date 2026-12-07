import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { GadgetCard } from '@/design/gadget';
import { LoadIcon } from '@/design/icons';
import { useHierarchy } from '@/shared/hierarchy';
import { EM_DASH, fmtNumber } from '@/shared/lib/format';
import { fmtSiteDateTime, fmtSiteTime } from '@/shared/lib/time';
import { useMeterRows } from '@/shared/live/useMeterState';
import type { MeterRow } from '@/shared/live/meterRows';
import { meterListModel, sinceText, type MeterCardModel } from './model';
import '../shared.css';
import './meterlist.css';

const deviceHref = (id: string) => `/diagrams/device/${encodeURIComponent(id)}`;

function lastSeenText(row: MeterRow | undefined, online: boolean, now: number): string {
  const t = row?.lastSeen ? Date.parse(row.lastSeen) : NaN;
  if (!Number.isFinite(t)) return online ? '' : 'Never connected';
  if (online) return `Last seen ${fmtSiteTime(t, true)}`;
  return `Last seen ${fmtSiteDateTime(t)} (${sinceText(now - t)} ago)`;
}

function Card({
  card,
  row,
  retired,
  now,
}: {
  card: MeterCardModel;
  row: MeterRow | undefined;
  retired: boolean;
  now: number;
}) {
  const online = !retired && (row?.state.online ?? false);
  const kw = online ? row?.kw.value : null;
  const kwh = row?.todayKwh;
  return (
    <Link
      to={deviceHref(card.deviceId)}
      className={`ml-card${online ? '' : ' off'}${retired ? ' retired' : ''}`}
    >
      <div className="ml-card-h">
        <LoadIcon icon={card.icon} size={30} off={!online} className="ml-ico" />
        <div>
          <div className="ml-card-n">{card.name}</div>
          <div className="ml-card-a">{card.area}</div>
        </div>
        <span className={`dg2-pill ${retired ? 'warn' : online ? 'ok' : 'bad'}`}>
          {retired ? 'Retired' : online ? 'Online' : 'Offline'}
        </span>
      </div>
      <div className="ml-card-g">
        <div>
          <span>Power</span>
          <b className="ml-kw">{kw == null ? EM_DASH : `${fmtNumber(kw, 1)} kW`}</b>
        </div>
        <div>
          <span>Energy today</span>
          <b>{kwh == null ? EM_DASH : `${fmtNumber(kwh, 0)} kWh`}</b>
        </div>
      </div>
      <div className="ml-card-l">
        {retired ? 'Retired: history only' : lastSeenText(row, online, now)}
      </div>
    </Link>
  );
}

/** Meter List (mockup shot 13): one card per active meter with live kW, energy today and status. */
export function MeterList() {
  const h = useHierarchy();
  const rows = useMeterRows();
  const model = useMemo(() => (h.data ? meterListModel(h.data) : null), [h.data]);
  const byId = useMemo(() => new Map((rows ?? []).map((r) => [r.id, r])), [rows]);
  const now = Date.now();
  const n = model?.active.length ?? 0;

  return (
    <>
      <h1 className="sr-only">Meter List</h1>
      <div
        className="ems-grid"
        style={{
          gridTemplateColumns: 'repeat(1, minmax(0, 1fr))',
          gridTemplateRows: 'repeat(1, minmax(300px, 1fr))',
        }}
      >
        <div className="ems-cell">
          <GadgetCard
            title="Meter List"
            subtitle={`${n} active ${n === 1 ? 'meter' : 'meters'}`}
            trendId="energy-meter"
            toCsv={() => ({
              filename: 'meter-list',
              headers: ['Meter', 'Area', 'kW', 'kWh today', 'Status'],
              rows: (model?.active ?? []).map((c) => {
                const r = byId.get(c.deviceId);
                const on = r?.state.online ?? false;
                return [
                  c.name,
                  c.area,
                  on && r?.kw.value != null ? Number(r.kw.value.toFixed(1)) : '',
                  r?.todayKwh != null ? Math.round(r.todayKwh) : '',
                  on ? 'Online' : 'Offline',
                ];
              }),
            })}
          >
            {() => (
              <div className="ml-scroll">
                {h.isError ? (
                  <div className="ml-empty" role="alert">
                    Could not load the hierarchy.
                  </div>
                ) : !model ? (
                  <div className="ml-empty" role="status">
                    Loading meters...
                  </div>
                ) : model.active.length === 0 && model.retired.length === 0 ? (
                  <div className="ml-empty">No meters are assigned to the hierarchy yet.</div>
                ) : (
                  <>
                    <div className="ml-cards">
                      {model.active.map((c) => (
                        <Card
                          key={c.deviceId}
                          card={c}
                          row={byId.get(c.deviceId)}
                          retired={false}
                          now={now}
                        />
                      ))}
                    </div>
                    {model.retired.length > 0 && (
                      <>
                        <div className="ml-retired-h">Retired meters (not counted)</div>
                        <div className="ml-cards">
                          {model.retired.map((c) => (
                            <Card
                              key={c.deviceId}
                              card={c}
                              row={byId.get(c.deviceId)}
                              retired
                              now={now}
                            />
                          ))}
                        </div>
                      </>
                    )}
                  </>
                )}
              </div>
            )}
          </GadgetCard>
        </div>
      </div>
    </>
  );
}
