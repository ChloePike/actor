/** Browser side of staff passkeys: WebAuthn ceremonies with the options the API issues, answers as base64url. */
import type { PasskeyOptions } from "@app/contracts";

const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

export const passkeysSupported = () => typeof window !== "undefined" && !!window.PublicKeyCredential;

export async function createPasskey(o: PasskeyOptions): Promise<{ clientDataJSON: string; attestationObject: string }> {
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: bytes(o.challenge),
      rp: { id: o.rpId, name: o.rpId },
      user: { id: bytes(o.user!.id), name: o.user!.name, displayName: o.user!.displayName },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      excludeCredentials: o.credentialIds.map((id) => ({ type: "public-key", id: bytes(id) })),
      authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
      attestation: "none",
      timeout: o.timeoutMs,
    },
  })) as PublicKeyCredential;
  const r = cred.response as AuthenticatorAttestationResponse;
  return { clientDataJSON: b64(r.clientDataJSON), attestationObject: b64(r.attestationObject) };
}

export async function getPasskey(o: PasskeyOptions): Promise<{ id: string; clientDataJSON: string; authenticatorData: string; signature: string }> {
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: bytes(o.challenge),
      rpId: o.rpId,
      allowCredentials: o.credentialIds.map((id) => ({ type: "public-key", id: bytes(id) })),
      userVerification: "preferred",
      timeout: o.timeoutMs,
    },
  })) as PublicKeyCredential;
  const r = cred.response as AuthenticatorAssertionResponse;
  return { id: b64(cred.rawId), clientDataJSON: b64(r.clientDataJSON), authenticatorData: b64(r.authenticatorData), signature: b64(r.signature) };
}
