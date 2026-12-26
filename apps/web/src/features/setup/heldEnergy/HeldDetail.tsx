import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import {
  ENERGY_REVIEW_NOTE_MAX,
  EnergyReviewSchema,
  type EnergyReviewReading,
  type EnergyReviewRequest,
  type HeldEnergy,
  type HeldEnergyDetail,
} from '@qtech-ems/contracts';
import { useAuth } from '@/app/auth';
import { Dialog } from '@/design';
import { errorText } from '@/features/account/errors';
import { ApiError, NoNetworkError } from '@/shared/api/client';
import { useHeldDetail, useReviewHeld } from '@/shared/energyReview/queries';
import {
  OUTSIDE_REJECT_TEXT,
  PART_TEXT,
  UPDATE_TIME,
  acrossChange,
  counterText,
  decisionText,
  durationText,
  jumpSentence,
  jumpText,
  outsidePlace,
  toleranceText,
  totalsText,
  waitingSince,
  whenText,
} from '@/shared/energyReview/text';
import { stayedUp, wrongLooking } from './wrongLooking';

const MARK = { previous: 'Before the jump', current: 'After the jump' } as const;
function ReadingsTable({ h }: { h: HeldEnergyDetail }) {
  // a decided jump has nothing left to mark
  const open = !h.review;
  const odd = open ? wrongLooking(h.readings) : null;
  return (
    <>
      <div className="rep-tblwrap">
        <table className="rep-tbl hr-readings" aria-label="Counter readings around the jump">
          <thead>
            <tr>
              <th>Time (PKT)</th>
              <th className="num">Counter value</th>
              <th className="num">Change</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            {h.readings.map((r, i) => {
              const last = h.readings[i - 1];
              const notes = [
                r.role && MARK[r.role],
                i === odd && r.role === 'previous' && 'The counter dropped here',
                r.rejected && 'Marked wrong by a decision',
              ].filter(Boolean);
              return (
                <tr key={r.time} className={i === odd ? 'hr-odd' : r.role ? 'hr-jump' : undefined}>
                  <td>{whenText(r.time)}</td>
                  <td className="num">{counterText(r.value, r.unit)}</td>
                  <td className="num">
                    {last && last.unit === r.unit ? counterText(r.value - last.value, r.unit) : '—'}
                  </td>
                  <td>{notes.join('. ')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {open &&
        odd === null &&
        (stayedUp(h.readings) ? (
          <p>
            The counter stayed at the new level after the jump. This can be real energy or a changed
            meter. Rejecting one reading will not remove it. If you are not sure, leave it waiting.
          </p>
        ) : (
          <p>
            It is not clear which reading is wrong. The wrong one does not fit the readings before
            and after it. If you are not sure, leave it waiting.
          </p>
        ))}
      {h.unit && h.unit !== h.jumpUnit && (
        <p className="rep-hint">
          Counter values are in {h.unit}. The jump and the limit are in {h.jumpUnit}.
        </p>
      )}
      {h.readings.some((r) => r.unit !== h.unit) && (
        <p className="rep-hint">
          The unit of this counter has changed since the jump was held: check the unit of each
          value.
        </p>
      )}
    </>
  );
}

function HeldAgain({ h, onOpen }: { h: HeldEnergy; onOpen: (id: string) => void }) {
  const r = h.review;
  // only a stretch that still waits is something to decide; a closed one is history
  if (!r?.heldAgainId || !r.heldAgainOpen) return null;
  return (
    <p>
      {r.decision === 'reject'
        ? 'The energy between the good readings is still too much and is held again. '
        : 'A jump over the same time is held again. '}
      <button type="button" className="btn-ghost" onClick={() => onOpen(r.heldAgainId!)}>
        Open the reading held again
      </button>
    </p>
  );
}

function Decided({
  h,
  onOpen,
  message,
}: {
  h: HeldEnergy;
  onOpen: (id: string) => void;
  /** Set when a check after a failed save found the decision: it takes the focus. */
  message?: RefObject<HTMLDivElement>;
}) {
  const review = h.review!;
  return (
    <div className="hr-box" ref={message} tabIndex={-1}>
      <h3 className="rep-h3">Decision</h3>
      <p>
        <b>{decisionText(h)}</b> by {review.reviewedBy} on {whenText(review.reviewedAt)}.
      </p>
      <p className="hr-note-cell">Note: {review.note}</p>
      <p>{totalsText(h)}</p>
      <HeldAgain h={h} onOpen={onOpen} />
    </div>
  );
}

/** A 409 that carries the decision that was already taken, here or on the jump next to this one. */
function takenDecision(error: unknown) {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const details = error.body?.details as { review?: unknown; reviewedId?: unknown } | undefined;
  const review = EnergyReviewSchema.safeParse(details?.review);
  if (!review.success) return null;
  const reviewedId = typeof details?.reviewedId === 'string' ? details.reviewedId : null;
  return { message: error.message, review: review.data, reviewedId };
}

function Taken({
  error,
  id,
  onOpen,
  message,
}: {
  error: unknown;
  id: string;
  onOpen: (id: string) => void;
  message?: RefObject<HTMLDivElement>;
}) {
  const taken = takenDecision(error)!;
  return (
    <div role="alert" className="hr-banner bad" ref={message} tabIndex={-1}>
      <p>
        {listWords(taken.message)} Decided on {whenText(taken.review.reviewedAt)}.
      </p>
      {taken.reviewedId && taken.reviewedId !== id && (
        <button type="button" className="btn-ghost" onClick={() => onOpen(taken.reviewedId!)}>
          Open that decision
        </button>
      )}
    </div>
  );
}

/**
 * What a failed save means for the person. `unknown`: it may have been saved (the database or the network dropped
 * while saving). `stale`: what is on screen is out of date. `saved`: it was saved but could not be shown.
 */
function failureKind(error: unknown): 'unknown' | 'stale' | 'saved' | 'retry' {
  if (error instanceof NoNetworkError) return 'retry';
  if (!(error instanceof ApiError)) return 'unknown';
  if (error.status === 500) return 'saved';
  if (error.status === 404 || error.status === 409) return 'stale';
  if (error.status === 503)
    return /database unavailable/i.test(error.message) ? 'unknown' : 'retry';
  return error.status > 500 ? 'unknown' : 'retry';
}

/** The API's "reload the list" is our "Back to the list" button. */
const listWords = (text: string) => text.replace(/reload the list/i, 'go back to the list');

/** What to say about a failed save. */
function failureText(error: unknown, kind: 'unknown' | 'stale' | 'saved' | 'retry'): string {
  if (kind === 'unknown') {
    const what =
      error instanceof ApiError && /database unavailable/i.test(error.message)
        ? 'The database did not answer.'
        : 'The server did not answer.';
    return `${what} Your decision may or may not have been saved. Check this reading before you send it again.`;
  }
  if (kind === 'saved' && !/was saved/i.test((error as Error).message))
    return 'Something went wrong. Your decision may have been saved. Reload this reading to check.';
  if (error instanceof ApiError && error.status === 403)
    return 'Only engineers and administrators can decide.';
  return listWords(errorText(error));
}

function DecisionForm({
  h,
  review,
  onReload,
  onBack,
  message,
}: {
  h: HeldEnergyDetail;
  review: ReturnType<typeof useReviewHeld>;
  onBack: () => void;
  /** Takes the focus when a save fails. */
  message: RefObject<HTMLDivElement>;
  /** Read the item again; resolves true when it was read. */
  onReload: () => Promise<boolean>;
}) {
  const [decision, setDecision] = useState<'accept' | 'reject' | null>(null);
  const [wrong, setWrong] = useState<EnergyReviewReading | null>(null);
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [checked, setChecked] = useState(false);
  const missing = {
    decision: decision === null ? 'Choose accept or reject.' : null,
    wrong: decision === 'reject' && wrong === null ? 'Choose which reading is wrong.' : null,
    note: note.trim() === '' ? 'Write a note saying why.' : null,
  };
  // a replaced meter (F-11): all, or part, of the jump can lie outside its time at the place
  const outside = outsidePlace(h);
  const across = acrossChange(h);
  const kind = review.isError ? failureKind(review.error) : null;
  // after "maybe saved", sending again waits until the item was read once more
  const blocked = kind === 'stale' || ((kind === 'saved' || kind === 'unknown') && !checked);

  const ask = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTried(true);
    if (missing.decision || missing.wrong || missing.note) {
      const target = missing.decision ? 'decision' : missing.wrong ? 'wrong' : 'note';
      e.currentTarget.querySelector<HTMLElement>(`[name="${target}"]`)?.focus();
      return;
    }
    setConfirming(true);
  };
  const send = () => {
    setConfirming(false);
    setChecked(false);
    const body: EnergyReviewRequest = {
      decision: decision!,
      note: note.trim(),
      // exactly the two values on screen: the API refuses the decision if they changed
      previousValue: h.previous.value,
      currentValue: h.current.value,
      ...(decision === 'reject' ? { wrongReading: wrong! } : {}),
    };
    review.mutate(body);
  };
  const problem = (text: string | null) =>
    tried && text ? (
      <p role="alert" className="hr-err">
        {text}
      </p>
    ) : null;
  const reading = (k: EnergyReviewReading) =>
    `${counterText(h[k].value, h.unit)} at ${whenText(h[k].time)}`;

  return (
    <form className="hr-box" onSubmit={ask} noValidate aria-label="Decision">
      <fieldset>
        <legend className="rep-h3">Your decision</legend>
        <label className="hr-choice">
          <input
            type="radio"
            name="decision"
            checked={decision === 'accept'}
            onChange={() => setDecision('accept')}
          />
          <b>Accept, the energy is real</b>
        </label>
        {!outside && (
          <p className="rep-hint hr-under">
            {across ? PART_TEXT : 'The energy is added to the totals.'}
          </p>
        )}
        <label className="hr-choice">
          <input
            type="radio"
            name="decision"
            checked={decision === 'reject'}
            onChange={() => setDecision('reject')}
          />
          <b>Reject, the reading is wrong</b>
        </label>
        <p className="rep-hint hr-under">The wrong reading is ignored. You choose which one.</p>
        {problem(missing.decision)}
      </fieldset>
      {decision === 'reject' && (
        <fieldset>
          <legend className="rep-h3">Which reading is wrong?</legend>
          {(['previous', 'current'] as const).map((k) => (
            <label key={k} className="hr-choice">
              <input type="radio" name="wrong" checked={wrong === k} onChange={() => setWrong(k)} />
              <span>
                {MARK[k]}: {reading(k)}
              </span>
            </label>
          ))}
          {problem(missing.wrong)}
        </fieldset>
      )}
      <label className="rep-lbl">
        Why? (required)
        <textarea
          name="note"
          className="rep-input"
          rows={3}
          required
          maxLength={ENERGY_REVIEW_NOTE_MAX}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      {problem(missing.note)}
      {kind && takenDecision(review.error) === null && (
        <div role="alert" className="hr-banner bad" ref={message} tabIndex={-1}>
          {!checked && <p>{failureText(review.error, kind)}</p>}
          {kind === 'stale' && (
            <button type="button" className="btn-ghost" onClick={onBack}>
              Back to the list
            </button>
          )}
          {(kind === 'saved' || kind === 'unknown') && !checked && (
            <button
              type="button"
              className="btn-ghost"
              onClick={() =>
                void onReload().then((ok) => {
                  if (ok) setChecked(true);
                })
              }
            >
              {kind === 'unknown' ? 'Check whether it was saved' : 'Reload this reading'}
            </button>
          )}
          {checked && (
            <p>This reading is still waiting: it was not saved. You can send it again.</p>
          )}
        </div>
      )}
      <div className="hr-save">
        <button type="submit" className="rep-primary" disabled={review.isPending || blocked}>
          {review.isPending ? 'Saving...' : 'Save decision'}
        </button>
        <span>A decision is final. It cannot be changed or undone.</span>
      </div>
      <Dialog
        open={confirming}
        title={decision === 'accept' ? 'Accept this energy?' : 'Reject this reading?'}
        onClose={() => setConfirming(false)}
      >
        {outside && <p>{totalsText(h)}</p>}
        {outside && decision === 'reject' && <p>{OUTSIDE_REJECT_TEXT}</p>}
        {decision === 'accept'
          ? !outside && (
              <p>
                {across
                  ? PART_TEXT
                  : `${jumpText(h)} of ${h.deviceName} will be added to the totals.`}
              </p>
            )
          : wrong && (
              <p>
                The reading {reading(wrong)} will be ignored.{' '}
                {!outside &&
                  'Energy will be counted between the good readings before and after it. If that is still too much, it is held again. '}
                Other held readings that use the same reading are closed with it.
              </p>
            )}
        <p>
          {!outside && `${UPDATE_TIME} `}Saved reports keep their figures. Your name and note are
          logged.
        </p>
        <p>
          <b>This decision is final.</b>
        </p>
        <div className="hr-save">
          <button type="button" className="hr-goback" onClick={() => setConfirming(false)}>
            Go back
          </button>
          <button type="button" className="rep-primary" onClick={send}>
            {decision === 'accept' ? 'Yes, accept' : 'Yes, reject'}
          </button>
        </div>
      </Dialog>
    </form>
  );
}

/** One held reading: what happened, the readings around it, and the decision. */
export function HeldDetail({
  id,
  onBack,
  onOpen,
}: {
  id: string;
  /** `decided`: a decision was taken here, so the row left behind is gone. */
  onBack: (decided: boolean) => void;
  onOpen: (id: string) => void;
}) {
  const { can } = useAuth();
  const q = useHeldDetail(id);
  // held here, so the answer stays on screen after the form is gone
  const review = useReviewHeld(id);
  const h = q.data;
  const saved = review.data;
  // the item read last knows the newest state of the totals
  const shown = h?.review ? h : saved;
  const takenOnOpen = takenDecision(q.error);
  const takenOnSave = takenDecision(review.error);
  // counts the reads asked for after a failed save
  const [looked, setLooked] = useState(0);
  const reload = () =>
    q.refetch().then((r) => {
      if (!r.isError) setLooked((n) => n + 1);
      return !r.isError;
    });
  const closed = saved?.alsoClosed.length ?? 0;
  // after a save, or a failed one, focus goes to what the screen says about it
  const message = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (saved || review.error) message.current?.focus();
  }, [saved, review.error, looked]);
  const back = () => onBack(!!saved || !!takenOnSave);
  return (
    <div>
      <button type="button" className="btn-ghost hr-back" onClick={back}>
        Back to the list
      </button>
      {takenOnSave && <Taken error={review.error} id={id} onOpen={onOpen} message={message} />}
      {saved && (
        <div role="status" className="hr-banner ok" ref={message} tabIndex={-1}>
          <p>Saved. {totalsText(shown!)}</p>
          {closed > 0 && (
            <p>
              {closed === 1
                ? '1 other held reading used the same wrong reading and was closed with it.'
                : `${closed} other held readings used the same wrong reading and were closed with it.`}
            </p>
          )}
        </div>
      )}
      {takenOnOpen ? (
        <Taken error={q.error} id={id} onOpen={onOpen} />
      ) : !h ? (
        q.isError ? (
          <p role="alert" className="hr-err">
            Could not open this reading. {listWords(errorText(q.error))}
          </p>
        ) : (
          <p className="rep-empty" role="status">
            Loading...
          </p>
        )
      ) : (
        <>
          <h2 className="hr-title">
            {h.deviceName}
            {(h.retiredAt || !h.deviceEnabled) && ' (retired)'}
            <span className="hr-sub">{h.siteName}</span>
          </h2>
          <p className="hr-sentence">{jumpSentence(h)}</p>
          <ReadingsTable h={h} />
          <p className="rep-hint">{toleranceText(h)}</p>
          {shown?.review ? (
            <Decided
              h={shown}
              onOpen={onOpen}
              message={looked && !saved && !takenOnSave ? message : undefined}
            />
          ) : (
            <>
              <p className="rep-hint">
                Waiting {durationText(Date.now() - Date.parse(waitingSince(h)))}. {totalsText(h)}
              </p>
              {q.isError && (
                <p role="alert" className="hr-err">
                  Could not read this item again. {errorText(q.error)}
                </p>
              )}
              {can('energy.review') ? (
                !takenOnSave && (
                  <DecisionForm
                    h={h}
                    review={review}
                    onReload={reload}
                    onBack={back}
                    message={message}
                  />
                )
              ) : (
                <p className="rep-hint">Only engineers and administrators can decide.</p>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
