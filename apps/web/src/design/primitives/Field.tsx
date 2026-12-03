import {
  cloneElement,
  useId,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react';

export interface FieldProps {
  label: string;
  hint?: string;
  error?: string;
  children: ReactElement<{ id?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }>;
}

/** Associates label, hint and error with the single control passed as child. */
export function Field({ label, hint, error, children }: FieldProps) {
  const id = useId();
  const describedBy =
    [hint && `${id}-h`, error && `${id}-e`].filter(Boolean).join(' ') || undefined;
  return (
    <div className="q-field">
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, {
        id,
        'aria-describedby': describedBy,
        'aria-invalid': error ? true : undefined,
      })}
      {hint && (
        <span id={`${id}-h`} className="q-hint">
          {hint}
        </span>
      )}
      {error && (
        <span id={`${id}-e`} className="q-err" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

export function Select({
  children,
  className = '',
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & { children: ReactNode }) {
  return (
    <select className={`q-input ${className}`.trim()} {...rest}>
      {children}
    </select>
  );
}

export function TextInput({
  className = '',
  ...rest
}: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`q-input ${className}`.trim()} {...rest} />;
}
