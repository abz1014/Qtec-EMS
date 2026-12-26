import { useMemo, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth, ROLE_LABEL } from '@/app/auth';
import { ApiError } from '@/shared/api/client';
import { useHeldCount } from '@/shared/energyReview/queries';
import { GadgetCard, PreviewBadge } from '@/design/gadget';
import {
  useAlarmRules,
  useAlarmRulesAll,
  useOverview,
  useSiteSettings,
} from '@/shared/api/queries';
import { useHierarchy } from '@/shared/hierarchy';
import { useActiveSite } from '@/shared/site';
import { useProductionCalendar } from '@/shared/api/queries';
import {
  demandDocRules,
  fmtNum,
  ruleRows,
  tariffRows,
  tileModels,
  treeRows,
  userStatus,
  usersForCard,
  type TileModel,
} from './model';
import { useBilling } from '../bill/useBilling';
import { useKpiEntryCount, useTariffDoc, useUserList, useWeatherLocation } from './useSetupHome';
import '../setupV2.css';
import './setupHome.css';

const Pill = ({ text, cls = '' }: { text: string; cls?: string }) => (
  <span className={`rep-tag ${cls}`}>{text}</span>
);

function Table({ headers, children }: { headers: string[]; children: ReactNode }) {
  return (
    <div className="rep-tblwrap">
      <table className="rep-tbl">
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

const Loading = () => (
  <p className="rep-empty" role="status">
    Loading...
  </p>
);

function Card({
  title,
  sub,
  extra,
  children,
}: {
  title: string;
  sub: string;
  extra?: string;
  children: ReactNode;
}) {
  return (
    <div className={`rep-card${extra ? ` ${extra}` : ''}`}>
      <GadgetCard title={title} subtitle={sub} subtitleTz={false} trendId="site-load">
        {() => children}
      </GadgetCard>
    </div>
  );
}

function HierarchyCard() {
  const nav = useNavigate();
  const { siteId } = useActiveSite();
  const h = useHierarchy(siteId, { enabled: !!siteId });
  const overview = useOverview();
  const offline = useMemo(
    () => new Set((overview.data?.devices ?? []).filter((d) => !d.online).map((d) => d.id)),
    [overview.data],
  );
  const rows = useMemo(() => (h.data ? treeRows(h.data, offline) : []), [h.data, offline]);
  return (
    <Card
      title="Hierarchy"
      sub="Site tree. Retired meters are flagged and counted only up to their retirement date."
      extra="set-tall"
    >
      {h.isError ? (
        <p role="alert" className="rep-empty">
          Could not load the hierarchy.
        </p>
      ) : !h.data ? (
        <Loading />
      ) : rows.length === 0 ? (
        <p className="rep-empty">No hierarchy yet. Open the editor to build the site tree.</p>
      ) : (
        <div className="rep-tree set-tree">
          {rows.map((r) => (
            <div
              key={r.id}
              className={`rep-node${r.retired ? ' retired' : ''}`}
              style={{ paddingLeft: `${6 + r.depth * 18}px` }}
            >
              <span className="set-type">{r.type}</span>
              <span className="rep-nname">{r.name}</span>
              {r.retired ? (
                <Pill text="retired" />
              ) : r.isTotal ? (
                <Pill text="site total" cls="ok" />
              ) : r.offline ? (
                <Pill text="offline" cls="warn" />
              ) : null}
              <button
                type="button"
                className="btn-ghost set-mini"
                aria-label={`Edit ${r.name} in the hierarchy editor`}
                onClick={() => nav('/setup/hierarchy')}
              >
                Edit
              </button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function SiteSettingsCard() {
  const nav = useNavigate();
  const { site, siteId } = useActiveSite();
  const s = useSiteSettings(siteId);
  const t = useTariffDoc();
  const kv: [string, string][] = [
    ['Site name', site?.name ?? '—'],
    ['Time zone', 'Pakistan Time'],
    [
      'Contract MDI',
      s.data?.contractMdiKw != null
        ? `${fmtNum(s.data.contractMdiKw)} kW`
        : s.isLoading
          ? '—'
          : 'Not set',
    ],
    [
      'Emission factor',
      s.data?.emissionFactorKgPerKwh != null
        ? `${fmtNum(s.data.emissionFactorKgPerKwh)} kg/kWh`
        : s.isLoading
          ? '—'
          : 'Not set',
    ],
    ['Currency', 'PKR'],
  ];
  return (
    <Card title="Site settings" sub="Contract, emissions and tariff">
      <div className="set-pad">
        <dl className="rep-params set-kv">
          {kv.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <div className="set-tarhead">
          <h3 className="rep-h3">Tariff (time of use)</h3>
          <span className="set-new">New</span>
        </div>
        <Table headers={['Component', 'Window', 'Rate']}>
          {tariffRows(t.data).map((r) => (
            <tr key={r.component}>
              <td>{r.component}</td>
              <td>{r.window}</td>
              <td>{r.rate}</td>
            </tr>
          ))}
        </Table>
        <div className="set-actions">
          <button type="button" className="btn-ghost" onClick={() => nav('/setup/settings')}>
            Edit settings
          </button>
        </div>
      </div>
    </Card>
  );
}

function AlarmRulesCard() {
  const nav = useNavigate();
  const { siteId } = useActiveSite();
  const rules = useAlarmRules(siteId);
  const all = useAlarmRulesAll(siteId);
  const s = useSiteSettings(siteId);
  const rows = ruleRows(
    rules.data?.rules ?? [],
    s.data?.contractMdiKw,
    demandDocRules(all.data?.rules),
    s.data,
  );
  const cls = (p: string) => (p === 'High' ? 'bad' : p === 'Medium' ? 'warn' : '');
  return (
    <Card title="Alarm rules" sub="Thresholds that raise alarms">
      {rules.isError ? (
        <p role="alert" className="rep-empty">
          Could not load the alarm rules.
        </p>
      ) : !rules.data || all.isPending ? (
        <Loading />
      ) : (
        <Table headers={['Rule', 'Condition', 'Priority', 'Enabled']}>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{r.rule}</td>
              <td>{r.condition}</td>
              <td>
                <Pill text={r.priority} cls={cls(r.priority)} />
              </td>
              <td>{r.enabled ? 'Yes' : 'No'}</td>
            </tr>
          ))}
        </Table>
      )}
      <div className="set-actions">
        <button type="button" className="btn-ghost" onClick={() => nav('/setup/alarms')}>
          Edit rules
        </button>
      </div>
    </Card>
  );
}

function UsersCard() {
  const nav = useNavigate();
  const { can } = useAuth();
  const allowed = can('users.manage');
  const users = useUserList(allowed);
  const shown = users.data ? usersForCard(users.data) : [];
  const total = users.data?.length ?? 0;
  return (
    <Card
      title="Users"
      sub={
        total > shown.length
          ? `Showing ${shown.length} of ${total} accounts`
          : 'Accounts that can sign in'
      }
    >
      {!allowed ? (
        <p className="rep-empty">Only administrators can see and manage accounts.</p>
      ) : users.isError ? (
        <p role="alert" className="rep-empty">
          Could not load the users.
        </p>
      ) : !users.data ? (
        <Loading />
      ) : (
        <Table headers={['Name', 'Role', 'Username', 'Status']}>
          {shown.map((u) => {
            const st = userStatus(u);
            return (
              <tr key={u.id}>
                <td>{u.displayName}</td>
                <td>{ROLE_LABEL[u.role]}</td>
                <td>{u.username}</td>
                <td>
                  <Pill text={st} cls={st === 'Active' ? 'ok' : st === 'Locked' ? 'bad' : 'warn'} />
                </td>
              </tr>
            );
          })}
        </Table>
      )}
      {allowed && (
        <div className="set-actions">
          <button type="button" className="btn-ghost" onClick={() => nav('/setup/users')}>
            Add user
          </button>
        </div>
      )}
    </Card>
  );
}

function Tile({ t }: { t: TileModel }) {
  const body = (
    <>
      <span className="set-tile-head">
        <span className="set-tile-title">{t.title}</span>
        {t.badge && <PreviewBadge>{t.badge}</PreviewBadge>}
      </span>
      <span className={`set-tile-value${t.state === 'not_set' ? ' unset' : ''}`}>{t.value}</span>
      <span className="set-tile-desc">{t.description}</span>
    </>
  );
  return t.to ? (
    <Link to={t.to} className="set-tile" data-tile={t.id} data-state={t.state}>
      {body}
    </Link>
  ) : (
    <div className="set-tile preview" data-tile={t.id} data-state={t.state} aria-disabled="true">
      {body}
    </div>
  );
}

function Tiles() {
  const { can } = useAuth();
  const { siteId } = useActiveSite();
  const h = useHierarchy(siteId, { enabled: !!siteId });
  const tariff = useTariffDoc();
  const weather = useWeatherLocation();
  const kpi = useKpiEntryCount(siteId);
  const calendar = useProductionCalendar();
  const billing = useBilling(siteId);
  const supplyNames = useMemo(
    () =>
      (h.data?.nodes ?? [])
        .filter((n) => n.kind === 'supply' || n.kind === 'transformer')
        .map((n) => n.name),
    [h.data],
  );
  const tiles = tileModels({
    supplyNames,
    tariff: tariff.data,
    weather: weather.data?.location,
    loaded: { supply: !!h.data, tariff: !tariff.isLoading, weather: !weather.isLoading },
    kpiEntries: kpi.data,
    bills: billing.data?.connections,
    billsUnavailable: billing.error instanceof ApiError && billing.error.status === 409,
    productionDay: calendar.data
      ? {
          dayStart: calendar.data.today.dayStart,
          shifts: (
            calendar.data.rules.find((r) => r.state === 'current') ?? calendar.data.rules[0]!
          ).shifts.length,
        }
      : undefined,
  }).filter((t) => !t.permission || can(t.permission));
  return (
    <section className="set-tiles" aria-label="More setup">
      <h2 className="set-tiles-h">More setup</h2>
      <div className="set-tilegrid">
        {tiles.map((t) => (
          <Tile key={t.id} t={t} />
        ))}
        <HeldTile />
      </div>
    </section>
  );
}

/** The way to the held readings (C-1), with the number that wait. */
function HeldTile() {
  const waiting = useHeldCount();
  // not on SQL Server, which has no guard
  if (waiting === undefined) return null;
  return (
    <Tile
      t={{
        id: 'held',
        title: 'Held energy readings',
        value: waiting === 0 ? 'Nothing waiting' : `${waiting} waiting for review`,
        description: 'Counter jumps that are not counted until someone decides.',
        state: waiting === 0 ? 'ready' : 'not_set',
        to: '/setup/held-energy',
      }}
    />
  );
}

/** Setup home (shot 20): the mockup's four cards, then the extra tiles (DEV-013). */
export function SetupHome() {
  return (
    <div className="rep-view">
      <div className="rep-page">
        <div className="set-grid">
          <HierarchyCard />
          <SiteSettingsCard />
          <AlarmRulesCard />
          <UsersCard />
        </div>
        <Tiles />
      </div>
    </div>
  );
}
