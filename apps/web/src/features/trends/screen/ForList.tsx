import { useState } from 'react';
import { areaPicks, meterRows, readOf, siteReads, type Plant } from './plant';
import { EACH, SITE } from './view';

export type HealthTone = 'ok' | 'stale' | 'off' | 'gr';
export interface Health {
  tone: HealthTone;
  /** "Fresh", "offline since 07:35", "switched off". */
  text: string;
  /** Shown beside the meter when it is not simply fine. */
  note: string;
}
export type HealthOf = (deviceId: string) => Health | undefined;

export function Dot({ health }: { health: Health | undefined }) {
  return health ? (
    <span
      className={`ts-dot ${health.tone}`}
      role="img"
      aria-label={health.text}
      title={health.text}
    />
  ) : (
    <span className="ts-dot none" />
  );
}

/**
 * The only place the plant appears: a search box, quick picks and the meters by place, each with its health. One
 * click picks; there are no tick boxes. Retired and unplaced meters sit behind small links.
 */
export function ForList({
  plant,
  value,
  each,
  healthOf,
  onPick,
}: {
  plant: Plant;
  /** The place shown now. */
  value: string;
  /** Offer "Each meter" (Energy used only). */
  each: boolean;
  healthOf: HealthOf;
  onPick: (src: string) => void;
}) {
  const [text, setText] = useState('');
  const [showRetired, setShowRetired] = useState(false);
  const [showUnplaced, setShowUnplaced] = useState(false);
  const needle = text.trim().toLowerCase();
  const has = (name: string) => !needle || name.toLowerCase().includes(needle);

  const all = meterRows(plant);
  const rows = all.filter((r) => r.kind === 'meter' && has(r.name));
  const shown = needle ? rows : all;
  const areas = areaPicks(plant).filter((a) => has(a.name));
  const retired = [...plant.retired].map((id) => ({ id, name: plant.names.get(id) ?? id }));
  const unplaced = plant.unassigned.filter((u) => !plant.retired.has(u.id));
  const site = readOf(plant, SITE).ids;
  const singleIncomer = site.length === 1 ? site[0] : undefined;

  const meter = (id: string, name: string, depth: number, total = false) => {
    const health = healthOf(id);
    const src = `dev:${id}`;
    return (
      <button
        key={id}
        type="button"
        className="ts-mi"
        style={{ paddingLeft: 14 + depth * 16 }}
        aria-current={value === src ? 'true' : undefined}
        onClick={() => onPick(src)}
      >
        <Dot health={health} />
        <span>{name}</span>
        {total && <span className="ts-chip">Total</span>}
        {health?.note && <span className="ts-meta">{health.note}</span>}
      </button>
    );
  };

  return (
    <div className="ts-for">
      <input
        type="search"
        className="ts-search"
        data-autofocus
        aria-label="Search a meter or area"
        placeholder="Search a meter or area, e.g. compressor"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {(has('Whole site') || areas.length > 0 || each) && <h3 className="ts-mh">Quick picks</h3>}
      {has('Whole site') && (
        <button
          type="button"
          className="ts-mi"
          aria-current={value === SITE || value === plant.rootId ? 'true' : undefined}
          onClick={() => onPick(SITE)}
        >
          <Dot health={singleIncomer ? healthOf(singleIncomer) : undefined} />
          <b>Whole site</b>
          <span className="ts-meta">{siteReads(plant)}</span>
        </button>
      )}
      {each && has('Each meter') && (
        <button
          type="button"
          className="ts-mi"
          aria-current={value === EACH ? 'true' : undefined}
          onClick={() => onPick(EACH)}
        >
          <span className="ts-dot none" />
          <span>Each meter</span>
          <span className="ts-meta">stacked bars</span>
        </button>
      )}
      {areas.map((a) => (
        <button
          key={a.src}
          type="button"
          className="ts-mi"
          aria-current={value === a.src ? 'true' : undefined}
          onClick={() => onPick(a.src)}
        >
          <span className="ts-dot none" />
          <span>{a.name}</span>
        </button>
      ))}
      <h3 className="ts-mh">All meters, by place</h3>
      {shown.map((r, i) =>
        r.kind === 'heading' ? (
          <div key={`h${i}`} className="ts-place" style={{ paddingLeft: 14 + r.depth * 16 }}>
            {r.name}
          </div>
        ) : (
          meter(r.deviceId, r.name, r.depth, r.isTotal)
        ),
      )}
      {needle && unplaced.filter((u) => has(u.name)).map((u) => meter(u.id, u.name, 0))}
      {needle && rows.length === 0 && areas.length === 0 && !unplaced.some((u) => has(u.name)) && (
        <p className="ts-hint">No meter or area with that name.</p>
      )}
      {!needle && showUnplaced && (
        <>
          <div className="ts-place">Not placed yet</div>
          {unplaced.map((u) => meter(u.id, u.name, 1))}
        </>
      )}
      {showRetired && (
        <>
          <div className="ts-place">Retired (not counted, not plotted)</div>
          {retired.map((r) => (
            <div key={r.id} className="ts-mi off" style={{ paddingLeft: 30 }}>
              <Dot health={{ tone: 'gr', text: 'retired', note: '' }} />
              <span>{r.name}</span>
            </div>
          ))}
        </>
      )}
      <p className="ts-hint">
        <span className="ts-dot ok" aria-hidden /> green live ·{' '}
        <span className="ts-dot stale" aria-hidden /> amber late ·{' '}
        <span className="ts-dot off" aria-hidden /> red offline ·{' '}
        <span className="ts-dot gr" aria-hidden /> grey off or retired.
        {retired.length > 0 && (
          <button type="button" className="ts-lnk" onClick={() => setShowRetired((v) => !v)}>
            {showRetired ? 'Hide' : 'Show'} retired meters ({retired.length})
          </button>
        )}
        {unplaced.length > 0 && !needle && (
          <button type="button" className="ts-lnk" onClick={() => setShowUnplaced((v) => !v)}>
            {showUnplaced ? 'Hide' : 'Show'} meters not placed yet ({unplaced.length})
          </button>
        )}
      </p>
    </div>
  );
}
