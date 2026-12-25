import { useState, type FormEvent } from 'react';
import {
  ENERGY_REVIEW_NOTE_MAX,
  EnergyReviewSchema,
  type EnergyReview,
  type EnergyReviewReading,
  type HeldEnergy,
  type HeldEnergyDetail,
} from '@qtech-ems/contracts';
import { useAuth } from '@/app/auth';
import { errorText } from '@/features/account/errors';
import { ApiError } from '@/shared/api/client';
import { useHeldDetail, useReviewHeld } from '@/shared/energyReview/queries';
import {
  decisionText,
  durationText,
  jumpSentence,
  jumpText,
  limitText,
  numText,
  totalsText,
  waitingSince,
  whenText,
} from '@/shared/energyReview/text';

const MARK = { previous: 'Before the jump', current: 'After the jump' } as const;

function Readings({ h }: { h: HeldEnergyDetail }) {
  const unit = h.unit ? ` (${h.unit})` : '';
  return (
    <div className="rep-tblwrap">
      <table className="rep-tbl hr-readings" aria-label="Counter readings around the jump">
        <thead>
          <tr>
            <th>Time (PKT)</th>
            <th className="num">Counter{unit}</th>
            <th className="num">Change</th>
            <th>Note</th>
          </tr>
        </thead>
        <tbody>
          {h.readings.map((r, i) => (
            <tr key={r.time} className={r.role ? 'hr-jump' : undefined}>
              <td>{whenText(r.time)}</td>
              <td className="num">{numText(r.value)}</td>
              <td className="num">{i === 0 ? '—' : numText(r.value - h.readings[i - 1]!.value)}</td>
              <td>
                {[r.role && MARK[r.role], r.rejected && 'Marked wrong'].filter(Boolean).join(', ')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Decided({ h, review }: { h: HeldEnergy; review: EnergyReview }) {
  return (
    <div className="hr-box">
      <h3 className="rep-h3">Decision</h3>
      <p>
        <b>{decisionText(h)}</b> by {review.reviewedBy} on {whenText(review.reviewedAt)}.
      </p>
      <p className="hr-note-cell">Note: {review.note}</p>
      <p>{totalsText(h)}</p>
    </div>
  );
}

/** "Already reviewed by ..." from the 409 of the review call; null for any other failure. */
function alreadyReviewed(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const details = error.body?.details as { review?: unknown } | undefined;
  const r = EnergyReviewSchema.safeParse(details?.review);
  if (!r.success) return error.message;
  const what = { accept: 'accepted', reject: 'rejected', meter_replaced: 'meter replaced' };
  return `Already reviewed by ${r.data.reviewedBy} (${what[r.data.decision]}) on ${whenText(r.data.reviewedAt)}. Their note: ${r.data.note}`;
}

function DecisionForm({ h, review }: { h: HeldEnergy; review: ReturnType<typeof useReviewHeld> }) {
  const [decision, setDecision] = useState<'accept' | 'reject' | null>(null);
  const [wrong, setWrong] = useState<EnergyReviewReading | null>(null);
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const missing = {
    decision: decision === null ? 'Choose accept or reject.' : null,
    wrong: decision === 'reject' && wrong === null ? 'Choose which reading is wrong.' : null,
    note: note.trim() === '' ? 'Write a note saying why.' : null,
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTried(true);
    if (missing.decision || missing.wrong || missing.note) {
      const form = e.currentTarget;
      const target = missing.decision ? 'decision' : missing.wrong ? 'wrong' : 'note';
      form.querySelector<HTMLElement>(`[name="${target}"]`)?.focus();
      return;
    }
    review.mutate({
      decision: decision!,
      note: note.trim(),
      ...(decision === 'reject' ? { wrongReading: wrong! } : {}),
    });
  };
  const problem = (text: string | null) =>
    tried && text ? (
      <p role="alert" className="hr-err">
        {text}
      </p>
    ) : null;
  return (
    <form className="hr-box" onSubmit={submit} noValidate aria-label="Decision">
      <fieldset>
        <legend className="rep-h3">Your decision</legend>
        <label className="hr-choice">
          <input
            type="radio"
            name="decision"
            checked={decision === 'accept'}
            aria-describedby="hr-accept-hint"
            onChange={() => setDecision('accept')}
          />
          <b>Accept: the energy was really used</b>
        </label>
        <p className="hr-effect" id="hr-accept-hint">
          The {jumpText(h)} is added to the totals.
        </p>
        <label className="hr-choice">
          <input
            type="radio"
            name="decision"
            checked={decision === 'reject'}
            aria-describedby="hr-reject-hint"
            onChange={() => setDecision('reject')}
          />
          <b>Reject: one of the two readings is wrong</b>
        </label>
        <p className="hr-effect" id="hr-reject-hint">
          The wrong reading is ignored and energy is counted between the good readings before and
          after it. If that is still above the limit, it is held again.
        </p>
        {problem(missing.decision)}
      </fieldset>
      {decision === 'reject' && (
        <fieldset>
          <legend className="rep-h3">Which reading is wrong?</legend>
          {(['previous', 'current'] as const).map((k) => (
            <label key={k} className="hr-choice">
              <input type="radio" name="wrong" checked={wrong === k} onChange={() => setWrong(k)} />
              <span>
                {MARK[k]}: {numText(h[k].value)}
                {h.unit ? ` ${h.unit}` : ''} at {whenText(h[k].time)}
              </span>
            </label>
          ))}
          {problem(missing.wrong)}
        </fieldset>
      )}
      <label className="rep-lbl">
        Note (required): why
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
      <p className="rep-hint">
        Totals normally follow within about 15 minutes. Saved reports keep their figures. Your name
        and note are logged.
      </p>
      {review.isError && alreadyReviewed(review.error) === null && (
        <p role="alert" className="hr-err">
          Not saved. {errorText(review.error)}
        </p>
      )}
      <div className="hr-save">
        <button type="submit" className="rep-primary" disabled={review.isPending}>
          {review.isPending ? 'Saving...' : 'Save decision'}
        </button>
        <span>Every decision is final for now: it cannot be changed or undone.</span>
      </div>
    </form>
  );
}

/** One held reading: why it was held, the readings around it, and the decision. */
export function HeldDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const { can } = useAuth();
  const q = useHeldDetail(id);
  // held here, so the answer stays on screen after the form is gone
  const review = useReviewHeld(id);
  const h = q.data;
  const refused = alreadyReviewed(review.error);
  const saved = review.data;
  const done = saved?.review ?? h?.review ?? null;
  // the API's own words about the outcome, for example that a rejected jump is held again
  const said = (saved as { message?: string } | undefined)?.message;
  return (
    <div>
      <button type="button" className="btn-ghost hr-back" onClick={onBack}>
        Back to the list
      </button>
      {refused && (
        <p role="alert" className="hr-banner bad">
          {refused}
        </p>
      )}
      {saved && (
        <p role="status" className="hr-banner ok">
          Saved. {totalsText(saved)}
          {said ? ` ${said}` : ''}
        </p>
      )}
      {!h ? (
        q.isError ? (
          <p role="alert" className="hr-err">
            Could not load this reading. {errorText(q.error)}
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
            <span className="hr-sub">{h.siteName}</span>
          </h2>
          <p className="hr-sentence">{jumpSentence(h)}</p>
          <p className="rep-hint">{limitText(h)}</p>
          {!done && (
            <p className="rep-hint">
              Waiting {durationText(Date.now() - Date.parse(waitingSince(h)))}. It is not counted in
              any total yet.
            </p>
          )}
          <Readings h={h} />
          {done ? (
            <Decided h={saved ?? h} review={done} />
          ) : can('energy.review') ? (
            !refused && <DecisionForm h={h} review={review} />
          ) : (
            <p className="rep-hint">Engineers and administrators decide this reading.</p>
          )}
        </>
      )}
    </div>
  );
}
