import { HierarchyDocSchema, type HierarchyDoc } from '@qtech-ems/contracts';
import { useState, type ChangeEvent } from 'react';
import { Button, Dialog } from '@/design';

/** Accepts `{siteId?, nodes}` or a bare node array. The site is always the one being edited. */
export function parseImport(
  text: string,
  siteId: string,
): { doc: HierarchyDoc; note?: string } | { error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { error: 'This is not valid JSON.' };
  }
  const nodes = Array.isArray(raw) ? raw : (raw as { nodes?: unknown } | null)?.nodes;
  const fromSite = Array.isArray(raw) ? undefined : (raw as { siteId?: unknown } | null)?.siteId;
  const parsed = HierarchyDocSchema.safeParse({ siteId, nodes });
  if (!parsed.success) {
    const i = parsed.error.issues[0]!;
    return { error: `Not a hierarchy file: ${i.path.join('.') || 'file'}: ${i.message}` };
  }
  const note =
    typeof fromSite === 'string' && fromSite !== siteId
      ? `The file was exported from site "${fromSite}"; it is loaded into "${siteId}".`
      : undefined;
  return { doc: parsed.data, note };
}

export function ImportDialog({
  siteId,
  onImport,
  onClose,
}: {
  siteId: string;
  onImport: (doc: HierarchyDoc, note?: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) setText(await f.text());
  };
  const submit = () => {
    const r = parseImport(text, siteId);
    if ('error' in r) return setErr(r.error);
    onImport(r.doc, r.note);
    onClose();
  };
  return (
    <Dialog open title="Import hierarchy" onClose={onClose}>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <p className="m-0 text-sm text-muted">
          Choose a JSON file exported from this screen, or paste it below. It replaces the tree you
          are editing; nothing is saved until you press Save.
        </p>
        <input
          type="file"
          className="q-file"
          accept="application/json,.json"
          aria-label="JSON file"
          onChange={onFile}
        />
        <label className="grid grid-cols-[minmax(0,1fr)] gap-1 text-sm">
          Hierarchy JSON
          <textarea
            className="q-input"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setErr(null);
            }}
            spellCheck={false}
          />
        </label>
        {err && (
          <p role="alert" className="m-0 text-sm text-bad-text">
            {err}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!text.trim()} onClick={submit}>
            Import
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
