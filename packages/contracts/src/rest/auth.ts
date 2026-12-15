import * as v from "valibot";
import { Username } from "./common.ts";

export const EmailOtpStart = v.object({
  email: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email(), v.maxLength(254)),
  turnstileToken: v.string(),
});

export const EmailOtpVerify = v.object({
  email: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email()),
  code: v.pipe(v.string(), v.regex(/^\d{6}$/)),
});

/** Finish sign-up: birthday (age check) + username */
export const CompleteSignup = v.object({
  username: Username,
  displayName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(50)),
  birthday: v.pipe(v.string(), v.isoDate()),
  locale: v.optional(v.string(), "zh-CN"),
  inviteCode: v.optional(v.string()),
});

export interface TokenResponse {
  accessToken: string;
  expiresIn: number;
  account: { id: string; username: string | null; needsSignup: boolean };
}
