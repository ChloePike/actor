/**
 * Test-only fixed WebAuthn vectors: a "none" attestation and an assertion for one ES256 and one RS256 credential,
 * made once with WebCrypto keys for rpId admin.example.test (the private keys were discarded).
 */
export const WEBAUTHN_VECTORS = {
  "rpId": "admin.example.test",
  "origin": "https://admin.example.test",
  "es256": {
    "alg": -7,
    "credentialId": "AQIDBAUGBwgJCgsMDQ4PEA",
    "registration": {
      "challenge": "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc",
      "clientDataJSON": "eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIiwiY2hhbGxlbmdlIjoiQndjSEJ3Y0hCd2NIQndjSEJ3Y0hCd2NIQndjSEJ3Y0hCd2NIQndjSEJ3YyIsIm9yaWdpbiI6Imh0dHBzOi8vYWRtaW4uZXhhbXBsZS50ZXN0IiwiY3Jvc3NPcmlnaW4iOmZhbHNlfQ",
      "attestationObject": "o2NmbXRkbm9uZWdhdHRTdG10oGhhdXRoRGF0YViUcGsw-XnexXmdsE_qaQ5ZN_-NuHzM75lH23a_RvaL2QlFAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAECAwQFBgcICQoLDA0ODxClAQIDJiABIVggLDC_dVnNLT4j4bBuEul0HuuxoHsmDaacTUQdKrMRtYUiWCDrhUuoKSNkCmBqgZq942Bv-B4vSw7CFjI3oJQtfVHD1w"
    },
    "assertion": {
      "challenge": "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk",
      "clientDataJSON": "eyJ0eXBlIjoid2ViYXV0aG4uZ2V0IiwiY2hhbGxlbmdlIjoiQ1FrSkNRa0pDUWtKQ1FrSkNRa0pDUWtKQ1FrSkNRa0pDUWtKQ1FrSkNRayIsIm9yaWdpbiI6Imh0dHBzOi8vYWRtaW4uZXhhbXBsZS50ZXN0In0",
      "authenticatorData": "cGsw-XnexXmdsE_qaQ5ZN_-NuHzM75lH23a_RvaL2QkFAAAABQ",
      "signature": "MEYCIQC46GAb0EmImfQ5m6AuIGrIlsIF6NJ8FIGAkCfG9BxmewIhAK9PfjLbAtPGN3MQ4z_uBWfxMQcwTnThGMFNmK9WT647",
      "signCount": 5
    }
  },
  "rs256": {
    "alg": -257,
    "credentialId": "ZWZnaGlqa2xtbm9wcXJzdA",
    "registration": {
      "challenge": "CAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAg",
      "clientDataJSON": "eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIiwiY2hhbGxlbmdlIjoiQ0FnSUNBZ0lDQWdJQ0FnSUNBZ0lDQWdJQ0FnSUNBZ0lDQWdJQ0FnSUNBZyIsIm9yaWdpbiI6Imh0dHBzOi8vYWRtaW4uZXhhbXBsZS50ZXN0IiwiY3Jvc3NPcmlnaW4iOmZhbHNlfQ",
      "attestationObject": "o2NmbXRkbm9uZWdhdHRTdG10oGhhdXRoRGF0YVkBV3BrMPl53sV5nbBP6mkOWTf_jbh8zO-ZR9t2v0b2i9kJRQAAAAAAAAAAAAAAAAAAAAAAAAAAABBlZmdoaWprbG1ub3BxcnN0pAEDAzkBACBZAQDd-tA1WUb0wmkcvhW2jPDYLfcVkktAteJSxJSjvMOAftCbih59Oq4mPtrYN3snPP6_xoN7wFuWYrYDI6RBsjYCbd62-LOFpV_z66KSnCTjSrrfbpYbHYMatrPQuDdVcJI0MZQ-j7k86vLofnIYN9Q5go0-yUQ3gP409bUMsMDOW0nj7RuEyIt-dkk7XMD97R5P3Y52pNxpmUqcQiL0vfeMK0g5MPj7XN3cEuaernMoioRe2QYot94gyQ5lmEW5PRaHWMx3Kys1DsVTQfWHD6m0KmC-iznUT-5AixvY8eyeK9HnTHjLjrrWDMJrKV6S7WQpDEkdfW6yuepw-oAUyCAVIUMBAAE"
    },
    "assertion": {
      "challenge": "CgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgo",
      "clientDataJSON": "eyJ0eXBlIjoid2ViYXV0aG4uZ2V0IiwiY2hhbGxlbmdlIjoiQ2dvS0Nnb0tDZ29LQ2dvS0Nnb0tDZ29LQ2dvS0Nnb0tDZ29LQ2dvS0NnbyIsIm9yaWdpbiI6Imh0dHBzOi8vYWRtaW4uZXhhbXBsZS50ZXN0In0",
      "authenticatorData": "cGsw-XnexXmdsE_qaQ5ZN_-NuHzM75lH23a_RvaL2QkFAAAABQ",
      "signature": "1x2g_QK8rs99RG57piWwiEtPYcM5FGNOpRdT06MO-Mo-TA-9iGjPJrzXGMrGeUFGBPFNt8ksSvZpvuhvbrrHtrWQ8SFmrqjvrU5u28iPyIIhMsCyQ5yFUYlryjHSfYrJf2ljAGRv-9V2mwSctvadnH5A6PsxLx9mNj-i1Di3NSqKE77yc-0tvhV72CH5w8TBHHv_x6xDexgFvdu7mn8Dz1h3hLb4CtHi_0wK1B1YimrwCMzVCpXsa4BRraYY-h3JEfKQ29WXMHG_ygTyHMLD9Ay3bdsW2YGMsCzV57DRU2QwyU9Jw9K46bfomT5XF0iIdphL8QIgXt3ckToGlzJEDA",
      "signCount": 5
    }
  }
};
