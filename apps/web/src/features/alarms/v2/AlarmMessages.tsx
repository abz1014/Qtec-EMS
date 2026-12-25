/** The messages at the foot of the page: one column, so that they never cover each other. */
export function AlarmMessages({
  toast,
  failure,
  onClose,
}: {
  toast: string | null;
  failure: string | null;
  onClose: () => void;
}) {
  if (!toast && !failure) return null;
  return (
    <div className="alarms-toasts">
      {failure && (
        <div className="alarms-toast alarms-toast-stays" role="alert">
          {failure}
          <button type="button" onClick={onClose}>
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
