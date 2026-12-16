/** A dash where a figure cannot be stated because a meter is missing; screen readers get the reason. */
export function MissingDash({ text = 'not available: a meter is missing' }: { text?: string }) {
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
