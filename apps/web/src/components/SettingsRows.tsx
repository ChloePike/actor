import { Icon, Switch, type IconName } from "@app/ui";
import type { ReactNode } from "react";
import { Link } from "react-router";
import "./settings-rows.css";

/** Grouped settings rows (boards Settings, SetAccount, SetContent, SetLanguage, SetNotif, SetPrivacy). */
export function SetCaption({ children }: { children: ReactNode }) {
  return <div className="set-caption">{children}</div>;
}

export function SetGroup({ children, label }: { children: ReactNode; label?: string }) {
  return <div className="set-group" role={label ? "group" : undefined} aria-label={label}>{children}</div>;
}

/** A muted note card under a group (board SetAccount: sign-in methods). */
export function SetNote({ children }: { children: ReactNode }) {
  return <div className="set-note">{children}</div>;
}

interface RowProps {
  icon?: IconName;
  title: ReactNode;
  sub?: ReactNode;
  value?: ReactNode;
  disabled?: boolean;
}

function RowBody({ icon, title, sub, value }: RowProps) {
  return (
    <>
      {icon ? <span className="set-row__icon"><Icon name={icon} size={18} /></span> : null}
      <span className="set-row__text">
        <span className={icon ? "set-row__title set-row__title--strong" : "set-row__title"}>{title}</span>
        {sub ? <span className="set-row__sub">{sub}</span> : null}
      </span>
      {value !== undefined && value !== null ? <span className="set-row__value">{value}</span> : null}
    </>
  );
}

const Chevron = () => <span className="set-row__chev"><Icon name="back" size={18} /></span>;

/** A row that opens a page (`to`) or runs an action (`onClick`), with a chevron; with neither it only shows a value. */
export function SetLink({ to, onClick, chevron = true, ...row }: RowProps & { to?: string; onClick?: () => void; chevron?: boolean }) {
  const cls = row.icon ? "set-row" : "set-row set-row--plain";
  if (to) {
    return <Link to={to} className={cls}><RowBody {...row} />{chevron ? <Chevron /> : null}</Link>;
  }
  if (!onClick) return <div className={cls}><RowBody {...row} /></div>;
  return <button type="button" className={cls} disabled={row.disabled} onClick={onClick}><RowBody {...row} />{chevron ? <Chevron /> : null}</button>;
}

/** A row with a switch; the whole row toggles it. */
export function SetSwitch({ checked, onChange, label, ...row }: RowProps & { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <div className={row.icon ? "set-row" : "set-row set-row--plain"} onClick={(e) => { if (!row.disabled && !(e.target as HTMLElement).closest("button")) onChange(!checked); }}>
      <RowBody {...row} />
      <Switch checked={checked} disabled={row.disabled} onChange={onChange} label={label ?? (typeof row.title === "string" ? row.title : "")} />
    </div>
  );
}

/** One choice of a single-choice group (board SetContent, SetLanguage). */
export function SetRadio({ checked, onSelect, lead, ...row }: RowProps & { checked: boolean; onSelect: () => void; lead?: ReactNode }) {
  return (
    <button type="button" role="radio" aria-checked={checked} className="set-row set-row--plain" disabled={row.disabled} onClick={onSelect}>
      {lead}
      <RowBody {...row} />
      <span className={checked ? "set-radio set-radio--on" : "set-radio"} aria-hidden="true" />
    </button>
  );
}
