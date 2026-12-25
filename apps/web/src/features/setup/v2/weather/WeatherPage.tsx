import type { WeatherDto, WeatherLocation } from '@qtech-ems/contracts';
import { useState, type FormEvent } from 'react';
import { useDisabledReason } from '@/app/auth';
import { Button, Field, Skeleton, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import '../tariff/setupCard.css';
import {
  EXAMPLE_LAHORE,
  toLocationForm,
  validateLocation,
  type LocationForm,
} from './locationForm';
import { useSaveWeatherLocation, useWeatherLocation, useWeatherNow } from './useWeather';

const dayRange = (d: { highC: number; lowC: number } | null) =>
  d ? `${Math.round(d.lowC)} to ${Math.round(d.highC)} °C` : '—';

function Conditions({ w }: { w: WeatherDto }) {
  return (
    <div data-testid="weather-conditions">
      <p className="k2-note" style={{ marginBottom: 6 }}>
        {w.location?.name}: <b>{w.tempC === null ? '—' : `${Math.round(w.tempC)} °C`}</b>
        {w.condition ? `, ${w.condition}` : ''}
      </p>
      <table className="k2-tbl" aria-label="Current conditions">
        <tbody>
          <tr>
            <td>Feels like</td>
            <td>{w.feelsC === null ? '—' : `${Math.round(w.feelsC)} °C`}</td>
          </tr>
          <tr>
            <td>Wind</td>
            <td>{w.windKmh === null ? '—' : `${Math.round(w.windKmh)} km/h`}</td>
          </tr>
          <tr>
            <td>Chance of rain</td>
            <td>{w.rainChancePct === null ? '—' : `${Math.round(w.rainChancePct)} %`}</td>
          </tr>
          <tr>
            <td>Today</td>
            <td>{dayRange(w.today)}</td>
          </tr>
          <tr>
            <td>Tomorrow</td>
            <td>{dayRange(w.tomorrow)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function Test({ saved }: { saved: WeatherLocation | null }) {
  const q = useWeatherNow(!!saved);
  if (!saved)
    return (
      <p className="k2-note">Save a location, then test the fetch to see the current conditions.</p>
    );
  return (
    <>
      <div className="k2-actions" style={{ marginTop: 0 }}>
        <Button onClick={() => void q.refetch()} disabled={q.isFetching}>
          {q.isFetching ? 'Fetching...' : 'Test fetch'}
        </Button>
      </div>
      {q.isFetching && !q.data && <Skeleton height={60} />}
      {q.isError && (
        <p role="alert" className="k2-msg bad">
          Could not fetch the weather.
        </p>
      )}
      {q.data && !q.data.online && !q.isFetching && (
        <p role="alert" className="k2-msg bad">
          Could not fetch the weather for this location. Check the coordinates and that this PC can
          reach the internet.
        </p>
      )}
      {q.data?.online && <Conditions w={q.data} />}
    </>
  );
}

const KEYS = ['name', 'latitude', 'longitude'] as const;

/** The typed values that differ from the stored ones. */
const differing = (typed: Partial<LocationForm>, stored: LocationForm): Partial<LocationForm> =>
  Object.fromEntries(
    KEYS.filter((k) => typed[k] !== undefined && typed[k] !== stored[k]).map((k) => [k, typed[k]]),
  );

/** `latest` reads the stored location again; undefined when it cannot be read. */
function LocationForm_({
  saved,
  latest,
}: {
  saved: WeatherLocation | null;
  latest: () => Promise<{ location: WeatherLocation | null } | undefined>;
}) {
  const reason = useDisabledReason('settings.write');
  const save = useSaveWeatherLocation();
  // Only what was typed is kept here; every other box shows the stored value, also after a reload.
  const [typed, setTyped] = useState<Partial<LocationForm>>({});
  const [reading, setReading] = useState(false);
  const busy = reading || save.isPending;
  const stored = toLocationForm(saved);
  const form: LocationForm = { ...stored, ...typed };
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const v = validateLocation(form);
  const ro = !!reason;
  const same =
    !!v.location &&
    !!saved &&
    JSON.stringify(v.location) === JSON.stringify({ ...saved, name: saved.name.trim() });
  const unchangedBlank = v.blank && !saved;
  const saveReason =
    reason ??
    (!v.blank && !v.location
      ? 'Fix the highlighted fields first'
      : v.blank && !saved
        ? 'Nothing to save'
        : same || unchangedBlank
          ? 'No changes to save'
          : null);
  const bad = !v.blank && !v.location;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (saveReason || busy) return;
    const sent = typed;
    // The location is one record: the boxes not typed in are taken from what is stored at this moment.
    setReading(true);
    const now = await latest();
    setReading(false);
    if (!now) {
      setMsg({ ok: false, text: 'Could not load the location. Nothing was saved.' });
      return;
    }
    const next = validateLocation({ ...toLocationForm(now.location), ...sent });
    // what was stored meanwhile may leave a box empty; its error then shows under the box
    if (!next.blank && !next.location) return;
    save.mutate(next.location, {
      onSuccess: () => {
        // what was typed while the save ran stays
        setTyped((t) =>
          Object.fromEntries(KEYS.filter((k) => t[k] !== sent[k]).map((k) => [k, t[k]])),
        );
        setMsg({ ok: true, text: next.blank ? 'Location cleared.' : 'Location saved.' });
      },
      onError: (err) => {
        setTyped((t) => differing(t, stored));
        setMsg({ ok: false, text: errorText(err) });
      },
    });
  };
  // A box typed back to the stored value is untouched again, but not while a save is changing what is stored.
  const set = (k: keyof LocationForm) => (e: { target: { value: string } }) => {
    const value = e.target.value;
    setTyped((t) => (busy ? { ...t, [k]: value } : differing({ ...t, [k]: value }, stored)));
  };

  return (
    <form onSubmit={submit} noValidate>
      {ro && (
        <p role="status" className="k2-readonly">
          <b>{reason}.</b> You can read the location but not change it.
        </p>
      )}
      <div className="k2-grid">
        <Field
          label="Place name"
          hint="Shown on the weather tile."
          error={bad ? v.errors.name : undefined}
        >
          <TextInput value={form.name} readOnly={ro} placeholder="Not set" onChange={set('name')} />
        </Field>
        <span />
        <Field
          label="Latitude"
          hint="Degrees, -90 to 90."
          error={bad ? v.errors.latitude : undefined}
        >
          <TextInput
            inputMode="decimal"
            value={form.latitude}
            readOnly={ro}
            placeholder="Not set"
            onChange={set('latitude')}
          />
        </Field>
        <Field
          label="Longitude"
          hint="Degrees, -180 to 180."
          error={bad ? v.errors.longitude : undefined}
        >
          <TextInput
            inputMode="decimal"
            value={form.longitude}
            readOnly={ro}
            placeholder="Not set"
            onChange={set('longitude')}
          />
        </Field>
      </div>
      {msg && (
        <p role={msg.ok ? 'status' : 'alert'} className={`k2-msg ${msg.ok ? 'ok' : 'bad'}`}>
          {msg.text}
        </p>
      )}
      <div className="k2-actions">
        <Button
          type="submit"
          variant="primary"
          disabled={busy}
          disabledReason={saveReason ?? undefined}
        >
          {busy ? 'Saving...' : 'Save location'}
        </Button>
        {!ro && (
          <Button
            onClick={() => {
              setTyped(differing(EXAMPLE_LAHORE, stored));
              setMsg(null);
            }}
          >
            Use example Lahore
          </Button>
        )}
        {!ro && saved && (
          <Button
            onClick={() => {
              setTyped(differing(toLocationForm(null), stored));
              setMsg(null);
            }}
          >
            Clear location
          </Button>
        )}
      </div>
    </form>
  );
}

export function WeatherPage() {
  const q = useWeatherLocation();
  const saved = q.data?.location ?? null;
  return (
    <div className="k2-page">
      <section className="k2-card" aria-labelledby="k2-weather-h">
        <div className="k2-head">
          <h1 id="k2-weather-h" className="k2-title">
            Weather location
          </h1>
          {q.data && (
            <span className={`k2-state ${saved ? 'ok' : ''}`}>
              {saved ? saved.name : 'Not set'}
            </span>
          )}
        </div>
        <p className="k2-sub">
          Where the weather tile gets its forecast (Open-Meteo, refreshed every 15 minutes)
        </p>
        {q.isLoading && <Skeleton height={120} />}
        {q.isError && (
          <p role="alert" className="k2-msg bad">
            Could not load the location.
          </p>
        )}
        {q.data && (
          <LocationForm_
            saved={saved}
            latest={async () => {
              const r = await q.refetch();
              return r.isError ? undefined : r.data;
            }}
          />
        )}
      </section>
      {q.data && (
        <section className="k2-card" aria-labelledby="k2-test-h">
          <h2 id="k2-test-h" className="k2-h" style={{ marginTop: 0 }}>
            Current conditions
          </h2>
          <Test saved={saved} />
        </section>
      )}
    </div>
  );
}
