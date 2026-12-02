import { useLiveStatus } from '../live/useLive';
import type { LiveStatus } from '../live/store';
import { StatusDot, type DotTone } from './StatusDot';

const VIEW: Record<LiveStatus, { tone: DotTone; text: string; hint: string }> = {
  live: { tone: 'live', text: 'Live', hint: 'Streaming updates' },
  connecting: { tone: 'warn', text: 'Connecting', hint: 'Opening live stream' },
  down: { tone: 'bad', text: 'Polling', hint: 'Live stream down, refreshing every 5 s' },
};

export function LiveIndicator() {
  const status = useLiveStatus();
  const v = VIEW[status];
  return (
    <div
      role="status"
      aria-live="polite"
      title={v.hint}
      className="flex items-center gap-2 rounded-full border border-line/40 bg-surface/50 px-3 py-1.5 text-sm"
    >
      <StatusDot tone={v.tone} pulse={status === 'live'} label={v.hint} />
      <span className="font-medium">{v.text}</span>
      {status === 'down' && <span className="hidden text-xs text-dim lg:inline">every 5 s</span>}
    </div>
  );
}
