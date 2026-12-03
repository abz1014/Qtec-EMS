import { Link } from 'react-router-dom';
import { Pill, QualityValue } from '@/design';
import { fmtAmps, fmtHz, fmtKw, fmtKwh, fmtPf, fmtVolts } from '@/shared/lib/format';
import type { MeterRow } from '@/shared/live/meterRows';
import type { LandingCard } from './model';

function Cell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-[var(--muted)]">{label}</dt>
      <dd className="text-sm font-semibold">{children}</dd>
    </div>
  );
}

const fmt = (f: (v: number | null) => { text: string; unit: string }) => (v: number) => {
  const x = f(v);
  return `${x.text} ${x.unit}`.trim();
};

/** Compact meter card for the Diagrams landing. `row` is absent for devices with no overview data (retired). */
export function DeviceCard({ card, row }: { card: LandingCard; row: MeterRow | undefined }) {
  const online = row?.state.online ?? false;
  const kwh = fmtKwh(row?.todayKwh ?? null);
  return (
    <li>
      <Link
        to={`/diagrams/devices/${encodeURIComponent(card.deviceId)}`}
        className="q-panel block h-full p-4 hover:border-[var(--line-solid)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-base font-semibold">{card.name}</h3>
            {/* the line is always reserved so the figures line up across cards with and without a location */}
            <p className="min-h-4 truncate text-xs text-[var(--muted)]">{card.where || ' '}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {card.retired && (
              <Pill tone="warn" shape>
                Retired
              </Pill>
            )}
            {card.unassigned && <Pill>Unassigned</Pill>}
            {!card.retired && (
              <Pill tone={online ? 'ok' : 'bad'} shape>
                {online ? 'Online' : 'Offline'}
              </Pill>
            )}
          </div>
        </div>
        {!row ? (
          <p className="mt-3 text-sm text-[var(--muted)]">
            {card.retired ? 'Retired meter: history only.' : 'No live data yet.'}
          </p>
        ) : (
          <>
            {!online && <p className="mt-2 text-xs text-[var(--muted)]">{row.state.label}</p>}
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2">
              <Cell label="Active power">
                <QualityValue
                  value={online ? row.kw.value : null}
                  quality={online ? row.kw.quality : 2}
                  format={fmt(fmtKw)}
                />
              </Cell>
              <Cell label="Voltage L-N">
                <QualityValue
                  value={online ? row.vLn.value : null}
                  quality={online ? row.vLn.quality : 2}
                  format={fmt(fmtVolts)}
                />
              </Cell>
              <Cell label="Current avg">
                <QualityValue
                  value={online ? row.iAvg.value : null}
                  quality={online ? row.iAvg.quality : 2}
                  format={fmt(fmtAmps)}
                />
              </Cell>
              <Cell label="Power factor">
                <QualityValue
                  value={online ? row.pf.value : null}
                  quality={online ? row.pf.quality : 2}
                  format={fmt((v) => fmtPf(v, row.pfLead))}
                />
              </Cell>
              <Cell label="Frequency">
                <QualityValue
                  value={online ? row.hz.value : null}
                  quality={online ? row.hz.quality : 2}
                  format={fmt(fmtHz)}
                />
              </Cell>
              <Cell label="Energy today">
                {row.todayKwh === null
                  ? row.state.kind === 'never'
                    ? '— not measured'
                    : '—'
                  : `${kwh.text} ${kwh.unit}`}
              </Cell>
            </dl>
          </>
        )}
      </Link>
    </li>
  );
}
