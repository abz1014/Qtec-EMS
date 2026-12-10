import type { KioskParams } from './kioskParams';

/** The only chrome left in kiosk mode: an Exit button and, when needed, a note about the rotation interval. */
export function KioskChrome({ params, onExit }: { params: KioskParams; onExit: () => void }) {
  return (
    <div className="kiosk-chrome q-noprint">
      {params.note && (
        <span className="kiosk-note" role="status">
          {params.note}
        </span>
      )}
      <button type="button" className="kiosk-exit" onClick={onExit} aria-label="Exit kiosk">
        Exit kiosk
      </button>
    </div>
  );
}
