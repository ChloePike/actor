import { ICON_PATHS, type IconName } from "../icons.ts";

export interface IconProps {
  name: IconName;
  size?: number;
  filled?: boolean;
  /** Bold stroke: active nav items and status icons */
  strong?: boolean;
  /** With a label the icon is announced as an image; otherwise hidden from screen readers */
  label?: string;
  className?: string;
}

export function Icon({ name, size = 22, filled, strong, label, className }: IconProps) {
  return (
    <svg
      className={className ? `sui-icon ${className}` : "sui-icon"}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={strong ? 2.4 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      dangerouslySetInnerHTML={{ __html: ICON_PATHS[name] }}
    />
  );
}
