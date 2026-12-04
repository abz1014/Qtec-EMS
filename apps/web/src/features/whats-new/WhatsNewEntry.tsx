import { Link, useLocation } from 'react-router-dom';
import { parseV2Route } from '@/app/shell/librarySpec';
import { GadgetCard, PreviewBadge } from '@/design/gadget';
import '@/features/reports/v2/reports-v2.css';
import { RELEASES, type Release } from './releases';
import './whats-new.css';

const TABS: [string, string, string][] = [
  [
    'Dashboards',
    '/dashboards/plant-energy/summary',
    'Gadget dashboards: plant summary, energy, cost, ranking, heat maps, Sankey, live operations and power quality.',
  ],
  [
    'Diagrams',
    '/diagrams/one-line',
    'One-line diagram, communications topology, meter list and per-meter device pages.',
  ],
  [
    'Trends',
    '/trends/site-load',
    'Time-series charts for load, voltage, current, power factor, demand and energy; build your own.',
  ],
  [
    'Alarms',
    '/alarms/active',
    'Active, unacknowledged and historical alarms plus system events, with acknowledge.',
  ],
  [
    'Reports',
    '/reports/energy-usage',
    'Generate printable reports for energy, demand, power factor, data health, alarms and CO2.',
  ],
  [
    'Saved Reports',
    '/saved-reports',
    'Previously saved report runs; open one to preview, print or export.',
  ],
  [
    'Setup',
    '/setup',
    'Hierarchy, site settings, tariff, alarm rules and users (gear icon, top right).',
  ],
];

function ReleaseCard({ r, focus }: { r: Release; focus: boolean }) {
  return (
    <article className={`wn-rel${focus ? ' focus' : ''}`}>
      <div className="wn-relhead">
        <span className="wn-ver">{r.ver}</span>
        <h3 className="wn-name">{r.name}</h3>
        {r.tag === 'Released' ? (
          <span className="g-badge wn-ok">{r.tag}</span>
        ) : (
          <PreviewBadge>{r.tag}</PreviewBadge>
        )}
        <span className="wn-date">{r.date}</span>
      </div>
      <ul className="wn-list">
        {r.items.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </article>
  );
}

/** What's New tab: release notes from the build-time markdown files, quick links and what each tab does. */
export function WhatsNewEntry() {
  const { pathname } = useLocation();
  const id = parseV2Route(pathname)?.item;
  const one = RELEASES.find((r) => r.id === id);
  return (
    <div className="rep-page">
      <h1 className="sr-only">What&apos;s New</h1>
      <div className="wn-grid">
        <div className="wn-col">
          <div className="rep-card">
            <GadgetCard
              title={one ? `${one.ver} release notes` : 'Release notes'}
              subtitle={one ? 'Selected release' : 'Latest first'}
              subtitleTz={false}
            >
              {() => (
                <div className="wn-scroll">
                  {(one ? [one] : RELEASES).map((r, i) => (
                    <ReleaseCard key={r.id} r={r} focus={!one && i === 0} />
                  ))}
                  {one && (
                    <Link className="wn-all" to="/whats-new">
                      All releases
                    </Link>
                  )}
                </div>
              )}
            </GadgetCard>
          </div>
        </div>
        <div className="wn-col">
          <div className="rep-card">
            <GadgetCard title="Quick links" subtitle="Jump straight to a tab" subtitleTz={false}>
              {() => (
                <div className="wn-links">
                  {TABS.map(([name, to]) => (
                    <Link key={name} className="wn-link" to={to}>
                      {name}
                    </Link>
                  ))}
                </div>
              )}
            </GadgetCard>
          </div>
          <div className="rep-card">
            <GadgetCard title="What each tab does" subtitleTz={false}>
              {() => (
                <div className="wn-scroll">
                  <dl className="wn-tabs">
                    {TABS.map(([name, to, desc]) => (
                      <div key={name}>
                        <dt>
                          <Link to={to}>{name}</Link>
                        </dt>
                        <dd>{desc}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}
            </GadgetCard>
          </div>
        </div>
      </div>
    </div>
  );
}
