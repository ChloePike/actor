import type { Job } from "@app/core";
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
