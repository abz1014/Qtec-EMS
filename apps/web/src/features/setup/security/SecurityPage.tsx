import type {
  SecuritySettingKey,
  SecuritySettingsDto,
  SecuritySettingsUpdate,
} from '@qtech-ems/contracts';
import { useState, type FormEvent } from 'react';
import { useDisabledReason } from '@/app/auth';
import { Button, Field, Skeleton, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { PageHead } from '../v2/PageHead';
import '../v2/tariff/setupCard.css';
import { useSaveSecurity, useSecuritySettings } from './useSecurity';
import { toForm, validateSecurity, type SecurityForm } from './validate';

export const AUDIT_EXPORT_NOTE = 'Export the audit log before lowering this value.';

interface FieldDef {
  key: SecuritySettingKey;
  label: string;
  hint: (envIdleMax: number) => string;
}

const GROUPS: { id: string; title: string; note?: string; fields: FieldDef[] }[] = [
  {
    id: 'signin',
    title: 'Sign-in and sessions',
    fields: [
      {
        key: 'session_idle_minutes',
        label: 'Sign out after idle (minutes)',
        hint: (max) =>
          `Blank uses this install's limit (${max} minutes). It cannot be higher than that limit. A page that only refreshes itself does not count as activity.`,
      },
      {
        key: 'password_min_length',
        label: 'Minimum password length',
        hint: () => 'Applies to new and changed passwords.',
      },
      {
        key: 'password_history',
        label: 'Remembered passwords',
        hint: () => 'How many past passwords cannot be reused. 0 turns the check off.',
      },
      {
        key: 'lockout_threshold',
        label: 'Failed sign-ins before lockout',
        hint: () => 'Wrong passwords in a row before the account is locked.',
      },
      {
        key: 'lockout_minutes',
        label: 'Lockout length (minutes)',
        hint: () => 'How long a locked account waits before it can try again.',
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
        label: 'Keep alarm history (days)',
        hint: () => 'Older alarm transitions and closed incidents are deleted.',
      },
      {
        key: 'audit_retention_days',
        label: 'Keep audit log (days)',
        hint: () => `Blank keeps the audit log forever. ${AUDIT_EXPORT_NOTE}`,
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
        label: 'Grouping window (seconds)',
        hint: () => 'Alarms raised within this time of each other join one incident.',
      },
      {
        key: 'incident_quiet_s',
        label: 'Quiet time to close (seconds)',
        hint: () => 'An incident closes after this long with no new alarms.',
      },
    ],
  },
];

function SecurityForm_({ dto }: { dto: SecuritySettingsDto }) {
  const reason = useDisabledReason('security.manage');
  const save = useSaveSecurity();
  const [form, setForm] = useState<SecurityForm>(() => toForm(dto.values));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const v = validateSecurity(form, dto.values, dto.sessionIdleEnvMaxMinutes);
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

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (saveReason) return;
    save.mutate(v.update, {
      onSuccess: () => setMsg({ ok: true, text: 'Security settings saved.' }),
      onError: (err) => setMsg({ ok: false, text: errorText(err) }),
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
            {g.fields.map((f) => (
              <Field
                key={f.key}
                label={f.label}
                hint={f.hint(dto.sessionIdleEnvMaxMinutes)}
                error={v.errors[f.key]}
              >
                <TextInput
                  inputMode="numeric"
                  value={form[f.key]}
                  readOnly={ro}
                  placeholder={dto.bounds[f.key].nullable ? 'Not set' : undefined}
                  onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
                />
              </Field>
            ))}
          </div>
        </section>
      ))}
      {msg && (
        <p role={msg.ok ? 'status' : 'alert'} className={`k2-msg ${msg.ok ? 'ok' : 'bad'}`}>
          {msg.text}
        </p>
      )}
      <div className="k2-actions">
        <Button type="submit" variant="primary" disabledReason={saveReason ?? undefined}>
          {save.isPending ? 'Saving...' : 'Save settings'}
        </Button>
        {!ro && (
          <Button
            disabledReason={!v.dirty || save.isPending ? 'No changes to discard' : undefined}
            onClick={() => {
              setForm(toForm(dto.values));
              setMsg(null);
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
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <PageHead v2 title="Security" />
      <section className="k2-card" aria-label="Security settings">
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
    </div>
  );
}
