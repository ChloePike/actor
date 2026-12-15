import type { Job } from "@app/core";
import { STAFF_AREAS } from "@app/contracts";
import { many, placeholders } from "@app/db";
import { createT, resolveLocale } from "@app/i18n";

export async function sendOtp(env: Env, job: Extract<Job, { type: "email.otp" }>): Promise<void> {
  const t = createT(resolveLocale(job.locale));
  await env.EMAIL.send({
    from: env.MAIL_FROM,
    to: job.email,
    subject: t("email.otp.subject", { code: job.code }),
    text: t("email.otp.body", { code: job.code }),
  });
}

/** Cost overrun mail to every active staff member with the costs area and an email identity, in their own language. */
export async function staffAlert(env: Env, job: Extract<Job, { type: "email.staff_alert" }>): Promise<void> {
  const roles = ["admin", ...STAFF_AREAS.costs];
  const admins = await many<{ email: string; locale: string }>(
    env.DB_CORE,
    `SELECT DISTINCT i.email, a.locale FROM accounts a JOIN identities i ON i.account_id = a.id WHERE a.role IN (${placeholders(roles.length)}) AND a.status = 'active' AND i.email IS NOT NULL`,
    ...roles,
  );
  const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  for (const a of admins) {
    const t = createT(resolveLocale(a.locale));
    const vars = { day: job.day, cost: usd(job.cost), limit: usd(job.limit), character: job.character ?? "" };
    await env.EMAIL.send({
      from: env.MAIL_FROM,
      to: a.email,
      subject: t(job.kind === "cost_total" ? "email.costTotal.subject" : "email.costCharacter.subject", vars),
      text: t(job.kind === "cost_total" ? "email.costTotal.body" : "email.costCharacter.body", vars),
    });
  }
}
