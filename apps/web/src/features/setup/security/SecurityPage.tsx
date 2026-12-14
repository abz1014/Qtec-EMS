import type { SecuritySettingKey, SecuritySettingsDto } from '@qtech-ems/contracts';
import { useState, type FormEvent } from 'react';
import { useDisabledReason } from '@/app/auth';
import { Button, Field, Skeleton, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import '../v2/tariff/setupCard.css';
import { useSaveSecurity, useSecuritySettings } from './useSecurity';
import {
  FIELD_LABELS,
  formDiffers,
  labelise,
  toForm,
  validateSecurity,
  type SecurityForm,
} from './validate';

export const AUDIT_EXPORT_NOTE = 'Export the audit log before lowering this value.';

const fmt = new Intl.NumberFormat('en-GB');

interface FieldDef {
  key: SecuritySettingKey;
  unit: string;
  /** The help text after the range. */
  hint: string;
  placeholder?: (envIdleMax: number) => string;
}

const GROUPS: { id: string; title: string; note?: string; fields: FieldDef[] }[] = [
  {
    id: 'signin',
    title: 'Sign-in and sessions',
    fields: [
      {
        key: 'session_idle_minutes',
        unit: 'minutes',
        hint: 'Blank uses the system limit. Dashboards left open and refreshing do not keep you signed in.',
        placeholder: (max) => `${fmt.format(max)} (system limit)`,
      },
      {
        key: 'password_min_length',
        unit: 'characters',
        hint: 'Applies to new and changed passwords.',
      },
      {
        key: 'password_history',
        unit: 'passwords',
        hint: '0 turns the check off.',
      },
      {
        key: 'lockout_threshold',
        unit: 'tries',
        hint: 'Wrong passwords in a row before the account is locked.',
      },
      {
        key: 'lockout_minutes',
        unit: 'minutes',
        hint: 'How long a locked account waits before it can try again.',
      },
    ],
  },
  {
    id: 'retention',
    title: 'Data retention',
    note: 'A daily job removes records older than these limits.',
    fields: [
      {
        key: 'alarm_retention_days',
        unit: 'days',
        hint: 'Older alarm transitions and closed incidents are deleted.',
      },
      {
        key: 'audit_retention_days',
        unit: 'days',
        hint: `Blank keeps the audit log forever. ${AUDIT_EXPORT_NOTE}`,
        placeholder: () => 'Forever',
      },
      {
        key: 'report_retention_days',
        unit: 'days',
        hint: 'Report files older than this are deleted at 02:00. Lowering this deletes older report files at the next 02:00 run.',
      },
    ],
  },
  {
    id: 'incidents',
    title: 'Alarm incidents',
    note: 'How alarms that start close together are grouped into one incident.',
    fields: [
      {
        key: 'incident_window_s',
        unit: 'seconds',
        hint: 'Alarms raised within this time of each other join one incident.',
      },
      {
        key: 'incident_quiet_s',
        unit: 'seconds',
        hint: 'An incident closes after this long with no new alarms.',
      },
    ],
  },
];

function SecurityForm_({ dto }: { dto: SecuritySettingsDto }) {
  const reason = useDisabledReason('security.manage');
  const save = useSaveSecurity();
  // `loaded` = the server values the form was filled from. "Changed" is computed against these, not the live data,
  // so a newer value saved by another admin is never overwritten by a stale baseline; the form reloads from new
  // server data only while the admin has not typed anything.
  const [loaded, setLoaded] = useState(dto.values);
  const [form, setForm] = useState<SecurityForm>(() => toForm(dto.values));
  const [ok, setOk] = useState('');
  const [err, setErr] = useState('');
  if (JSON.stringify(dto.values) !== JSON.stringify(loaded) && !formDiffers(form, loaded)) {
    setLoaded(dto.values);
    setForm(toForm(dto.values));
  }
  const v = validateSecurity(form, loaded, dto.sessionIdleEnvMaxMinutes);
  const differs = formDiffers(form, loaded);
  const ro = !!reason;
  const saveReason =
    reason ??
    (!v.valid
      ? 'Fix the highlighted fields first'
      : !v.dirty
        ? 'No changes to save'
        : save.isPending
          ? 'Saving'
          : null);

  const edit = (key: SecuritySettingKey, value: string) => {
    setForm((s) => ({ ...s, [key]: value }));
    setOk('');
    setErr('');
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (saveReason) return;
    setOk('');
    setErr('');
    save.mutate(v.update, {
      onSuccess: (res) => {
        setLoaded(res.values);
        setForm(toForm(res.values));
        setOk('Security settings saved.');
      },
      onError: (e2) => setErr(labelise(errorText(e2))),
    });
  };

  return (
    <form onSubmit={submit} noValidate>
      {ro && (
        <p role="status" className="k2-readonly">
          <b>{reason}.</b> You can read the settings but not change them.
        </p>
      )}
      {GROUPS.map((g) => (
        <section key={g.id} aria-labelledby={`sec-${g.id}`}>
          <h2 id={`sec-${g.id}`} className="k2-h">
            {g.title}
          </h2>
          {g.note && <p className="k2-note">{g.note}</p>}
          <div className="k2-grid">
            {g.fields.map((f) => {
              const b = dto.bounds[f.key];
              const max =
                f.key === 'session_idle_minutes'
                  ? Math.min(b.max, dto.sessionIdleEnvMaxMinutes)
                  : b.max;
              return (
                <Field
                  key={f.key}
                  label={FIELD_LABELS[f.key]}
                  hint={`${fmt.format(b.min)} to ${fmt.format(max)} ${f.unit}. ${f.hint}`}
                  error={v.errors[f.key]}
                >
                  <TextInput
                    inputMode="numeric"
                    value={form[f.key]}
                    readOnly={ro}
                    placeholder={f.placeholder?.(dto.sessionIdleEnvMaxMinutes)}
                    onChange={(e) => edit(f.key, e.target.value)}
                  />
                </Field>
              );
            })}
          </div>
        </section>
      ))}
      <p role="status" className={ok ? 'k2-msg ok' : undefined}>
        {ok}
      </p>
      {err && (
        <p role="alert" className="k2-msg bad">
          {err}
        </p>
      )}
      <div className="k2-actions">
        <Button type="submit" variant="primary" stableTree disabledReason={saveReason ?? ''}>
          {save.isPending ? 'Saving...' : 'Save settings'}
        </Button>
        {!ro && (
          <Button
            stableTree
            disabledReason={save.isPending ? 'Saving' : !differs ? 'No changes to discard' : ''}
            onClick={() => {
              setForm(toForm(loaded));
              setOk('');
              setErr('');
            }}
          >
            Discard changes
          </Button>
        )}
      </div>
    </form>
  );
}

/** Setup > Security (B4.3b): the admin-only `GET/PUT /settings/security` keys in the v2 setup frame. */
export function SecurityPage() {
  const q = useSecuritySettings();
  return (
    <section className="k2-card" aria-labelledby="k2-security-h">
      <div className="k2-head">
        <h1 id="k2-security-h" className="k2-title">
          Security
        </h1>
      </div>
      <p className="k2-sub">
        Password rules, lockout, session limit, retention and incident grouping
      </p>
      {q.isLoading && <Skeleton height={240} />}
      {q.isError && (
        <p role="alert" className="k2-msg bad">
          Could not load the security settings.
        </p>
      )}
      {q.data && <SecurityForm_ dto={q.data} />}
    </section>
  );
}
