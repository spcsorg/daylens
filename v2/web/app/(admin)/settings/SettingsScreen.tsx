"use client";

import { useCallback, useState, useTransition } from "react";
import type { Settings, SettingsMember } from "@/lib/data/queries";
import { roleLabel } from "@/lib/domain/model";
import { initials } from "@/lib/format";
import { Dialog, Field, ToastView, useToast, type Toast } from "../../ui/controls";
import { Icon } from "../../ui/Icon";
import { saveMember, saveOdooConnection, savePolicy, setActive, type Result } from "./actions";

type Notify = (t: Toast) => void;

const DUE_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const failed = (): Result => ({ ok: false, message: "Couldn’t save: Daylens didn’t answer. Try again." });
const first = (name: string) => name.split(" ")[0];
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const minutes = (v: string) => (/^\d{2}:\d{2}$/.test(v) ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3)) : NaN);

/** Pulses a button once on success instead of changing its label. */
function usePulse(): [boolean, () => void, () => void] {
  const [on, setOn] = useState(false);
  return [on, () => setOn(true), () => setOn(false)];
}

function Row({ label, detail, error, children }: { label: string; detail: string; error?: string; children: React.ReactNode }) {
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
  const [timeZone, setTimeZone] = useState(p.timeZone);
  const [start, setStart] = useState(hhmm(p.coreStart));
  const [end, setEnd] = useState(hhmm(p.coreEnd));
  const [days, setDays] = useState(p.workingDays);
  const [types, setTypes] = useState(p.leaveTypes);
  const [dueDay, setDueDay] = useState(p.deadlineDay);
  const [dueTime, setDueTime] = useState(hhmm(p.deadlineTime));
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
  const recounts = timeZone !== p.timeZone || minutes(start) !== p.coreStart || minutes(end) !== p.coreEnd || [...days].sort().join() !== [...p.workingDays].sort().join();
  const shorter = Number(months) < data.retention.activityMonths || Number(years) < data.retention.timesheetYears;
  const dirty = recounts || types.join("|") !== p.leaveTypes.join("|") || dueDay !== p.deadlineDay || minutes(dueTime) !== p.deadlineTime ||
    Number(months) !== data.retention.activityMonths || Number(years) !== data.retention.timesheetYears;

  const addType = () => {
    const v = adding?.trim();
    if (v && !types.some((x) => x.toLowerCase() === v.toLowerCase())) setTypes([...types, v]);
    setAdding(null);
  };

  const save = () =>
    run(async () => {
      const r = await savePolicy({ timeZone, coreStart: minutes(start), coreEnd: minutes(end), workingDays: days, leaveTypes: types, deadlineDay: dueDay, deadlineTime: minutes(dueTime),
        // Only limits changed here, so a save from an older tab can't shorten what another tab set.
        activityMonths: Number(months) !== data.retention.activityMonths ? Number(months) : undefined,
        timesheetYears: Number(years) !== data.retention.timesheetYears ? Number(years) : undefined,
      }).catch(failed);
      setResult(r);
      if (!r.ok) return notify({ text: r.message, error: true });
      pulsed();
      if (recounts) notify({ text: "Saved. Core-hours coverage is recounted on every screen" });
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
        <h2 className="settings-heading">Working time</h2>
        <div className="settings-card">
          <Row label="Time zone" detail="Where the firm’s days start and end." error={fields.timeZone}>
            <select className="field small" style={{ width: 240 }} value={timeZone} disabled={off} onChange={(e) => setTimeZone(e.target.value)} aria-label="Time zone">
              {zones.map((z) => <option key={z}>{z}</option>)}
            </select>
          </Row>
          <Row label="Core hours" detail="Time inside these hours counts toward coverage." error={fields.coreStart ?? fields.coreEnd}>
            <span className="toolbar">
              <input className="field small" style={{ width: 120 }} type="time" step={300} value={start} disabled={off} aria-label="Core hours start" onChange={(e) => setStart(e.target.value)} />
              <span className="faint">to</span>
              <input className="field small" style={{ width: 120 }} type="time" step={300} value={end} disabled={off} aria-label="Core hours end" onChange={(e) => setEnd(e.target.value)} />
            </span>
          </Row>
          <Row label="Working days" detail="Days off don’t count against attendance." error={fields.workingDays}>
            <span className="day-pick" role="group" aria-label="Working days">
              {DUE_DAYS.map((w, i) => (
                <button key={w} type="button" aria-label={w} aria-pressed={days.includes(i + 1)} disabled={off} onClick={() => setDays(days.includes(i + 1) ? days.filter((d) => d !== i + 1) : [...days, i + 1].sort())}>
                  {w[0]}
                </button>
              ))}
            </span>
          </Row>
        </div>
      </div>
      <div>
        <h2 className="settings-heading">Timesheets</h2>
        <div className="settings-card">
          <Row label="Due" detail="Late ones can still be sent." error={fields.deadlineDay ?? fields.deadlineTime}>
            <span className="toolbar">
              <select className="field small" style={{ width: 170 }} value={dueDay} disabled={off} aria-label="Day timesheets are due" onChange={(e) => setDueDay(Number(e.target.value))}>
                <optgroup label="The same week">
                  {DUE_DAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
                </optgroup>
                <optgroup label="The week after">
                  {DUE_DAYS.map((d, i) => <option key={d} value={i + 8}>{d} after</option>)}
                </optgroup>
              </select>
              <input className="field small" style={{ width: 120 }} type="time" step={300} value={dueTime} disabled={off} aria-label="Time timesheets are due" onChange={(e) => setDueTime(e.target.value)} />
            </span>
          </Row>
        </div>
      </div>
      <div>
        <h2 className="settings-heading">Keeping data</h2>
        <div className="settings-card">
          <Row label="Activity" detail="Work blocks, daily totals, unsent timesheets and questions asked in Reports." error={fields.activityMonths}>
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
          <button type="button" className="btn quiet small" disabled={!dirty || busy} onClick={() => { setTimeZone(p.timeZone); setStart(hhmm(p.coreStart)); setEnd(hhmm(p.coreEnd)); setDays(p.workingDays); setTypes(p.leaveTypes); setDueDay(p.deadlineDay); setDueTime(hhmm(p.deadlineTime)); setMonths(String(data.retention.activityMonths)); setYears(String(data.retention.timesheetYears)); setResult(null); }}>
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
  const [url, setUrl] = useState(odoo?.url ?? "");
  const [database, setDatabase] = useState(odoo?.database ?? "");
  const [login, setLogin] = useState(odoo?.login ?? "");
  const [apiKey, setApiKey] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [busy, run] = useTransition();
  const [toast, notify] = useToast();
  const [pulse, pulsed, settled] = usePulse();
  const fields = result && !result.ok ? (result.fields ?? {}) : {};
  const off = !canEdit || busy;
  const dirty = url !== (odoo?.url ?? "") || database !== (odoo?.database ?? "") || login !== (odoo?.login ?? "") || !!apiKey;

  const save = () =>
    run(async () => {
      const r = await saveOdooConnection({ url, database, login, apiKey }).catch(failed);
      setResult(r);
      if (!r.ok) return;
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
          Approved weeks go to Odoo as timesheet lines, matched by project code and work email.
          {!canEdit && (odoo ? " Only the firm’s owner can change this." : " The firm’s owner can connect it.")}
        </p>
        <div className="settings-card">
          <Row label="Address" detail="Your Odoo site." error={fields.url}>
            <input className="field small" style={{ width: 320 }} type="url" placeholder="https://yourfirm.odoo.com" value={url} disabled={off} aria-label="Odoo address" onChange={(e) => setUrl(e.target.value)} />
          </Row>
          <Row label="Database" detail="Only if your site has more than one." error={fields.database}>
            <input className="field small" style={{ width: 320 }} value={database} disabled={off} aria-label="Odoo database" onChange={(e) => setDatabase(e.target.value)} />
          </Row>
          <Row label="Login" detail="The Odoo user Daylens writes as. It needs to edit timesheets." error={fields.login}>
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
          <button type="submit" className={`btn primary small${pulse ? " pulse" : ""}`} disabled={!dirty || busy} aria-busy={busy} onAnimationEnd={settled}>
            {odoo ? "Save" : "Connect"}
          </button>
        </div>
      )}
      <ToastView toast={toast} />
    </form>
  );
}

/** What an admin's role reaches, under the role itself. */
function scope(m: SettingsMember, teams: Map<string, string>) {
  if (m.role === "owner") return "Whole firm and settings";
  if (m.role !== "admin") return null;
  return m.adminScope === "org" ? "Whole firm" : m.adminTeamIds.map((id) => teams.get(id)).sort().join(", ") || "No teams";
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
                  <span className="avatar">{initials(m.name)}</span>
                  <div>
                    <b>{m.name}</b>
                    <small>{m.email}</small>
                  </div>
                </div>
              </td>
              <td>
                {roleLabel(m.role)}
                {scope(m, teams) && <small>{scope(m, teams)}</small>}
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
  const [scope, setScope] = useState<"org" | "teams">(member.adminScope ?? "teams");
  const [teamIds, setTeamIds] = useState(member.teamIds);
  const [adminTeamIds, setAdminTeamIds] = useState(member.adminTeamIds);
  const [confirm, setConfirm] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, run] = useTransition();
  const fields = result && !result.ok ? (result.fields ?? {}) : {};
  const name = first(member.name);
  const self = member.id === data.selfId;
  const flip = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const save = () =>
    run(async () => {
      const r = await saveMember(member.id, { role, adminScope: role === "admin" ? scope : null, teamIds, adminTeamIds: role === "admin" && scope === "teams" ? adminTeamIds : [] }).catch(failed);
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
          {name} leaves People, Timesheets and Attendance{member.role === "owner" || member.role === "admin" ? " and can’t open the dashboard" : ""}. Their history stays, and you can reactivate them here.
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
          <option value="admin">Admin · whole firm or chosen teams</option>
          <option value="owner">Admin · whole firm and settings</option>
        </select>
      </Field>
      {role === "admin" && (
        <Field label="Admin of" error={fields.adminScope}>
          <select className="field" value={scope} onChange={(e) => setScope(e.target.value as "org" | "teams")}>
            <option value="org">The whole firm</option>
            <option value="teams">Chosen teams</option>
          </select>
        </Field>
      )}
      <div className="team-pick" role="group" aria-label="Teams">
        <span className="faint">Team</span>
        <span className="faint">In team</span>
        <span className="faint">{role === "admin" && scope === "teams" ? "Admin" : ""}</span>
        {data.teams.map((t) => {
          const isAdmin = role === "admin" && scope === "teams" && adminTeamIds.includes(t.id);
          const inTeam = teamIds.includes(t.id) || isAdmin;
          return [
            <span key={t.id}>{t.name}</span>,
            <button key={t.id + "-in"} type="button" className="check" role="checkbox" aria-checked={inTeam} aria-label={`In ${t.name}`} disabled={isAdmin} onClick={() => setTeamIds(flip(teamIds, t.id))}>
              {inTeam && <Icon name="check" size={12} />}
            </button>,
            role === "admin" && scope === "teams" ? (
              <button key={t.id + "-admin"} type="button" className="check" role="checkbox" aria-checked={isAdmin} aria-label={`Admin of ${t.name}`} onClick={() => setAdminTeamIds(flip(adminTeamIds, t.id))}>
                {isAdmin && <Icon name="check" size={12} />}
              </button>
            ) : (
              <span key={t.id + "-admin"} />
            ),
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
