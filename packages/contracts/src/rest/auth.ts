import * as v from "valibot";
import { TimeZone, Username } from "./common.ts";
import type { MeView } from "./account.ts";

export const EmailOtpStart = v.object({
  email: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email(), v.maxLength(254)),
  turnstileToken: v.string(),
});

/** The browser's time zone, kept on the account when it has none yet (Settings changes it after). One the server does not know is dropped, never a failed sign-in. */
const SignInTimeZone = v.fallback(v.optional(TimeZone), undefined);

export const EmailOtpVerify = v.object({
  email: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email()),
  code: v.pipe(v.string(), v.regex(/^\d{6}$/)),
  timeZone: SignInTimeZone,
});

/** The ID token from Google's redirect (`response_type=id_token`) and the nonce this tab sent with it */
export const GoogleIdToken = v.object({
  idToken: v.pipe(v.string(), v.maxLength(4096)),
  nonce: v.pipe(v.string(), v.minLength(16), v.maxLength(64)),
});

export const GoogleSignIn = v.object({
  ...GoogleIdToken.entries,
  timeZone: SignInTimeZone,
});

/** Finish sign-up: birthday (age check) + username */
export const CompleteSignup = v.object({
  username: Username,
  displayName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(50)),
  birthday: v.pipe(v.string(), v.isoDate()),
  locale: v.optional(v.string(), "zh-CN"),
  inviteCode: v.optional(v.pipe(v.string(), v.maxLength(20))),
  /** Version of the terms and privacy policy shown on the sign-up screen ("by continuing you agree") */
  termsVersion: v.optional(v.pipe(v.string(), v.maxLength(20))),
});

export interface TokenResponse {
  accessToken: string;
  expiresIn: number;
  account: { id: string; username: string | null; needsSignup: boolean };
  /** Sent by a refresh, so the app can skip `GET /accounts/me` on start */
  me?: MeView;
}
