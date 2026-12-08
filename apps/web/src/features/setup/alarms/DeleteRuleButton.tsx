import { useState } from 'react';
import { Button, Dialog } from '@/design';

/** "Delete rule" that asks first: the rule is gone for every user once confirmed. */
export function DeleteRuleButton({
  ruleLabel,
  ariaLabel,
  pending,
  disabledReason,
  onConfirm,
}: {
  /** Names the rule in the question, e.g. `The Voltage rule (Utilities)`; it is followed by "will stop being checked". */
  ruleLabel: string;
  ariaLabel: string;
  pending: boolean;
  disabledReason?: string;
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => setOpen(true)}
        disabled={pending}
        disabledReason={disabledReason}
        aria-label={ariaLabel}
      >
        Delete rule
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Delete this rule?">
        <p className="mt-0 text-sm text-muted">
          {ruleLabel} will stop being checked, for every user. This cannot be undone.
        </p>
        <div className="flex justify-end gap-3">
          <Button size="sm" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="danger"
            onClick={() => {
              setOpen(false);
              onConfirm();
            }}
          >
            Delete
          </Button>
        </div>
      </Dialog>
    </>
  );
}
