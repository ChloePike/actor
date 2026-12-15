import { CreateOidcClient, SetOidcClientDisabled } from "@app/contracts";
import * as oidc from "@app/domain/oidc";
import { router } from "../lib/app.ts";
import { audit } from "../lib/audit.ts";
import { staffOf } from "../lib/guards.ts";
import { body } from "../lib/validate.ts";

/** OIDC client registry (partner studios). Secrets are shown once, on create and on rotate. */
export const adminOidcRoutes = router()
  .get("/oidc-clients", async (c) => {
    staffOf(c);
    return c.json({ items: await oidc.listClients(c.get("ctx")) });
  })
  .post("/oidc-clients", async (c) => {
    const me = staffOf(c);
    const input = await body(c, CreateOidcClient);
    const ctx = c.get("ctx");
    const created = await oidc.createClient(ctx, input);
    c.header("cache-control", "no-store");
    await audit(ctx.db.primary("core"), me.id, "oidc.create", created.clientId, input);
    return c.json(created, 201);
  })
  .post("/oidc-clients/:id/rotate-secret", async (c) => {
    const me = staffOf(c);
    const ctx = c.get("ctx");
    const rotated = await oidc.rotateSecret(ctx, c.req.param("id"));
    c.header("cache-control", "no-store");
    await audit(ctx.db.primary("core"), me.id, "oidc.rotate_secret", c.req.param("id"), null);
    return c.json(rotated);
  })
  .put("/oidc-clients/:id/disabled", async (c) => {
    const me = staffOf(c);
    const { disabled } = await body(c, SetOidcClientDisabled);
    const ctx = c.get("ctx");
    await oidc.setDisabled(ctx, c.req.param("id"), disabled);
    await audit(ctx.db.primary("core"), me.id, "oidc.disabled", c.req.param("id"), disabled);
    return c.body(null, 204);
  });
