import { PasskeyAdd, TotpConfirm, type PasskeyOptions, type RecoveryCodes, type StaffSecurityView, type TotpSetup } from "@app/contracts";
import * as auth from "@app/domain/auth";
import { router } from "../lib/app.ts";
import { audit } from "../lib/audit.ts";
import { staffOf } from "../lib/guards.ts";
import { body } from "../lib/validate.ts";
import { passkeyUser, relyingParty, staffKeys, totpIssuer } from "./auth.ts";

/** The signed-in staff member's own second factors (console page /security) */
export const adminSecurityRoutes = router()
  .get("/security", async (c) => {
    const me = staffOf(c);
    return c.json((await auth.securityView(c.get("ctx"), me.id)) satisfies StaffSecurityView);
  })
  .post("/security/totp", async (c) => {
    const me = staffOf(c);
    const staff = await auth.staffAccount(c.get("ctx"), me.id);
    return c.json((await auth.startTotp(c.get("ctx"), me.id, await staffKeys(c.env), totpIssuer(c.env), passkeyUser(staff).name)) satisfies TotpSetup);
  })
  .post("/security/totp/confirm", async (c) => {
    const me = staffOf(c);
    const input = await body(c, TotpConfirm);
    const ctx = c.get("ctx");
    const r = await auth.confirmTotp(ctx, me.id, await staffKeys(c.env), input.code);
    await audit(ctx.db.primary("core"), me.id, "staff.2fa_add", me.id, { kind: "totp" });
    return c.json(r satisfies RecoveryCodes);
  })
  .post("/security/passkeys/options", async (c) => {
    const me = staffOf(c);
    const staff = await auth.staffAccount(c.get("ctx"), me.id);
    return c.json((await auth.passkeyOptions(c.get("ctx"), me.id, "register", relyingParty(c.env), passkeyUser(staff))) satisfies PasskeyOptions);
  })
  .post("/security/passkeys", async (c) => {
    const me = staffOf(c);
    const input = await body(c, PasskeyAdd);
    const ctx = c.get("ctx");
    const r = await auth.addPasskey(ctx, me.id, await staffKeys(c.env), relyingParty(c.env), input);
    await audit(ctx.db.primary("core"), me.id, "staff.2fa_add", me.id, { kind: "passkey", name: input.name });
    return c.json(r satisfies RecoveryCodes);
  })
  .delete("/security/factors/:id", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    await auth.removeFactor(ctx, me.id, c.req.param("id"));
    await audit(ctx.db.primary("core"), me.id, "staff.2fa_remove", me.id, { factor: c.req.param("id") });
    return c.body(null, 204);
  })
  .post("/security/recovery-codes", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    const codes = await auth.regenerateRecoveryCodes(ctx, me.id, await staffKeys(c.env));
    await audit(ctx.db.primary("core"), me.id, "staff.2fa_codes", me.id, null);
    return c.json({ recoveryCodes: codes } satisfies RecoveryCodes);
  });
