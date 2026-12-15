import { AppError } from "@app/core";
import * as oidc from "@app/domain/oidc";
import type { Context } from "hono";
import * as v from "valibot";
import { router, type AppEnv } from "../lib/app.ts";
import { viewerOf } from "../lib/guards.ts";
import { body } from "../lib/validate.ts";

const keys = (c: Context<AppEnv>): oidc.OidcKeys => ({ privateJwk: c.env.OIDC_PRIVATE_JWK, issuer: c.env.PUBLIC_ORIGIN });

const AuthorizeReq = v.object({
  clientId: v.string(),
  redirectUri: v.pipe(v.string(), v.url()),
  scope: v.string(),
  state: v.optional(v.string()),
  nonce: v.optional(v.string()),
  codeChallenge: v.string(),
  codeChallengeMethod: v.string(),
});

function clientCreds(c: Context<AppEnv>, form: FormData): { clientId: string; clientSecret: string | null } {
  const basic = c.req.header("authorization");
  if (basic?.startsWith("Basic ")) {
    const [id, secret] = atob(basic.slice(6)).split(":");
    return { clientId: decodeURIComponent(id ?? ""), clientSecret: decodeURIComponent(secret ?? "") };
  }
  return { clientId: String(form.get("client_id") ?? ""), clientSecret: (form.get("client_secret") as string | null) ?? null };
}

/** Well-known and OAuth endpoints, served on the site origin. The consent UI is the SPA route /authorize (outside /oauth/*, which this Worker owns). */
export const wellKnownRoutes = router()
  .get("/openid-configuration", (c) => {
    c.header("cache-control", "public, max-age=3600");
    return c.json(oidc.discovery(c.env.PUBLIC_ORIGIN));
  })
  .get("/jwks.json", async (c) => {
    c.header("cache-control", "public, max-age=3600");
    return c.json(await oidc.jwks(keys(c)));
  });

export const oauthRoutes = router()
  // Browser entry: forward to the consent page with the original query string.
  .get("/authorize", (c) => c.redirect(`/authorize?${new URL(c.req.url).searchParams}`, 302))
  .post("/authorize/validate", async (c) => c.json(await oidc.validateAuthorize(c.get("ctx"), await body(c, AuthorizeReq))))
  .post("/authorize/approve", async (c) => {
    const me = viewerOf(c);
    return c.json({ redirect: await oidc.approve(c.get("ctx"), me.id, await body(c, AuthorizeReq)) });
  })
  .post("/token", async (c) => {
    const form = await c.req.formData();
    const { clientId, clientSecret } = clientCreds(c, form);
    const grant = form.get("grant_type");
    c.header("cache-control", "no-store");
    if (grant === "authorization_code") {
      return c.json(
        await oidc.exchangeCode(c.get("ctx"), keys(c), {
          code: String(form.get("code") ?? ""),
          redirectUri: String(form.get("redirect_uri") ?? ""),
          codeVerifier: String(form.get("code_verifier") ?? ""),
          clientId,
          clientSecret,
        }),
      );
    }
    if (grant === "refresh_token") return c.json(await oidc.refresh(c.get("ctx"), keys(c), { refreshToken: String(form.get("refresh_token") ?? ""), clientId, clientSecret }));
    return c.json({ error: "unsupported_grant_type" }, 400);
  })
  .get("/userinfo", async (c) => {
    const tok = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
    const claims = await oidc.verifyAccessToken(keys(c), tok);
    if (!claims) throw new AppError("unauthorized");
    await oidc.assertClientActive(c.get("ctx"), claims.clientId);
    return c.json(await oidc.userinfo(c.get("ctx"), claims.sub, claims.scopes));
  });

export { keys as oidcKeys };
