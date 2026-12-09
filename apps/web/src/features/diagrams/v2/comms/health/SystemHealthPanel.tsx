import { Link } from 'react-router-dom';
import { useLiveStore } from '@/shared/live/store';
import { useActiveSite } from '@/shared/site';
import { StatusIcon, type IconKind } from '../CommsDiagram';
import type { CommsModel } from '../model';
import { useServerHealth, useSystemHealthAlarms } from './api';
import {
  COUNTER_LABELS,
  STATE_WORD,
  buildHealthModel,
  type HealthCounter,
  type HealthItem,
  type HealthState,
} from './model';
import './health.css';

const ICON: Record<HealthState, IconKind> = { ok: 'ok', warn: 'warn', bad: 'bad', unknown: 'idle' };

/** Icon plus the state word: the state is never carried by colour alone. */
function State({ state }: { state: HealthState }) {
  return (
    <span className={`hp-state ${state}`}>
      <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden="true">
        <StatusIcon cx={8} cy={8} kind={ICON[state]} />
      </svg>
      <span>{STATE_WORD[state]}</span>
    </span>
  );
}

function Item({ item }: { item: HealthItem }) {
  return (
    <li className="hp-card" data-testid={`health-${item.id}`} data-state={item.state}>
      <h3>{item.label}</h3>
      <State state={item.state} />
      <p>{item.text}</p>
    </li>
  );
}

function Counter({ c }: { c: HealthCounter }) {
  return (
    <li className="hp-counter" data-testid={`health-writes-${c.key}`} data-state={c.state}>
      <span className="hp-counter-n">{c.value}</span>
      <span className="hp-counter-l">{c.label}</span>
      <State state={c.state} />
      <span className="hp-counter-h">{c.hint}</span>
    </li>
  );
}

/**
 * System Health on Communications (DEV-035): upstream and live status, the collector, the alarm write counters
 * of `/health`, the open communication-loss and stale alarms, and the offline meters. Counts and states only:
 * `/health` is public, so nothing here shows a host, a port or a secret.
 */
export function SystemHealthPanel({ comms }: { comms: CommsModel }) {
  const { siteId } = useActiveSite();
  const stream = useLiveStore((s) => s.status);
  const health = useServerHealth();
  const alarms = useSystemHealthAlarms(siteId);
  const m = buildHealthModel({
    health: health.data,
    healthError: health.isError,
    stream,
    comms,
    alarms: alarms.data?.items,
    alarmsError: alarms.isError,
    alarmsMore: !!alarms.data?.nextCursor,
  });
  const n = (v: number) =>
    m.alarms.known ? `${m.alarms.atLeast ? 'at least ' : ''}${v}` : 'Unknown';
  return (
    <section
      className="hp"
      aria-labelledby="hp-title"
      data-testid="comms-health"
      data-state={m.overall}
    >
      <header className="hp-head">
        <h2 id="hp-title">System health</h2>
        <State state={m.overall} />
      </header>
      <ul className="hp-items" aria-label="Status">
        {m.items.map((it) => (
          <Item key={it.id} item={it} />
        ))}
      </ul>
      <div className="hp-cols">
        <section className="hp-box" aria-labelledby="hp-alarms-t">
          <h3 id="hp-alarms-t">Communication and stale alarms</h3>
          <dl className="hp-alarms" data-testid="health-alarms">
            <div data-testid="health-comm-loss">
              <dt>Communication loss</dt>
              <dd>{n(m.alarms.commLoss)}</dd>
            </div>
            <div data-testid="health-stale">
              <dt>Stale values</dt>
              <dd>{n(m.alarms.stale)}</dd>
            </div>
          </dl>
          <p className="hp-note">
            Open alarms: active, or cleared and not yet acknowledged; info priority is not counted.{' '}
            <Link to="/alarms/events">System events</Link>
          </p>
        </section>
        <section className="hp-box" aria-labelledby="hp-writes-t">
          <h3 id="hp-writes-t">Alarm writes</h3>
          {m.counters ? (
            <ul className="hp-counters" aria-label="Alarm write counters">
              {m.counters.map((c) => (
                <Counter key={c.key} c={c} />
              ))}
            </ul>
          ) : (
            <>
              <p className="hp-note" data-testid="health-writes-none">
                {health.isError || !health.data
                  ? 'The counters could not be read.'
                  : 'No write counters reported'}
              </p>
              <ul className="hp-counters" aria-label="Alarm write counters">
                {COUNTER_LABELS.map((l) => (
                  <li key={l} className="hp-counter">
                    <span className="hp-counter-n" aria-label="not reported">
                      –
                    </span>
                    <span className="hp-counter-l">{l}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      </div>
      <section className="hp-box" aria-labelledby="hp-off-t">
        <h3 id="hp-off-t">Offline meters ({m.offline.length})</h3>
        {m.offline.length === 0 ? (
          <p className="hp-note" data-testid="health-offline-none">
            Every meter is answering.
          </p>
        ) : (
          <ul className="hp-offline" data-testid="health-offline">
            {m.offline.map((d) => (
              <li key={d.id} data-device={d.id}>
                <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden="true">
                  <StatusIcon cx={8} cy={8} kind="bad" />
                </svg>
                <Link to={`/diagrams/device/${encodeURIComponent(d.id)}`}>{d.name}</Link>
                <span className="hp-off-c">Connection {d.connection}</span>
                <span className="hp-off-s">{d.since}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="hp-hint" data-testid="health-hint">
        Connection ids are shown to every user. Never put a host name or an IP address in a
        connection id.
      </p>
    </section>
  );
}
