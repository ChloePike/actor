import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import type { IconName } from "./icons.ts";

/** Class names of a button, for router links that must look like one */
export const buttonClass = (variant: ButtonProps["variant"] = "secondary", size: ButtonProps["size"] = "sm") => cx("ui-btn", `ui-btn--${variant}`, size === "sm" && "ui-btn--sm");

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
  icon?: IconName;
  loading?: boolean;
  block?: boolean;
  children: ReactNode;
}

export function Button({ variant = "primary", size = "md", icon, loading, block, className, type = "button", disabled, children, ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx("ui-btn", `ui-btn--${variant}`, size === "sm" && "ui-btn--sm", block && "ui-btn--block", className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Icon name="loader" className="ui-spin" /> : icon ? <Icon name={icon} /> : null}
      {children}
    </button>
  );
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: IconName;
  /** Tooltip and accessible name */
  label: string;
  variant?: "ghost" | "secondary" | "danger";
  size?: "sm" | "md";
}

export function IconButton({ icon, label, variant = "ghost", size = "md", className, type = "button", ...rest }: IconButtonProps) {
  return (
    <button type={type} title={label} aria-label={label} className={cx("ui-iconbtn", `ui-iconbtn--${variant}`, size === "sm" && "ui-iconbtn--sm", className)} {...rest}>
      <Icon name={icon} />
    </button>
  );
}

/** Icon-only link (external or in-app target) with the same look and tooltip as IconButton */
export function IconLink({ icon, label, size = "sm", className, ...rest }: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "children"> & { icon: IconName; label: string; size?: "sm" | "md" }) {
  return (
    <a title={label} aria-label={label} className={cx("ui-iconbtn", "ui-iconbtn--ghost", size === "sm" && "ui-iconbtn--sm", className)} {...rest}>
      <Icon name={icon} />
    </a>
  );
}
