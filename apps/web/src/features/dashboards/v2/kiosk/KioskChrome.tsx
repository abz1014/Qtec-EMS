import type { ReactNode } from 'react';
import type { KioskParams } from './kioskParams';

/**
 * The only chrome left in kiosk mode: a slim strip with the status the wall screen must keep showing (alarm
 * counters, data health and the clock, passed in as children), any note about the URL parameters, and the
 * Exit button. No menus, tabs or library.
 */
export function KioskChrome({
  params,
  onExit,
  children,
}: {
  params: KioskParams;
  onExit: () => void;
  children?: ReactNode;
}) {
  return (
    <header className="kiosk-chrome q-noprint">
      <div className="kiosk-status">{children}</div>
      {params.note && (
        <span className="kiosk-note" role="status">
          {params.note}
        </span>
      )}
      <button type="button" className="kiosk-exit" onClick={onExit} aria-label="Exit kiosk">
        Exit kiosk
      </button>
    </header>
  );
}
