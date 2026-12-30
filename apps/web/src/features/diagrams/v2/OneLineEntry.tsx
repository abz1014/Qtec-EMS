import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { EmptyState, Skeleton } from '@/design';
import { GadgetCard, GadgetGrid } from '@/design/gadget';
import { OneLine } from './oneline/OneLine';
import { PrintLine } from './oneline/PrintLine';
import { useShiftEnergy } from '@/shared/api/shiftEnergy';
import { HeldEnergyNote } from '@/shared/energyReview';
import { fmtNumber } from '@/shared/lib/format';
import { plateData } from './oneline/plate';
import { useOneLineData } from './oneline/useOneLineData';

const MAX_TIMER_MS = 2 ** 31 - 1;

/** /diagrams/one-line: the mockup's one-line diagram, auto-laid-out from the hierarchy (G1). */
export function OneLineEntry() {
  const navigate = useNavigate();
  const d = useOneLineData();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  const model = d.model;
  // `now` moves every 30 s: that is what turns "This shift" over to the next shift
  const energy = useShiftEnergy(now);
  // and once more at the moment the shift ends, so that the old shift's energy does not stand until the next tick
  const shiftEnd = energy.shift?.end;
  useEffect(() => {
    if (shiftEnd === undefined) return;
    let t: number | undefined;
    const arm = () => {
      // 50 ms later: a timer may fire a moment early by this PC's clock
      const wait = Math.max(0, shiftEnd - Date.now()) + 50;
      // beyond what a timer can wait for it would fire at once: the 30 s tick is enough there
      if (wait > MAX_TIMER_MS) return;
      t = window.setTimeout(() => {
        // still early by the clock (set back, or the timer ran ahead): wait for the rest
        if (Date.now() < shiftEnd) arm();
        else setNow(Date.now());
      }, wait);
    };
    arm();
    return () => window.clearTimeout(t);
  }, [shiftEnd]);
  // built only on export and in the maximized card (`csvReady`): `csv` always has a table, also without rows
  const csv = useMemo(
    () => () => ({
      headers: ['Meter', 'Name', 'kW', 'V L-L', 'A', 'kWh this shift'],
      rows: (model?.meterDeviceIds ?? []).map((id) => {
        const l = d.live.get(id);
        const plate = plateData(id, {
          live: d.live,
          badges: d.badges,
          shelved: d.shelved,
          energy,
          screenStale: d.screenStale,
          now,
        });
        const shown = (v: number | null) => (v === null ? '' : fmtNumber(v, 1));
        return [
          id,
          d.names.get(id) ?? id,
          shown(plate.kw),
          l?.online && !d.screenStale ? shown(l.vll) : '',
          shown(plate.amps),
          shown(plate.kwh),
        ];
      }),
      filename: 'one-line-diagram',
    }),
    [model, d.live, d.names, d.badges, d.shelved, d.screenStale, energy, now],
  );

  return (
    <>
      {/* the card title is an h2: the page's h1 (as on the dashboards frame) */}
      <h1 className="dg-sr">One-line Diagram</h1>
      <PrintLine />
      <GadgetGrid cols={1} rows={1} minRow={300} cells={[{}]}>
        {[
          <div className="dg-ref" key="oneline">
            <GadgetCard
              title="One-line Diagram"
              subtitle=""
              trendId="site-load"
              toCsv={csv}
              csvReady
            >
              {() => {
                if (d.loading) return <Skeleton height={240} />;
                if (d.error)
                  return (
                    <EmptyState
                      title="The hierarchy could not be loaded"
                      description="Check the connection and try again."
                      action={
                        <button type="button" onClick={() => void d.refetch()}>
                          Retry
                        </button>
                      }
                    />
                  );
                if (!model || model.empty)
                  return (
                    <div className="dg-empty" data-testid="oneline-empty">
                      No hierarchy configured.
                    </div>
                  );
                return (
                  <>
                    <OneLine
                      model={model}
                      live={d.live}
                      badges={d.badges}
                      shelved={d.shelved}
                      energy={energy}
                      screenStale={d.screenStale}
                      tempC={d.tempC}
                      names={d.names}
                      voltageAlarms={d.voltageAlarms}
                      now={now}
                      onOpen={(id) => navigate(`/diagrams/device/${encodeURIComponent(id)}`)}
                    />
                    {energy.shift && (
                      <HeldEnergyNote
                        siteId={d.siteId}
                        from={energy.shift.start}
                        to={energy.shift.end}
                        deviceIds={model.meterDeviceIds}
                        counters={['e_act_del']}
                      />
                    )}
                  </>
                );
              }}
            </GadgetCard>
          </div>,
        ]}
      </GadgetGrid>
    </>
  );
}
