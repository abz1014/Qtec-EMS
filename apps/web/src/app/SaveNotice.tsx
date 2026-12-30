import { useStore } from 'zustand';
import { Button } from '@/design';
import { closeSaveNotice, saveNoticeStore } from '@/shared/lib/saveNotice';
import { useMaybeAuth } from './auth';

/** The message for a Save that failed after its editor was left, on whichever page is open. */
export function SaveNotice() {
  const notice = useStore(saveNoticeStore, (s) => s.notice);
  const userId = useMaybeAuth()?.me?.user.id;
  // another person may sign in on the same tab
  if (!notice || notice.userId !== userId) return null;
  return (
    <div
      role="alert"
      className="q-noprint fixed inset-x-3 bottom-3 z-[4000] mx-auto flex max-h-[50vh] max-w-[640px] flex-wrap items-center justify-end gap-3 overflow-y-auto rounded-[var(--r-lg)] border border-[var(--bad)] bg-surface p-3 text-sm text-ink shadow-[var(--sh)]"
    >
      <span className="min-w-0 flex-[1_1_220px] break-words">{notice.text}</span>
      <Button size="sm" onClick={closeSaveNotice}>
        Close message
      </Button>
    </div>
  );
}
