import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { EmptyState, Skeleton } from '@/design';
import { GadgetCard, GadgetGrid } from '@/design/gadget';
import { OneLine } from './oneline/OneLine';
import { fmtNumber } from '@/shared/lib/format';
import { useOneLineData } from './oneline/useOneLineData';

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
  const csv = useMemo(
    () => () => ({
      headers: ['Meter', 'Name', 'kW', 'V L-L'],
      rows: (model?.meterDeviceIds ?? []).map((id) => {
        const l = d.live.get(id);
        const on = !!l?.online;
        return [
          id,
          d.names.get(id) ?? id,
          on && l.kw !== null ? fmtNumber(l.kw, 1) : '',
          on && l.vll !== null ? fmtNumber(l.vll, 1) : '',
        ];
      }),
      filename: 'one-line-diagram',
    }),
    [model, d.live, d.names],
  );

  return (
    <>
      {/* the card title is an h2: the page's h1 (as on the dashboards frame) */}
      <h1 className="dg-sr">One-line Diagram</h1>
      <GadgetGrid cols={1} rows={1} minRow={300} cells={[{}]}>
        {[
          <div className="dg-ref" key="oneline">
            <GadgetCard title="One-line Diagram" subtitle="" trendId="site-load" toCsv={csv}>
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
                  <OneLine
                    model={model}
                    live={d.live}
                    badges={d.badges}
                    tempC={d.tempC}
                    names={d.names}
                    voltageAlarms={d.voltageAlarms}
                    now={now}
                    onOpen={(id) => navigate(`/diagrams/device/${encodeURIComponent(id)}`)}
                  />
                );
              }}
            </GadgetCard>
          </div>,
        ]}
      </GadgetGrid>
    </>
  );
}
