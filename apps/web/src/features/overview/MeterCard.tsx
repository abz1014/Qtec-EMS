import { Link } from 'react-router-dom';
import { Card, MetricTile, Sparkline, StatusDot } from '@/shared/ui';
import { fmtAmps, fmtHz, fmtKw, fmtKwh, fmtPf, fmtVolts } from '@/shared/lib/format';
import { fmtOfflineLabel } from '@/shared/lib/time';
import { useLiveHistory } from '@/shared/live/useLive';
import type { MeterRow } from './model';

export function MeterCard({ row }: { row: MeterRow }) {
  const history = useLiveHistory(row.id);
  const offReason = row.online ? undefined : 'Meter offline';
  const kwh = fmtKwh(row.todayKwh);
  return (
    <Link
      to={`/diagrams/devices/${encodeURIComponent(row.id)}`}
      aria-label={`${row.name}, ${row.online ? 'online' : 'offline'}. Open meter details`}
      className="group block rounded-2xl transition-transform duration-300 hover:-translate-y-0.5 focus-visible:-translate-y-0.5"
    >
      <Card
        as="article"
        dimmed={!row.online}
        className="h-full p-5 transition-colors group-hover:border-power/50"
      >
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="truncate font-display text-lg font-semibold">{row.name}</h3>
            <p className="mt-0.5 flex items-center gap-2 text-xs text-dim">
              <StatusDot
                tone={row.online ? 'good' : 'bad'}
                pulse={row.online}
                label={row.online ? 'Online' : 'Offline'}
              />
              {row.online ? (
                'Online'
              ) : (
                <span className="text-bad">{fmtOfflineLabel(row.lastSeen)}</span>
              )}
            </p>
          </div>
          <Sparkline
            points={history}
            className="h-11 w-32 shrink-0"
            label={`${row.name} power, last 5 minutes`}
          />
        </header>

        <div className="mt-4">
          <MetricTile
            label="Active power"
            value={row.kw.value}
            quality={row.kw.quality}
            format={fmtKw}
            size="lg"
            unavailableReason={offReason}
            className="[&_.num]:text-5xl"
          />
        </div>

        <div className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4 border-t border-line/30 pt-4 sm:grid-cols-4">
          <MetricTile
            label="Voltage L-N"
            value={row.vLn.value}
            quality={row.vLn.quality}
            format={fmtVolts}
            size="sm"
            unavailableReason={offReason}
          />
          <MetricTile
            label="Current avg"
            value={row.iAvg.value}
            quality={row.iAvg.quality}
            format={fmtAmps}
            size="sm"
            unavailableReason={offReason}
          />
          <MetricTile
            label="Power factor"
            value={row.pf.value}
            quality={row.pf.quality}
            format={(v) => fmtPf(v, row.pfLead)}
            size="sm"
            unavailableReason={offReason}
          />
          <MetricTile
            label="Frequency"
            value={row.hz.value}
            quality={row.hz.quality}
            format={fmtHz}
            size="sm"
            unavailableReason={offReason}
          />
        </div>

        <footer className="mt-4 flex items-baseline justify-between text-sm">
          <span className="text-dim">Energy today</span>
          <span className="num font-semibold">
            {kwh.text} <span className="text-xs font-medium text-dim">{kwh.unit}</span>
            {row.todayKwh !== null && !row.todayComplete && (
              <span
                className="ml-1.5 text-[11px] font-medium text-warn"
                title="Today's total has gaps"
              >
                partial
              </span>
            )}
          </span>
        </footer>
      </Card>
    </Link>
  );
}
