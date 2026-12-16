import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Ctx } from "../context.ts";
import { googleIdentity } from "./index.ts";

const CLIENT = "client-1.apps.googleusercontent.com";
const NONCE = "0123456789abcdef-nonce";
const now = 1_800_000_000_000;
const ctx = { now } as Ctx;
const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

let good: CryptoKeyPair;
let other: CryptoKeyPair;
const gen = () => crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]) as Promise<CryptoKeyPair>;

async function token(claims: Record<string, unknown>, key = good.privateKey, kid = "k1") {
  const body = `${enc({ alg: "RS256", kid })}.${enc({ sub: "g-1", email: "a@example.com", email_verified: true, aud: CLIENT, iss: "https://accounts.google.com", exp: now / 1000 + 600, nonce: NONCE, ...claims })}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(sig).toString("base64url")}`;
}

beforeAll(async () => {
  [good, other] = [await gen(), await gen()];
  const jwk = { ...(await crypto.subtle.exportKey("jwk", good.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ keys: [jwk] })));
});
afterEach(() => vi.clearAllMocks());

describe("googleIdentity", () => {
  const check = async (idToken: string, nonce = NONCE) => googleIdentity(ctx, { idToken, nonce, clientId: CLIENT });

  it("accepts a token signed by Google's key for this client and nonce", async () => {
    expect(await check(await token({}))).toEqual({ subject: "g-1", email: "a@example.com" });
  });

  it("drops an unverified email but keeps the subject", async () => {
    expect(await check(await token({ email_verified: false }))).toEqual({ subject: "g-1", email: null });
  });

  it("refuses a bad signature, another audience, issuer, an expired token or another nonce", async () => {
    await expect(check(await token({}, other.privateKey))).rejects.toThrow();
    await expect(check(await token({ aud: "someone-else" }))).rejects.toThrow();
    await expect(check(await token({ iss: "https://evil.example" }))).rejects.toThrow();
    await expect(check(await token({ exp: now / 1000 - 1 }))).rejects.toThrow();
    await expect(check(await token({}), "another-nonce-0000")).rejects.toThrow();
    await expect(check(await token({ nonce: undefined }))).rejects.toThrow();
  });

  it("refuses an unknown key id and malformed tokens", async () => {
    await expect(check(await token({}, good.privateKey, "nope"))).rejects.toThrow();
    await expect(check("a.b")).rejects.toThrow();
    await expect(check("x.y.z")).rejects.toThrow();
  });
});
