import { useState } from 'react';
import { Button, Panel, Select } from '@/design';
import { useDevices } from '@/shared/api/queries';

type Fault = 'undervoltage' | 'overvoltage';
interface Hook {
  setFault(id: string, f: Fault | null): void;
  getFaults(): Record<string, Fault>;
}
const hook = (): Hook | undefined => (window as unknown as { __qtecMock?: Hook }).__qtecMock;

/**
 * Demo controls, shown only in mock mode (VITE_MOCK=1): push a simulated meter's voltage out of range
 * and watch an alarm rise, get acknowledged and clear. Equivalent to `?mockFault=undervoltage:mtr-10`.
 */
export function MockFaultPanel() {
  const devices = useDevices();
  const [id, setId] = useState('');
  const [faults, setFaults] = useState<Record<string, Fault>>(() => hook()?.getFaults() ?? {});
  const list = devices.data ?? [];
  const target = id || list[0]?.id || '';
  const set = (f: Fault | null) => {
    if (!target) return;
    hook()?.setFault(target, f);
    setFaults(hook()?.getFaults() ?? {});
  };
  const current = faults[target];
  return (
    <Panel title="Demo controls (mock data only)" aria-label="Demo controls">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-xs text-muted">
          Meter
          <Select
            className="q-input-sm"
            value={target}
            onChange={(e) => setId(e.target.value)}
            aria-label="Meter to disturb"
          >
            {list.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
        </label>
        <Button size="sm" onClick={() => set('undervoltage')} disabled={!target}>
          Push voltage below 207 V
        </Button>
        <Button size="sm" onClick={() => set('overvoltage')} disabled={!target}>
          Push voltage above 253 V
        </Button>
        <Button size="sm" variant="ghost" onClick={() => set(null)} disabled={!current}>
          Restore voltage
        </Button>
      </div>
      <p className="mt-2 text-xs text-muted" role="status">
        {current
          ? `Simulated ${current} is active on this meter. A High alarm rises within about 10 seconds.`
          : 'Voltage is normal on the selected meter.'}
      </p>
    </Panel>
  );
}
