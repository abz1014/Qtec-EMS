/** Status shape symbols (mockup sh-*). Shape carries meaning so colour is never the only cue. */
export type ShapeKind = 'ok' | 'warn' | 'bad' | 'nd' | 'info';

export function Shape({ kind }: { kind: ShapeKind }) {
  const c = `var(--${kind})`;
  return (
    <svg className="q-sh" viewBox="0 0 10 10" aria-hidden="true" data-shape={kind}>
      {kind === 'ok' && <circle cx="5" cy="5" r="4.2" fill={c} />}
      {kind === 'warn' && (
        <path d="M5 .8 9.6 9H.4z" fill={c} stroke={c} strokeWidth="1" strokeLinejoin="round" />
      )}
      {kind === 'bad' && <rect x="1" y="1" width="8" height="8" rx="2" fill={c} />}
      {kind === 'nd' && (
        <>
          <circle cx="5" cy="5" r="3.8" fill="none" stroke={c} strokeWidth="1.4" />
          <path d="M2.5 7.5 7.5 2.5" stroke={c} strokeWidth="1" />
        </>
      )}
      {kind === 'info' && (
        <path
          d="M5 .6 9.4 5 5 9.4.6 5z"
          fill={c}
          stroke={c}
          strokeWidth="1"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}
