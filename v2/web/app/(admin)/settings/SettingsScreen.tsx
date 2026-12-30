"use client";

import { useCallback, useState, useTransition } from "react";
import type { Settings, SettingsMember } from "@/lib/data/queries";
import { roleLabel } from "@/lib/domain/model";
import { Avatar } from "../../ui/Avatar";
import { Dialog, Field, ToastView, useToast, type Toast } from "../../ui/controls";
import { Icon } from "../../ui/Icon";
import { accessLine } from "./AccessTab";
import { bringInSales, changeAppExclusion, saveMember, saveOdooConnection, savePolicy, setActive, type Result } from "./actions";

type Notify = (t: Toast) => void;

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const failed = (): Result => ({ ok: false, message: "Couldn’t save: Daylens didn’t answer. Try again." });
const first = (name: string) => name.split(" ")[0];

/** Pulses a button once on success instead of changing its label. */
function usePulse(): [boolean, () => void, () => void] {
  const [on, setOn] = useState(false);
  return [on, () => setOn(true), () => setOn(false)];
}

export function Row({ label, detail, error, children }: { label: string; detail: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-label">{label}</span>
        <span className="settings-row-detail">{detail}</span>
        {error && <span className="field-error">{error}</span>}
      </div>
      {children}
    </div>
  );
}

export function PolicyTab({ data }: { data: Settings }) {
  const p = data.policy;
  const [app, setApp] = useState("");
  const excluded = p.appRules?.filter((rule) => rule.to === undefined) ?? [];
  const [timeZone, setTimeZone] = useState(p.timeZone);
  const [days, setDays] = useState(p.workingDays);
  const [types, setTypes] = useState(p.leaveTypes);
  const [months, setMonths] = useState(String(data.retention.activityMonths));
  const [years, setYears] = useState(String(data.retention.timesheetYears));
  const [adding, setAdding] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, run] = useTransition();
  const [toast, notify] = useToast();
  const [pulse, pulsed, settled] = usePulse();
  const zones = [...new Set([p.timeZone, ...Intl.supportedValuesOf("timeZone")])].sort();
  const fields = result && !result.ok ? (result.fields ?? {}) : {};
  const off = !data.canEdit || busy;
  const recounts = timeZone !== p.timeZone || [...days].sort().join() !== [...p.workingDays].sort().join();
  const shorter = Number(months) < data.retention.activityMonths || Number(years) < data.retention.timesheetYears;
  const dirty = recounts || types.join("|") !== p.leaveTypes.join("|") ||
    Number(months) !== data.retention.activityMonths || Number(years) !== data.retention.timesheetYears;

  const changeRule = (name: string, exclude: boolean) => run(async () => {
    const r = await changeAppExclusion(name.trim(), exclude).catch(failed);
    if (!r.ok) return notify({ text: r.message, error: true });
    if (exclude) setApp("");
    notify({ text: exclude ? `Excluded ${name.trim()} for everyone` : `Removed ${name} from the firm’s exclusions` });
  });

  const addType = () => {
    const v = adding?.trim();
    if (v && !types.some((x) => x.toLowerCase() === v.toLowerCase())) setTypes([...types, v]);
    setAdding(null);
  };

  const save = () =>
    run(async () => {
      const r = await savePolicy({ ...p, timeZone, workingDays: days, leaveTypes: types,
        // Only limits changed here, so a save from an older tab can't shorten what another tab set.
        activityMonths: Number(months) !== data.retention.activityMonths ? Number(months) : undefined,
        timesheetYears: Number(years) !== data.retention.timesheetYears ? Number(years) : undefined,
      }).catch(failed);
      setResult(r);
      if (!r.ok) return notify({ text: r.message, error: true });
      pulsed();
      if (recounts) notify({ text: "Saved. Every screen counts days this way now." });
    });

  return (
    <form
      className="settings-stack"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div>
        <h2 className="settings-heading">Days</h2>
        <div className="settings-card">
          <Row label="Time zone" detail="Where the firm’s days start and end." error={fields.timeZone}>
            <select className="field small" style={{ width: 240 }} value={timeZone} disabled={off} onChange={(e) => setTimeZone(e.target.value)} aria-label="Time zone">
              {zones.map((z) => <option key={z}>{z}</option>)}
            </select>
          </Row>
          <Row label="Working days" detail="The days leave counts, and My week shows." error={fields.workingDays}>
            <span className="day-pick" role="group" aria-label="Working days">
              {WEEKDAYS.map((w, i) => (
                <button key={w} type="button" aria-label={w} aria-pressed={days.includes(i + 1)} disabled={off} onClick={() => setDays(days.includes(i + 1) ? days.filter((d) => d !== i + 1) : [...days, i + 1].sort())}>
                  {w[0]}
                </button>
              ))}
            </span>
          </Row>
        </div>
      </div>
      <div>
        <h2 className="settings-heading">Recording</h2>
        <div className="settings-card">
          <Row label="Never record" detail="Apps to skip for everyone. Each computer applies changes at its next sync. Earlier hours stay in place.">
            {data.canEdit ? <div className="toolbar">
              <input className="field small" aria-label="App to exclude" value={app} disabled={off} maxLength={90}
                placeholder="App name or .exe" onChange={(e) => setApp(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  if (app.trim() && !busy) changeRule(app, true);
                }} />
              <button type="button" className="btn secondary small" disabled={off || !app.trim()} onClick={() => changeRule(app, true)}>
                Exclude app
              </button>
            </div> : <span className="faint">{excluded.length} excluded</span>}
          </Row>
          {excluded.map(({ name }) => (
            <Row key={name} label={name} detail="Excluded by the firm">
              {data.canEdit && <button type="button" className="btn quiet small" disabled={busy} aria-label={`Remove exclusion for ${name}`} onClick={() => changeRule(name, false)}>Remove</button>}
            </Row>
          ))}
        </div>
      </div>
      <div>
        <h2 className="settings-heading">Keeping data</h2>
        <div className="settings-card">
          <Row label="Activity" detail="Work blocks, daily totals, unsent timesheets and questions asked in Intelligence." error={fields.activityMonths}>
            <span className="toolbar">
              <input className="field small" style={{ width: 80 }} type="number" required min={1} max={120} step={1} value={months} disabled={off} aria-label="Months to keep activity" onChange={(e) => setMonths(e.target.value)} />
              <span className="faint">months</span>
            </span>
          </Row>
          <Row label="Sent timesheets" detail="Approved, waiting or sent back." error={fields.timesheetYears}>
            <span className="toolbar">
              <input className="field small" style={{ width: 80 }} type="number" required min={1} max={30} step={1} value={years} disabled={off} aria-label="Years to keep sent timesheets" onChange={(e) => setYears(e.target.value)} />
              <span className="faint">years</span>
            </span>
          </Row>
        </div>
      </div>
      <div>
        <h2 className="settings-heading">Leave types</h2>
        <div className="settings-card">
          <div className="chips">
            {types.map((x) => (
              <span key={x} className={`chip-x${data.canEdit ? "" : " fixed"}`}>
                {x}
                {data.canEdit && (
                  <button type="button" aria-label={`Remove ${x}`} disabled={busy} onClick={() => setTypes(types.filter((y) => y !== x))}>
                    <Icon name="x" size={12} />
                  </button>
                )}
              </span>
            ))}
            {data.canEdit &&
              (adding === null ? (
                <button type="button" className="chip-x add" onClick={() => setAdding("")}>
                  <Icon name="plus" size={12} />
                  Add a type
                </button>
              ) : (
                <input
                  className="chip-input"
                  autoFocus
                  placeholder="Maternity leave"
                  aria-label="New leave type"
                  value={adding}
                  onChange={(e) => setAdding(e.target.value)}
                  onBlur={addType}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addType();
                    }
                    if (e.key === "Escape") setAdding(null);
                  }}
                />
              ))}
          </div>
          {fields.leaveTypes && <p className="field-error">{fields.leaveTypes}</p>}
        </div>
      </div>
      {data.canEdit && (
        <div className="toolbar">
          {shorter && <span className="settings-warning">Shorter limits delete older data for good.</span>}
          <span className="grow" />
          <button type="button" className="btn quiet small" disabled={!dirty || busy} onClick={() => { setTimeZone(p.timeZone); setDays(p.workingDays); setTypes(p.leaveTypes); setMonths(String(data.retention.activityMonths)); setYears(String(data.retention.timesheetYears)); setResult(null); }}>
            Undo changes
          </button>
          <button type="submit" className={`btn primary small${pulse ? " pulse" : ""}`} disabled={!dirty || busy} aria-busy={busy} onAnimationEnd={settled}>
            Save
          </button>
        </div>
      )}
      <ToastView toast={toast} />
    </form>
  );
}

type Odoo = { url: string; database: string; login: string } | null;

export function OdooTab({ odoo, canEdit }: { odoo: Odoo; canEdit: boolean }) {
  const [sync, setSync] = useState<{ ok: boolean; message: string } | null>(null);
  const [syncing, startSync] = useTransition();
  const [url, setUrl] = useState(odoo?.url ?? "");
  const [database, setDatabase] = useState(odoo?.database ?? "");
  const [login, setLogin] = useState(odoo?.login ?? "");
  const [apiKey, setApiKey] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [busy, run] = useTransition();
  const [toast, notify] = useToast();
  const [pulse, pulsed, settled] = usePulse();
  const fields = result && !result.ok ? (result.fields ?? {}) : {};
  const off = !canEdit || busy || syncing;
  const dirty = url !== (odoo?.url ?? "") || database !== (odoo?.database ?? "") || login !== (odoo?.login ?? "") || !!apiKey;

  const save = () =>
    run(async () => {
      const r = await saveOdooConnection({ url, database, login, apiKey }).catch(failed);
      setResult(r);
      if (!r.ok) {
        if (!r.fields) notify({ text: r.message, error: true });
        return;
      }
      setSync(null);
      setApiKey("");
      pulsed();
      notify({ text: odoo ? "Saved. Odoo accepted the connection" : "Connected. Admins can send approved weeks from Approvals" });
    });

  return (
    <form
      className="settings-stack"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div>
        <h2 className="settings-heading">{odoo ? "Odoo" : "Connect Odoo"}</h2>
        <p className="settings-lead">
          Approved weeks go to the matching project and task in Odoo. Daylens finds people by work email.
          {!canEdit && (odoo ? " Only the firm’s owner can change this." : " The firm’s owner can connect it.")}
        </p>
        <div className="settings-card">
          <Row label="Address" detail="Your Odoo site." error={fields.url}>
            <input className="field small" style={{ width: 320 }} type="url" placeholder="https://yourfirm.odoo.com" value={url} disabled={off} aria-label="Odoo address" onChange={(e) => setUrl(e.target.value)} />
          </Row>
          <Row label="Database" detail="The name of your Odoo database." error={fields.database}>
            <input className="field small" style={{ width: 320 }} value={database} disabled={off} aria-label="Odoo database" onChange={(e) => setDatabase(e.target.value)} />
          </Row>
          <Row label="Login" detail="The Odoo user Daylens writes as." error={fields.login}>
            <input className="field small" style={{ width: 320 }} autoComplete="off" value={login} disabled={off} aria-label="Odoo login" onChange={(e) => setLogin(e.target.value)} />
          </Row>
          <Row label="API key" detail={odoo ? `Saved, and never shown again.${canEdit ? " Paste a new one to replace it." : ""}` : "In that user’s Preferences, under Account Security."} error={fields.apiKey}>
            <input className="field small" style={{ width: 320 }} type="password" autoComplete="new-password" placeholder={odoo ? "••••••••••••" : undefined} value={apiKey} disabled={off} aria-label="Odoo API key" onChange={(e) => setApiKey(e.target.value)} />
          </Row>
        </div>
      </div>
      {fields.form && <p className="form-error" role="alert">{fields.form}</p>}
      {canEdit && (
        <div className="toolbar">
          <span className="grow" />
          <button type="submit" className={`btn primary small${pulse ? " pulse" : ""}`} disabled={!dirty || busy || syncing} aria-busy={busy} onAnimationEnd={settled}>
            {odoo ? "Save" : "Connect"}
          </button>
        </div>
      )}
      {canEdit && odoo && (
        <div>
          <h2 className="settings-heading">Sales orders</h2>
          <p className="settings-lead">Bring in projects and tasks from confirmed orders. New clients stay private until you assign them in Clients.</p>
          <div className="settings-card">
            <Row label="Projects and tasks" detail={dirty ? "Save your connection changes first." : "Existing work and assignments stay in place."}>
              <button type="button" className="btn secondary small" disabled={dirty || off} aria-busy={syncing}
                onClick={() => startSync(async () => {
                  setSync(null);
                  setSync(await bringInSales().catch(() => ({ ok: false, message: "Daylens didn’t answer. Check your connection and try again." })));
                })}>{syncing ? "Checking orders…" : "Import orders"}</button>
            </Row>
          </div>
          {sync && <p className={sync.ok ? "settings-lead" : "form-error"} role={sync.ok ? "status" : "alert"}>{sync.message}</p>}
        </div>
      )}
      <ToastView toast={toast} />
    </form>
  );
}

export function MembersTab({ data }: { data: Settings }) {
  const [editing, setEditing] = useState<SettingsMember | null>(null);
  const close = useCallback(() => setEditing(null), []);
  const [toast, notify] = useToast();
  const teams = new Map(data.teams.map((t) => [t.id, t.name]));
  return (
    <>
      <table className="table settings-members">
        <thead>
          <tr>
            <th>Person</th>
            <th>Role</th>
            <th>Team</th>
            <th>Status</th>
            {data.canEdit && <th />}
          </tr>
        </thead>
        <tbody>
          {data.members.map((m) => (
            <tr key={m.id}>
              <td>
                <div className="who">
                  <Avatar id={m.id} name={m.name} />
                  <div>
                    <b>{m.name}</b>
                    <small>{m.email}</small>
                  </div>
                </div>
              </td>
              <td>
                {roleLabel(m.role)}
                {accessLine(m, data.teams) && <small>{accessLine(m, data.teams)}</small>}
              </td>
              <td className="muted">{m.teamIds.map((id) => teams.get(id)).sort().join(", ") || "—"}</td>
              <td><span className={`status ${m.active ? "approved" : "missing"}`}>{m.active ? "Active" : "Deactivated"}</span></td>
              {data.canEdit && (
                <td className="r">
                  <button type="button" className="settings-edit" aria-label={`Edit ${m.name}`} onClick={() => setEditing(m)}>Edit</button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {editing && <MemberDialog member={editing} data={data} onClose={close} notify={notify} />}
      <ToastView toast={toast} />
    </>
  );
}

function MemberDialog({ member, data, onClose, notify }: { member: SettingsMember; data: Settings; onClose: () => void; notify: Notify }) {
  const [role, setRole] = useState(member.role);
  const [teamIds, setTeamIds] = useState(member.teamIds);
  const [confirm, setConfirm] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, run] = useTransition();
  const fields = result && !result.ok ? (result.fields ?? {}) : {};
  const name = first(member.name);
  const self = member.id === data.selfId;
  const flip = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const save = () =>
    run(async () => {
      const r = await saveMember(member.id, { role, teamIds }).catch(failed);
      setResult(r);
      if (!r.ok) {
        if (!r.fields) notify({ text: r.message, error: true });
        return;
      }
      notify({ text: `Saved ${name}’s role and teams` });
      onClose();
    });

  const toggleActive = () =>
    run(async () => {
      const r = await setActive(member.id, !member.active).catch(failed);
      if (!r.ok) {
        setConfirm(false);
        return notify({ text: r.message, error: true });
      }
      notify({ text: member.active ? `Deactivated ${member.name}` : `Reactivated ${member.name}` });
      onClose();
    });

  if (confirm) {
    return (
      <Dialog title={`Deactivate ${member.name}?`} onClose={() => setConfirm(false)} onSubmit={toggleActive}>
        <p className="muted">
          {name} can’t sign in any more, and leaves People and Attendance. Weeks they already sent stay in Approvals. Their history stays, and you can reactivate them here.
        </p>
        <div className="dialog-actions">
          <button type="button" className="btn quiet small" onClick={() => setConfirm(false)}>Cancel</button>
          <button type="submit" className="btn primary small" disabled={busy} aria-busy={busy}>Deactivate</button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title={member.name} onClose={onClose} onSubmit={save}>
      <p className="muted" style={{ marginTop: -8 }}>{member.email}{member.active ? "" : " · Deactivated"}</p>
      <Field label="Role" error={fields.role}>
        <select className="field" value={role} onChange={(e) => setRole(e.target.value as SettingsMember["role"])} aria-invalid={!!fields.role}>
          <option value="employee">Employee</option>
          <option value="approver">Approver</option>
          {member.role === "admin" && <option value="admin">Admin · set in Access</option>}
          <option value="owner">Admin · whole firm and settings</option>
        </select>
      </Field>
      <div className="team-pick" role="group" aria-label="Teams">
        <span className="faint">Team</span>
        <span className="faint">In team</span>
        <span />
        {data.teams.map((t) => {
          const inTeam = teamIds.includes(t.id);
          return [
            <span key={t.id}>{t.name}</span>,
            <button key={t.id + "-in"} type="button" className="check" role="checkbox" aria-checked={inTeam} aria-label={`In ${t.name}`} onClick={() => setTeamIds(flip(teamIds, t.id))}>
              {inTeam && <Icon name="check" size={12} />}
            </button>,
            <span key={t.id + "-end"} />,
          ];
        })}
      </div>
      {fields.teams && <p className="form-error">{fields.teams}</p>}
      {fields.form && <p className="form-error">{fields.form}</p>}
      <div className="dialog-actions">
        {!self && (
          <button type="button" className={`btn small ${member.active ? "danger-quiet" : "secondary"}`} style={{ marginRight: "auto" }} disabled={busy} onClick={() => (member.active ? setConfirm(true) : toggleActive())}>
            {member.active ? "Deactivate" : "Reactivate"}
          </button>
        )}
        <button type="button" className="btn quiet small" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn primary small" disabled={busy} aria-busy={busy}>Save</button>
      </div>
    </Dialog>
  );
}
