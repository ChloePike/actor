import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import type { IconName } from "../icons.ts";

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  variant?: "primary" | "secondary";
  size?: "md" | "sm";
  block?: boolean;
  children: ReactNode;
}

export function Button({ variant = "primary", size = "md", block, className, type = "button", children, ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx("sui-btn", `sui-btn--${variant}`, size === "sm" && "sui-btn--sm", className)}
      style={block ? { width: "100%" } : undefined}
      {...rest}
    >
      {children}
    </button>
  );
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: IconName;
  label: string;
  variant?: "outline" | "plain";
}

export function IconButton({ icon, label, variant = "outline", className, type = "button", ...rest }: IconButtonProps) {
  return (
    <button type={type} aria-label={label} className={cx("sui-iconbtn", variant === "plain" && "sui-iconbtn--plain", className)} {...rest}>
      <Icon name={icon} size={variant === "plain" ? 22 : 20} />
    </button>
  );
}

export interface ChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  selected?: boolean;
  children: ReactNode;
}

export function Chip({ selected, className, type = "button", children, ...rest }: ChipProps) {
  return (
    <button type={type} aria-pressed={!!selected} className={cx("sui-chip", selected && "sui-chip--on", className)} {...rest}>
      {children}
    </button>
  );
}
