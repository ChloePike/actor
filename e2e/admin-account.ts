/**
 * Signs up the staff account the admin specs sign in with (E2E_ADMIN_EMAIL) and prints its id, so a fresh stack
 * (CI) can make it admin. Run with `node --experimental-transform-types e2e/admin-account.ts`.
 */
import { account } from "./support/auth.ts";
import { ADMIN_EMAIL } from "./support/env.ts";

const s = await account({ key: "staff", email: ADMIN_EMAIL });
console.log(s.id);
