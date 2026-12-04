import { GadgetCard, GadgetGrid } from '@/design/gadget';

/** Chart / body placeholder: masked by the fidelity harness on both sides. */
function Body({ label }: { label: string }) {
  return <div data-fidelity="chart" className="chart" aria-label={label} role="img" />;
}

/**
 * Fidelity page for the gadget kit: dashboard 01 "Plant Summary" (mockup `js/views/dash-summary.js`) with the exact
 * grid (3 x 2, the last card two wide), titles, periods and badges, and placeholder bodies.
 */
export function Kit01() {
  return (
    <GadgetGrid cols={3} rows={2} cells={[{}, {}, {}, {}, { w: 2 }]}>
      {[
        <GadgetCard
          key="kpi"
          title="Green KPIs"
          periods={['this_year', 'this_month', 'last_30d']}
          trendId="energy-meter"
        >
          {() => <Body label="Green KPIs" />}
        </GadgetCard>,
        <GadgetCard
          key="energy"
          title="Energy Usage (kWh)"
          periods={[
            'this_week_over_last',
            'last_12m_over_prev',
            'last_7d',
            'last_30d',
            'this_month',
          ]}
          trendId="energy-meter"
        >
          {() => <Body label="Energy Usage" />}
        </GadgetCard>,
        <GadgetCard
          key="cost"
          title="Energy Cost Breakdown"
          badge="Preview — needs tariff setup"
          periods={['last_30d', 'this_month', 'last_month', 'this_year']}
          trendId="energy-meter"
        >
          {() => <Body label="Energy Cost Breakdown" />}
        </GadgetCard>,
        <GadgetCard
          key="wx"
          title="Weather"
          badge="Preview — needs weather feed"
          trendId="site-load"
        >
          {() => <Body label="Weather" />}
        </GadgetCard>,
        <GadgetCard
          key="events"
          title="Recent Voltage Events"
          periods={['last_30d', 'last_7d']}
          trendId="site-voltage"
        >
          {() => <Body label="Recent Voltage Events" />}
        </GadgetCard>,
      ]}
    </GadgetGrid>
  );
}

export default Kit01;
