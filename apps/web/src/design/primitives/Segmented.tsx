export interface SegmentedProps<T extends string> {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  'aria-label': string;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ...rest
}: SegmentedProps<T>) {
  return (
    <div role="radiogroup" className="q-seg" aria-label={rest['aria-label']}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
