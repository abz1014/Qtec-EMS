import { useState } from 'react';
import { Panel } from '@/design';
import { LibraryPanel } from '@/shared/library';
import { SourcesPicker } from './SourcesPicker';
import { useHierarchy } from './useHierarchy';
import { describeSource, resolveSources } from './resolveSources';

/** Mock-mode only page (/dev/sources) that exercises the A12 building blocks end to end. */
export function SourcesPreviewPage() {
  const [value, setValue] = useState<string[]>([]);
  const { data } = useHierarchy();
  const resolved = data ? resolveSources(value, data) : [];
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Sources preview</h1>
      <div className="grid gap-4 md:grid-cols-[260px_1fr_1fr]">
        <LibraryPanel
          onAdd={() => undefined}
          addDisabledReason="Saving arrives with the library update"
        />
        <Panel title="Pick sources">
          <SourcesPicker value={value} onChange={setValue} />
        </Panel>
        <Panel title="Resolved">
          {resolved.length === 0 ? (
            <p className="text-sm text-muted">Nothing selected.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {resolved.map((s) => (
                <li key={s.selectionId}>
                  <strong>{s.label}</strong>: {describeSource(s)} (
                  {s.deviceIds.join(', ') || 'none'})
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
