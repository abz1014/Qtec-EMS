import { GadgetCard, GadgetGrid } from '@/design/gadget';

function Body({ label }: { label: string }) {
  return <div data-fidelity="chart" className="chart" aria-label={label} role="img" />;
}

/**
 * Fidelity page for the gadget kit: dashboard 09 "Live Load & Demand" (mockup `js/views/dash-ops.js`): one column,
 * five rows of at least 120 px, Site Now over two rows (fixed period "today", no dropdown) and the 24 h profile over three.
 */
export function Kit09() {
  return (
    <GadgetGrid cols={1} rows={5} minRow={120} gap={8} cells={[{ h: 2 }, { h: 3 }]}>
      {[
        <GadgetCard
          key="now"
          title="Site Now"
          defaultPeriod="today"
          trendId="site-load"
          subtitle={(range) => `Live, refreshed every 5 s - ${range}`}
        >
          {() => <Body label="Site Now" />}
        </GadgetCard>,
        <GadgetCard
          key="profile"
          title="24 h Load Profile"
          periods={['today', 'yesterday']}
          trendId="demand-mdi"
        >
          {() => <Body label="24 h Load Profile" />}
        </GadgetCard>,
      ]}
    </GadgetGrid>
  );
}

export default Kit09;
