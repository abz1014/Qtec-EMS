import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { WEATHER_REFRESH_MINUTES, type WeatherDto } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';
import type { V2GadgetProps } from '../../registry';
import { SumState, useNow } from '../shared';
import {
  GLYPH,
  cardinal,
  hasReading,
  minutesAgo,
  tomorrowTrend,
  updatedText,
  whole,
  type Glyph,
} from './model';
import '../summary.css';

const CLOUD = (
  <path
    d="M26 56a14 14 0 0 1 4-27 20 20 0 0 1 38 4 12 12 0 0 1 2 23z"
    fill="#e9edf1"
    stroke="#7b8794"
    strokeWidth="3"
    strokeLinejoin="round"
  />
);
const SUN = (
  <>
    <circle cx="34" cy="30" r="11" fill="#f6c343" stroke="#c9961a" strokeWidth="2.5" />
    <g stroke="#c9961a" strokeWidth="2.5" strokeLinecap="round">
      <path d="M34 10v5M34 45v5M14 30h5M49 30h5M20 16l4 4M44 40l4 4M20 44l4-4M44 20l4-4" />
    </g>
  </>
);

function WxIcon({ kind }: { kind: Glyph }) {
  const cloud = <g transform="translate(4,6)">{CLOUD}</g>;
  let inner;
  if (kind === 'sun') inner = SUN;
  else if (kind === 'partly')
    inner = (
      <>
        {SUN}
        <g transform="translate(8,12)">{CLOUD}</g>
      </>
    );
  else if (kind === 'fog')
    inner = (
      <>
        {cloud}
        <path d="M20 66h46M26 73h40" stroke="#7b8794" strokeWidth="3" strokeLinecap="round" />
      </>
    );
  else if (kind === 'rain')
    inner = (
      <>
        {cloud}
        <path
          d="M30 62l-3 8M42 62l-3 8M54 62l-3 8"
          stroke="#1a4fc4"
          strokeWidth="3"
          strokeLinecap="round"
        />
      </>
    );
  else if (kind === 'snow')
    inner = (
      <>
        {cloud}
        <path d="M30 66h0M42 70h0M54 66h0" stroke="#5b7a99" strokeWidth="5" strokeLinecap="round" />
      </>
    );
  else
    inner = (
      <>
        {cloud}
        <path
          d="M44 56l-8 10h8l-6 10"
          fill="none"
          stroke="#c9961a"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </>
    );
  return (
    <svg viewBox="0 0 96 80" width="96" height="80" aria-hidden="true">
      {inner}
    </svg>
  );
}

function Compass({ deg, label }: { deg: number; label: string }) {
  return (
    <svg viewBox="0 0 90 90" width="84" height="84" role="img" aria-label={`Wind from ${label}`}>
      <circle cx="45" cy="45" r="38" fill="none" stroke="#7b8794" strokeWidth="3" />
      <text x="45" y="14" textAnchor="middle" fontSize="9" fill="#7b8794">
        N
      </text>
      <g transform={`rotate(${deg} 45 45)`}>
        <path d="M45 14l9 20h-18z" fill="#37424d" />
        <path d="M45 34v34" stroke="#37424d" strokeWidth="3" />
      </g>
    </svg>
  );
}

/** Live weather of the site location (Open-Meteo through GET /weather, refreshed every 15 minutes). */
export function WeatherBody(_props: V2GadgetProps) {
  const now = useNow();
  const q = useQuery({
    queryKey: ['weather'] as const,
    queryFn: ({ signal }) => request<WeatherDto>('/weather', undefined, { signal }),
    refetchInterval: WEATHER_REFRESH_MINUTES * 60_000,
    staleTime: 60_000,
  });
  // The last reading that had numbers: shown greyed while a later fetch fails.
  const lastGood = useRef<WeatherDto | null>(null);
  if (hasReading(q.data)) lastGood.current = q.data;

  if (q.isPending) return <SumState kind="loading" />;
  const w = q.data;
  if (w && !w.configured)
    return (
      <SumState kind="empty" message="Set the site location in Setup">
        <Link to="/setup/weather">Open Weather settings</Link>
      </SumState>
    );
  const live = hasReading(w) ? w : null;
  const shown = live ?? lastGood.current;
  if (!shown)
    return (
      <SumState kind="empty" message="Weather is offline. No reading yet.">
        <Link to="/setup/weather">Open Weather settings</Link>
      </SumState>
    );
  const offline = live === null;
  const trend = tomorrowTrend(shown);
  const min = minutesAgo(shown.updatedAt, now);
  return (
    <div className="sum-wx" data-offline={offline ? 'true' : 'false'}>
      <div className="sum-wx-bar" />
      <div className="sum-wx-line">
        <b>Location : {shown.location?.name ?? '—'}</b>
        <span>
          {offline ? `Offline. Last ${updatedText(min).toLowerCase()}` : updatedText(min)}
        </span>
      </div>
      <div className="sum-wx-main">
        <div className="sum-wx-cond">
          <WxIcon kind={shown.icon ? GLYPH[shown.icon] : 'cloud'} />
          <div>{shown.condition ?? '—'}</div>
        </div>
        <div className="sum-wx-temp">
          <div className="sum-wx-big">
            {whole(shown.tempC)}
            <small>°C</small>
          </div>
          <div className="sum-wx-feels">
            Feels Like <b>{whole(shown.feelsC)}</b> °C
          </div>
        </div>
        <div className="sum-wx-wind">
          {shown.windDirDeg !== null && (
            <Compass deg={shown.windDirDeg} label={cardinal(shown.windDirDeg)} />
          )}
          <div>
            Wind from {shown.windDirDeg !== null ? cardinal(shown.windDirDeg) : '—'}
            <br />
            <b>{whole(shown.windKmh)} km/h</b>
          </div>
        </div>
      </div>
      {trend && (
        <div className={`sum-wx-note ${trend}`}>
          Tomorrow is expected to be {trend === 'warm' ? 'WARMER' : 'COOLER'} than today.
        </div>
      )}
      <div className="sum-wx-cols">
        <div>
          <div className="sum-wx-day">Today</div>
          <div className="sum-wx-hl">
            High <b>{whole(shown.today?.highC)}</b> | Low <b>{whole(shown.today?.lowC)}</b> °C
          </div>
          <div className="sum-wx-rain">{whole(shown.rainChancePct)} % Chance of Rain</div>
        </div>
        <div>
          <div className="sum-wx-day">Yesterday</div>
          <div className="sum-wx-hl">
            High <b>{whole(shown.yesterday?.highC)}</b> | Low <b>{whole(shown.yesterday?.lowC)}</b>{' '}
            °C
          </div>
          <div className="sum-wx-rain">Precipitation {whole(shown.yesterdayRainMm)} mm</div>
        </div>
      </div>
    </div>
  );
}
