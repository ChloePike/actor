// Prints a new ES256 private key as a JWK (for the OIDC_PRIVATE_JWK secret).
const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const jwk = await crypto.subtle.exportKey("jwk", privateKey);
jwk.kid = crypto.randomUUID().slice(0, 8);
console.log(JSON.stringify(jwk));
