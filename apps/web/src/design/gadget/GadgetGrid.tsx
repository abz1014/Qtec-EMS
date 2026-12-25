import type { CSSProperties, ReactNode } from 'react';

export interface GridCell {
  /** 1-based start column / row (optional: auto-placed). */
  c?: number;
  r?: number;
  /** Column / row span (default 1). */
  w?: number;
  h?: number;
}

export interface GadgetGridProps {
  cols?: number;
  rows?: number;
  /** Gap in px (default 8). */
  gap?: number;
  /** Minimum row height in px (default 250). */
  minRow?: number;
  cells: readonly GridCell[];
  /** One child per cell, in order. */
  children: ReactNode;
}

export const GRID_DEFAULT_MIN_ROW = 250;

/** Inline style of the grid container (mockup `EMS.grid`): equal columns, rows share the height, min 250 px. */
export function gridStyle({
  cols = 3,
  rows = 1,
  gap,
  minRow = GRID_DEFAULT_MIN_ROW,
}: Pick<GadgetGridProps, 'cols' | 'rows' | 'gap' | 'minRow'>): CSSProperties {
  return {
    gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
    gridTemplateRows: `repeat(${rows}, minmax(${minRow}px, 1fr))`,
    // a card past the declared rows gets the same minimum height, not a sliver
    gridAutoRows: `minmax(${minRow}px, 1fr)`,
    ...(gap != null ? { gap: `${gap}px` } : {}),
  };
}

export function cellStyle(c: GridCell): CSSProperties {
  return {
    ...(c.c ? { gridColumnStart: c.c } : {}),
    ...(c.r ? { gridRowStart: c.r } : {}),
    gridColumnEnd: `span ${c.w ?? 1}`,
    gridRowEnd: `span ${c.h ?? 1}`,
  };
}

/** The card grid of a dashboard (mockup `EMS.grid`). Rows share the available height; the page scrolls below the minimum. */
export function GadgetGrid({ cells, children, ...layout }: GadgetGridProps) {
  const kids = Array.isArray(children) ? children : [children];
  // --ems-row-min and --ems-span repeat the minimum for CSS, where rows must grow (held-energy note)
  return (
    <div
      className="ems-grid"
      style={
        {
          ...gridStyle(layout),
          '--ems-row-min': `${layout.minRow ?? GRID_DEFAULT_MIN_ROW}px`,
        } as CSSProperties
      }
    >
      {cells.map((c, i) => (
        <div
          key={i}
          className="ems-cell"
          style={{ ...cellStyle(c), '--ems-span': c.h ?? 1 } as CSSProperties}
        >
          {kids[i]}
        </div>
      ))}
    </div>
  );
}
