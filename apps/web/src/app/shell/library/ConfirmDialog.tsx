import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

/** Small modal confirm (delete). Esc cancels, focus starts on Cancel and returns to the opener. */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    cancel.current?.focus();
    return () => opener?.focus?.();
  }, []);
  return createPortal(
    <div className="lib-dlg-back" onMouseDown={onCancel}>
      <div
        className="lib-dlg"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="lib-dlg-title"
        aria-describedby="lib-dlg-msg"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') onCancel();
          if (e.key === 'Tab') {
            const [a, b] = [cancel.current, confirm.current];
            if (e.shiftKey && document.activeElement === a) {
              e.preventDefault();
              b?.focus();
            } else if (!e.shiftKey && document.activeElement === b) {
              e.preventDefault();
              a?.focus();
            }
          }
        }}
      >
        <h2 id="lib-dlg-title">{title}</h2>
        <p id="lib-dlg-msg">{message}</p>
        <div className="lib-dlg-btns">
          <button ref={cancel} type="button" onClick={onCancel}>
            Cancel
          </button>
          <button ref={confirm} type="button" className="danger" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.querySelector('.ems-v2') ?? document.body,
  );
}
