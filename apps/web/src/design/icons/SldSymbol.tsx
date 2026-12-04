import { SLD_SVG, type SldName } from './sldMarkup';

export interface SldSymbolProps {
  name: SldName;
  /** Pixel size (square). Mockup draws symbols at 48 and scales them via the image box. */
  size?: number;
  /** Offline / retired look from the mockup (`.dg-meter.off image`): grey, 45 % opacity. */
  off?: boolean;
  /** Accessible name; omit for decorative use. */
  title?: string;
  className?: string;
}

/**
 * One-line-diagram symbol. Renders the mockup SVG unchanged (only width/height are rewritten
 * when `size` differs from 48). The markup is a static, trusted constant.
 */
export function SldSymbol({ name, size = 48, off = false, title, className }: SldSymbolProps) {
  const svg =
    size === 48
      ? SLD_SVG[name]
      : SLD_SVG[name].replace('width="48" height="48"', `width="${size}" height="${size}"`);
  return (
    <span
      className={['sld-sym', className].filter(Boolean).join(' ')}
      data-sld={name}
      style={{
        display: 'inline-flex',
        lineHeight: 0,
        ...(off ? { filter: 'grayscale(1) opacity(.45)' } : null),
      }}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
