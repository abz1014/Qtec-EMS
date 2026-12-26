import type { Ref } from 'react';

/** The messages at the foot of the page: one column, so that they never cover each other. */
export function AlarmMessages({
  toast,
  failure,
  onClose,
  closeRef,
}: {
  toast: string | null;
  failure: string | null;
  onClose: () => void;
  closeRef?: Ref<HTMLButtonElement>;
}) {
  if (!toast && !failure) return null;
  return (
    <div className="alarms-toasts">
      {failure && (
        <div className="alarms-toast alarms-toast-stays" role="alert">
          {failure}
          <button ref={closeRef} type="button" onClick={onClose}>
            Close
          </button>
        </div>
      )}
      {toast && (
        <div className="alarms-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
