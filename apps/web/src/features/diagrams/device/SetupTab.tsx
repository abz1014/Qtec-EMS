import { Panel, Pill, QualityPill } from '@/design';
import type { Device } from '@/shared/api/types';
import { fmtNumber } from '@/shared/lib/format';
import { fmtSince } from '@/shared/lib/time';
import type { Limits } from './limits';
import { buildReadingRows, problemCount, type Readings } from './readings';

const DIGITS: Record<string, number> = { freq: 2, pf_total: 3, pf_total_lead: 0 };

function Item({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-[var(--muted)]">{term}</dt>
      <dd className="mt-0.5 break-words text-sm font-medium">{children}</dd>
    </div>
  );
}

/** Read-only: how this meter is configured and the live quality of each tag. No secrets are shown. */
export function SetupTab({
  id,
  device,
  readings,
  retired,
  limits,
}: {
  id: string;
  device: Device | undefined;
  readings: Readings;
  retired: boolean;
  limits?: Limits;
}) {
  const rows = buildReadingRows(readings);
  const problems = problemCount(readings);
  return (
    <div className="mt-3 space-y-4">
      <Panel title="Template and connection">
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <Item term="Meter ID">{id}</Item>
          <Item term="Template">{device?.template ?? '—'}</Item>
          <Item term="Connection">{device?.connection ?? '—'}</Item>
          <Item term="Modbus unit">{device ? device.unit_id : '—'}</Item>
          {limits && (
            <Item term="Rated current">
              {limits.rated ? (
                `${fmtNumber(limits.rated.value, 1)} A per phase`
              ) : (
                <span className="text-[var(--muted)]">
                  Rating not set (add a rated value to the template&apos;s current tags)
                </span>
              )}
            </Item>
          )}
          <Item term="Status">
            {retired ? (
              <Pill tone="warn">Retired</Pill>
            ) : device?.enabled === false ? (
              'Disabled'
            ) : (
              'Enabled'
            )}
          </Item>
        </dl>
        <p className="mt-3 text-xs text-[var(--muted)]">
          Read-only. Host, port and credentials are held in the collector configuration and are not
          shown here.
        </p>
      </Panel>

      <Panel
        title="Tags and live quality"
        actions={
          <span className="text-xs text-[var(--muted)]">
            {rows.length} tags ·{' '}
            {problems > 0
              ? `${problems} ${problems === 1 ? 'tag needs' : 'tags need'} attention`
              : 'all tags good'}
          </span>
        }
      >
        {rows.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">No tags are configured for this meter.</p>
        ) : (
          <div
            role="region"
            aria-label="Tag table"
            tabIndex={0}
            className="relative overflow-x-auto"
          >
            <table className="w-full min-w-[34rem] text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--hairline)] text-xs text-[var(--muted)]">
                  <th scope="col" className="py-2 pr-4 font-medium">
                    Tag
                  </th>
                  <th scope="col" className="py-2 pr-4 text-right font-medium">
                    Value
                  </th>
                  <th scope="col" className="py-2 pr-4 font-medium">
                    Unit
                  </th>
                  <th scope="col" className="py-2 pr-4 font-medium">
                    Quality
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    Updated
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className="border-b border-[var(--hairline-soft)] last:border-0">
                    <th scope="row" className="py-2 pr-4 font-normal">
                      <span className="block">{r.label}</span>
                      <span className="text-[11px] text-[var(--muted)]">{r.key}</span>
                    </th>
                    <td className="q-val py-2 pr-4 text-right font-semibold">
                      {r.value === null ? (
                        <span aria-label="no value">—</span>
                      ) : (
                        fmtNumber(r.value, DIGITS[r.key] ?? 1)
                      )}
                    </td>
                    <td className="py-2 pr-4 text-[var(--muted)]">{r.unit || ''}</td>
                    <td className="py-2 pr-4">
                      <QualityPill quality={r.quality} />
                    </td>
                    <td className="py-2 text-[var(--muted)]" title={r.time ?? undefined}>
                      {r.time ? fmtSince(r.time) : 'never'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
