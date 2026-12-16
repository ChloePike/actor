import { describe, expect, it } from "vitest";
import { decodeCbor, derToRaw, verifyAssertion, verifyRegistration, type RelyingParty } from "./webauthn.ts";
import { base64url, fromBase64url } from "./ids.ts";
import { WEBAUTHN_VECTORS } from "./webauthn.vectors.ts";

const V = WEBAUTHN_VECTORS;

const rp: RelyingParty = { rpId: V.rpId, origin: V.origin };
const json = (b64: string) => JSON.parse(new TextDecoder().decode(fromBase64url(b64))) as Record<string, unknown>;
const withClientData = (b64: string, patch: Record<string, unknown>) => base64url(new TextEncoder().encode(JSON.stringify({ ...json(b64), ...patch })));

describe.each([["es256", V.es256], ["rs256", V.rs256]] as const)("webauthn %s", (_, k) => {
  it("registers: reads the credential id, key and algorithm from the attestation object", async () => {
    const cred = await verifyRegistration(k.registration, k.registration.challenge, rp);
    expect(cred).toMatchObject({ id: k.credentialId, alg: k.alg, signCount: 0 });
  });

  it("refuses a registration for another challenge, origin or rp id, or of the wrong type", async () => {
    const r = k.registration;
    await expect(verifyRegistration(r, k.assertion.challenge, rp)).rejects.toMatchObject({ code: "two_factor_invalid", message: "challenge" });
    await expect(verifyRegistration(r, r.challenge, { ...rp, origin: "https://evil.test" })).rejects.toMatchObject({ message: "origin" });
    await expect(verifyRegistration(r, r.challenge, { ...rp, rpId: "example.test" })).rejects.toMatchObject({ message: "rp id" });
    await expect(verifyRegistration({ ...r, clientDataJSON: withClientData(r.clientDataJSON, { type: "webauthn.get" }) }, r.challenge, rp)).rejects.toMatchObject({ message: "type" });
  });

  it("verifies the assertion signature and the counter", async () => {
    const cred = await verifyRegistration(k.registration, k.registration.challenge, rp);
    const a = k.assertion;
    expect(await verifyAssertion(a, cred, a.challenge, rp)).toEqual({ signCount: 5 });
    // A counter that did not grow is a cloned authenticator
    await expect(verifyAssertion(a, { ...cred, signCount: 5 }, a.challenge, rp)).rejects.toMatchObject({ message: "counter" });
    await expect(verifyAssertion(a, cred, k.registration.challenge, rp)).rejects.toMatchObject({ message: "challenge" });
    // The signature covers the client data: changing it breaks the signature even with a matching challenge field
    await expect(verifyAssertion({ ...a, clientDataJSON: withClientData(a.clientDataJSON, { extra: 1 }) }, cred, a.challenge, rp)).rejects.toMatchObject({ message: "signature" });
    const tampered = fromBase64url(a.authenticatorData);
    tampered[36] = 9;
    await expect(verifyAssertion({ ...a, authenticatorData: base64url(tampered) }, cred, a.challenge, rp)).rejects.toMatchObject({ message: "signature" });
  });

  it("refuses the other credential's key", async () => {
    const other = k === V.es256 ? V.rs256 : V.es256;
    const cred = await verifyRegistration(other.registration, other.registration.challenge, rp);
    await expect(verifyAssertion(k.assertion, cred, k.assertion.challenge, rp)).rejects.toMatchObject({ code: "two_factor_invalid" });
  });
});

describe("cbor and der", () => {
  it("decodes maps with integer and text keys and reports where the item ends", () => {
    const bytes = new Uint8Array([0xa2, 0x01, 0x02, 0x63, 0x61, 0x6c, 0x67, 0x26, 0xff]);
    const [m, end] = decodeCbor(bytes);
    expect(m).toEqual(new Map<unknown, unknown>([[1, 2], ["alg", -7]]));
    expect(end).toBe(8);
    expect(() => decodeCbor(new Uint8Array([0x5a, 0, 0, 0, 9, 1]))).toThrow();
  });

  it("converts a DER ECDSA signature with padded integers to r || s", () => {
    const r = new Uint8Array(32).fill(0x80);
    const s = new Uint8Array(32).fill(1);
    const der = new Uint8Array([0x30, 2 + 33 + 2 + 32, 0x02, 33, 0, ...r, 0x02, 32, ...s]);
    expect(derToRaw(der)).toEqual(new Uint8Array([...r, ...s]));
    expect(() => derToRaw(der.subarray(0, 10))).toThrow();
  });
});
