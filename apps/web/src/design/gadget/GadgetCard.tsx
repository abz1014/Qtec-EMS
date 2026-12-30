import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { PeriodPreset } from '@qtech-ems/contracts';
import { PopMenu, type PopItem } from '@/app/shell/PopMenu';
import { downloadCsv, toCsv as csvText, withCsvNote } from '@/features/dashboards/gadgets/csv';
import { GadgetIcon } from './icons';
import { MaximizeOverlay, type GadgetCsv } from './MaximizeOverlay';
import { PeriodSelect } from './PeriodSelect';
import { usePeriodCutContext } from './periodCut';
import { periodSubtitle } from './periodText';
import { GadgetCsvContext } from './useGadgetCsv';

export interface GadgetBodyInfo {
  maximized: boolean;
}

export interface GadgetCardProps {
  title: string;
  /** Preview pill text beside the title, e.g. "Preview - needs tariff setup". */
  badge?: string;
  /** Replaces the period range line. A function receives the range text. */
  subtitle?: string | ((rangeText: string) => string);
  /** false drops " (Pakistan Time)" from the period range line; a string replaces the label. */
  subtitleTz?: boolean | string;
  /** Periods offered (empty or absent: no dropdown). */
  periods?: readonly PeriodPreset[];
  /** Controlled period; when absent the card keeps its own state, starting at `periods[0]` (or `defaultPeriod`). */
  period?: PeriodPreset;
  defaultPeriod?: PeriodPreset;
  onPeriodChange?: (p: PeriodPreset) => void;
  /** Target of "Open in Trends": /trends/<trendId>, default site-load. */
  trendId?: string;
  /** Tabular data for the current period: drives Export CSV and the maximize table. */
  toCsv?: (period: PeriodPreset | null) => GadgetCsv | null;
  /**
   * For a table that is costly to build on every redraw: says whether there is one, and `toCsv` is then called
   * only on export and while the card is maximized. Absent: `toCsv` is called on every redraw.
   */
  csvReady?: boolean;
  /** A sentence about the figures, added as the last row of the CSV. */
  csvNote?: string | null;
  /** Registry detail content shown in the maximize overlay instead of chart + table. */
  detail?: ReactNode;
  /** "Edit" menu entry. Disabled with `editDisabledReason` when the dashboard is read-only. */
  onEdit?: () => void;
  editDisabledReason?: string;
  /** A warning about the figures, above the body and in the maximize overlay (the held-energy note). */
  notice?: (period: PeriodPreset | null, info: GadgetBodyInfo) => ReactNode;
  /** Epoch ms used for the range text (tests, fidelity clock). Default Date.now(). */
  now?: number;
  /** Body for the card and again for the maximized overlay. */
  children: (period: PeriodPreset | null, info: GadgetBodyInfo) => ReactNode;
}

function slug(title: string): string {
  return title.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
}

/**
 * A dashboard gadget card (mockup `EMS.gadget`): title row with optional Preview badge, period range line,
 * period dropdown, Maximize and the menu (Export CSV, Open in Trends, Edit), and the body.
 */
export function GadgetCard(props: GadgetCardProps) {
  const {
    title,
    badge,
    subtitle,
    subtitleTz,
    periods = [],
    onPeriodChange,
    trendId,
    toCsv,
    csvReady,
    csvNote,
    detail,
    onEdit,
    editDisabledReason,
    now,
    children,
    notice,
  } = props;
  const navigate = useNavigate();
  const [own, setOwn] = useState<PeriodPreset | null>(props.defaultPeriod ?? periods[0] ?? null);
  const period = props.period ?? own;
  const [maxed, setMaxed] = useState(false);
  const maxBtn = useRef<HTMLButtonElement>(null);

  const setPeriod = useCallback(
    (p: PeriodPreset) => {
      setOwn(p);
      onPeriodChange?.(p);
    },
    [onPeriodChange],
  );

  const cut = usePeriodCutContext();
  const range = period ? periodSubtitle(period, now ?? Date.now(), subtitleTz, cut) : '';
  const sub =
    typeof subtitle === 'function'
      ? subtitle(range)
      : typeof subtitle === 'string'
        ? subtitle
        : range;
  // Data reported by the bodies (`useGadgetCsv`); the `toCsv` prop wins when it returns something.
  const [reported, setReported] = useState<Record<string, GadgetCsv | null>>({});
  const register = useCallback((key: string, value: GadgetCsv | null) => {
    setReported((prev) => {
      if (value === null) {
        if (!(key in prev)) return prev;
        const { [key]: _gone, ...rest } = prev;
        void _gone;
        return rest;
      }
      return prev[key] === value ? prev : { ...prev, [key]: value };
    });
  }, []);
  const fromBody = useMemo(() => Object.values(reported).at(-1) ?? null, [reported]);
  const buildCsv = () => toCsv?.(period) ?? fromBody;
  // with `csvReady` only the maximized overlay needs the table while drawing
  const csv = csvReady === undefined || maxed ? buildCsv() : null;
  const hasCsv = csvReady === undefined ? csv !== null : csvReady || fromBody !== null;

  const exportCsv = () => {
    const data = csv ?? buildCsv();
    if (!data) return;
    downloadCsv(
      `${data.filename ?? slug(title)}.csv`,
      csvText({
        header: data.headers,
        rows: withCsvNote(data.rows, data.headers.length, csvNote),
      }),
    );
  };

  const items: PopItem[] = [
    { label: 'Export CSV', onClick: exportCsv, disabled: !hasCsv },
    { label: 'Open in Trends', onClick: () => navigate(`/trends/${trendId ?? 'site-load'}`) },
    {
      label: editDisabledReason ? `Edit (${editDisabledReason})` : 'Edit',
      onClick: onEdit,
      disabled: !onEdit || Boolean(editDisabledReason),
    },
  ];

  return (
    <GadgetCsvContext.Provider value={register}>
      <div className="gadget">
        <div className="g-head">
          <div className="g-titles">
            <div className="g-titlerow">
              <h2 className="g-title">{title}</h2>
              {badge && <span className="g-badge">{badge}</span>}
            </div>
            <div className="g-sub" hidden={!sub}>
              {sub}
            </div>
          </div>
          <div className="g-tools">
            {periods.length > 0 && period && (
              <PeriodSelect periods={periods} value={period} onChange={setPeriod} />
            )}
            <button
              type="button"
              className="g-ico"
              title="Maximize"
              aria-label="Maximize"
              aria-haspopup="dialog"
              ref={maxBtn}
              onClick={() => setMaxed(true)}
            >
              <GadgetIcon name="maximize" />
            </button>
            <PopMenu
              label="Gadget menu"
              triggerClass="g-ico"
              trigger={<GadgetIcon name="menu" />}
              items={items}
            />
          </div>
        </div>
        {notice?.(period, { maximized: false })}
        <div className="g-body">{children(period, { maximized: false })}</div>
        {maxed && (
          <MaximizeOverlay
            title={title}
            badge={badge}
            subtitle={sub}
            periods={periods}
            period={period}
            onPeriodChange={setPeriod}
            csv={csv}
            onDownload={exportCsv}
            detail={detail}
            notice={notice?.(period, { maximized: true })}
            onClose={() => setMaxed(false)}
            openerRef={maxBtn}
          >
            {children(period, { maximized: true })}
          </MaximizeOverlay>
        )}
      </div>
    </GadgetCsvContext.Provider>
  );
}
