import { UI_ICON_INNER, type UiIconName } from './uiIconMarkup';

export interface UiIconProps {
  name: UiIconName;
  /** Pixel size, mockup default 18. */
  size?: number;
  className?: string;
}

/** Mockup 24x24 stroke icon (`EMS.icons`). Colour comes from `currentColor`. */
export function UiIcon({ name, size = 18, className }: UiIconProps) {
  const filled = name === 'kebab';
  return (
    <svg
      className={className ? `ico ${className}` : 'ico'}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill={filled ? 'currentColor' : 'none'}
      stroke={filled ? undefined : 'currentColor'}
      strokeWidth={filled ? undefined : 2}
      strokeLinecap={filled ? undefined : 'round'}
      strokeLinejoin={filled ? undefined : 'round'}
      aria-hidden="true"
      data-icon={name}
      dangerouslySetInnerHTML={{ __html: UI_ICON_INNER[name] }}
    />
  );
}
