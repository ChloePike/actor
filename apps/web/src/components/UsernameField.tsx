import { USERNAME_RE } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { TextField } from "@app/ui";

export const isValidUsername = (u: string) => USERNAME_RE.test(u);

/** Username input with the rule as hint; a taken name comes back from the API as "conflict" */
export function UsernameField({ value, onChange, taken }: { value: string; onChange: (v: string) => void; taken: boolean }) {
  const t = useT();
  const error = taken ? t("username.taken") : value && !isValidUsername(value) ? t("username.invalid") : undefined;
  return <TextField label={t("signup.username")} hint={t("username.rule")} value={value} onChange={(v) => onChange(v.trim().toLowerCase())} autoComplete="username" error={error} />;
}
