/** A dash where a figure cannot be stated because a meter has incomplete data (owner answer 18); screen readers get the reason. */
export function MissingDash({ text = 'not available: incomplete data' }: { text?: string }) {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span
        style={{
          position: 'absolute',
          width: 1,
          height: 1,
          overflow: 'hidden',
          clip: 'rect(0 0 0 0)',
          whiteSpace: 'nowrap',
        }}
      >
        {text}
      </span>
    </>
  );
}
