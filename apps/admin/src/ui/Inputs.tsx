import { useEffect, useId, useRef, type ChangeEvent, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import { Kbd } from "./Identity.tsx";

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "size"> & { invalid?: boolean; onChange?: (v: string) => void };

export function Input({ invalid, onChange, className, ...rest }: InputProps) {
  return <input className={cx("ui-input", className)} aria-invalid={invalid || undefined} dir="auto" onChange={(e) => onChange?.(e.target.value)} {...rest} />;
}

type TextareaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange"> & { invalid?: boolean; onChange?: (v: string) => void };

export function Textarea({ invalid, onChange, className, rows = 3, ...rest }: TextareaProps) {
  return <textarea className={cx("ui-input ui-textarea", className)} rows={rows} aria-invalid={invalid || undefined} dir="auto" onChange={(e) => onChange?.(e.target.value)} {...rest} />;
}

type NumberInputProps = Omit<InputProps, "type" | "inputMode"> & { unit?: ReactNode; decimal?: boolean };

/** Right-aligned digits with an optional unit after them; the value stays a string so drafts can be empty or half typed. */
export function NumberInput({ unit, decimal, className, ...rest }: NumberInputProps) {
  const input = <Input inputMode={decimal ? "decimal" : "numeric"} className={cx("ui-input--num", className)} {...rest} />;
  if (!unit) return input;
  return (
    <span className="ui-unit">
      {input}
      <span className="ui-unit__text">{unit}</span>
    </span>
  );
}

type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange"> & { invalid?: boolean; onChange?: (v: string) => void };

export function Select({ invalid, onChange, className, children, ...rest }: SelectProps) {
  return (
    <span className="ui-select">
      <select className={cx("ui-input", className)} aria-invalid={invalid || undefined} onChange={(e: ChangeEvent<HTMLSelectElement>) => onChange?.(e.target.value)} {...rest}>
        {children}
      </select>
      <Icon name="chevron-down" className="ui-select__caret" />
    </span>
  );
}

export function Checkbox({ checked, onChange, label, disabled }: { checked: boolean; onChange?: (v: boolean) => void; label: ReactNode; disabled?: boolean }) {
  return (
    <label className={cx("ui-check", disabled && "ui-check--disabled")}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange?.(e.target.checked)} />
      <span className="ui-check__box" aria-hidden>
        <Icon name="check" size={12} />
      </span>
      <span>{label}</span>
    </label>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange?: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={cx("ui-toggle", checked && "ui-toggle--on")} onClick={() => onChange?.(!checked)}>
      <span className="ui-toggle__knob" />
    </button>
  );
}

/** Search box; "/" focuses the first one on the page unless a field has focus. */
export function SearchInput({ placeholder, value, onChange, label }: { placeholder?: string; value?: string; onChange?: (v: string) => void; label?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) || (el as HTMLElement | null)?.isContentEditable) return;
      if (document.querySelector<HTMLInputElement>("input[type=search]") !== ref.current) return;
      e.preventDefault();
      ref.current?.focus();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  return (
    <label className="ui-search">
      <Icon name="search" />
      <input ref={ref} type="search" placeholder={placeholder} value={value} aria-label={label ?? placeholder} onChange={(e) => onChange?.(e.target.value)} />
      {value ? null : <Kbd>/</Kbd>}
    </label>
  );
}

/** Label above one control, with an optional hint (right of the label) and error line */
export function Field({ label, hint, error, hideLabel, className, children }: { label: string; hint?: ReactNode; error?: string; hideLabel?: boolean; className?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className={cx("ui-field", error && "ui-field--error", hideLabel && "ui-field--bare", className)}>
      <div className="ui-field__top">
        <label htmlFor={id}>{label}</label>
        {hint ? <span className="ui-field__hint">{hint}</span> : null}
      </div>
      {children(id)}
      {error ? <div className="ui-field__error" role="alert">{error}</div> : null}
    </div>
  );
}

export interface TextFieldProps {
  label: string;
  hint?: ReactNode;
  value?: string;
  placeholder?: string;
  error?: string;
  multiline?: boolean;
  type?: string;
  name?: string;
  autoComplete?: string;
  inputMode?: "text" | "email" | "numeric" | "decimal" | "tel";
  unit?: ReactNode;
  hideLabel?: boolean;
  className?: string;
  disabled?: boolean;
  onChange?: (v: string) => void;
}

/** Field plus a text input, textarea or (with `unit` or a numeric `inputMode`) number input */
export function TextField({ label, hint, error, hideLabel, className, multiline, unit, inputMode, ...rest }: TextFieldProps) {
  const numeric = inputMode === "numeric" || inputMode === "decimal";
  return (
    <Field label={label} hint={hint} error={error} hideLabel={hideLabel} className={className}>
      {(id) =>
        multiline ? (
          <Textarea id={id} invalid={!!error} {...rest} />
        ) : numeric ? (
          <NumberInput id={id} invalid={!!error} decimal={inputMode === "decimal"} unit={unit} {...rest} />
        ) : (
          <Input id={id} invalid={!!error} inputMode={inputMode} {...rest} />
        )
      }
    </Field>
  );
}

/** Label and control on one row, for switches and short settings lists */
export function FormRow({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="ui-formrow">
      <div className="ui-formrow__text">
        <span>{label}</span>
        {hint ? <span className="ui-formrow__hint">{hint}</span> : null}
      </div>
      <div className="ui-formrow__control">{children}</div>
    </div>
  );
}
