import type { ChangeEvent, ReactNode } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";

export function SearchField(props: { placeholder?: string; value?: string; onChange?: (v: string) => void; label?: string }) {
  return (
    <label className="sui-search">
      <Icon name="search" size={18} />
      <input
        type="search"
        placeholder={props.placeholder}
        value={props.value}
        onChange={(e) => props.onChange?.(e.target.value)}
        aria-label={props.label ?? props.placeholder}
      />
    </label>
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
  inputMode?: "text" | "email" | "numeric" | "tel";
  onChange?: (v: string) => void;
}

/** Text field: 14px corner radius per the design system, never fully rounded. */
export function TextField({ label, hint, value, placeholder, error, multiline, type = "text", name, autoComplete, inputMode, onChange }: TextFieldProps) {
  const common = {
    className: "sui-field__input",
    value,
    placeholder,
    name,
    autoComplete,
    "aria-invalid": error ? true : undefined,
    dir: "auto" as const,
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange?.(e.target.value),
  };
  return (
    <label className={cx("sui-field", error && "sui-field--error")}>
      <span className="sui-field__top">
        <span>{label}</span>
        {hint ? <span>{hint}</span> : null}
      </span>
      {multiline ? <textarea rows={3} {...common} /> : <input type={type} inputMode={inputMode} {...common} />}
      {error ? <span className="sui-field__error" role="alert">{error}</span> : null}
    </label>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange?: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={cx("sui-switch", checked && "sui-switch--on")}
      onClick={() => onChange?.(!checked)}
    >
      <span className="sui-switch__knob" />
    </button>
  );
}
