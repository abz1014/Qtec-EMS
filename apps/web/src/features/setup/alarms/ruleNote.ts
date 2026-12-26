import { errorText, savedByYou } from '@/features/account/errors';
import { ApiError } from '@/shared/api/client';
import type { RuleNote } from './RuleForm';

/** The note under a rule after a failed write. A 409 (stale If-Match) is said plainly; anything else is the API's text. */
export function failureNote(e: unknown, action: 'save' | 'delete'): RuleNote {
  if (e instanceof ApiError && e.status === 409 && !savedByYou(e)) {
    const cur = (e.body?.details as { currentRevision?: unknown } | undefined)?.currentRevision;
    const rev = typeof cur === 'number' ? ` (now revision ${cur})` : '';
    return {
      ok: false,
      conflict: true,
      text:
        action === 'save'
          ? `Someone else changed this rule${rev}. Your change was not saved. The latest version is shown; make the change again.`
          : `Someone else changed this rule${rev}. It was not deleted. The latest version is shown; delete it again if you still want to.`,
    };
  }
  // a delete stores nothing of the caller's: "your change may already be stored" would not be true
  if (action === 'delete' && savedByYou(e))
    return {
      ok: false,
      conflict: true,
      text: 'A newer version was saved under your name. The rule was not deleted. Check it and delete it again if you still want to.',
    };
  return { ok: false, conflict: savedByYou(e) || undefined, text: errorText(e) };
}
