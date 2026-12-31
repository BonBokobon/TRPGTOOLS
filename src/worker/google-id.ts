import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

/** Verify locally against Google's published keys. Never send credentials to a token inspection endpoint. */
export async function verifyGoogleId(credential: string, clientId: string, keys: JWTVerifyGetKey = googleKeys) {
  const { payload } = await jwtVerify(credential, keys, {
    algorithms: ["RS256"],
    audience: clientId,
    issuer: ["accounts.google.com", "https://accounts.google.com"],
    requiredClaims: ["exp", "iat", "sub", "nonce"],
    maxTokenAge: "5m",
  });
  if (payload.aud !== clientId || (payload.azp !== undefined && payload.azp !== clientId) ||
      typeof payload.sub !== "string" || !payload.sub || payload.sub.length > 255 ||
      typeof payload.nonce !== "string" || !payload.nonce) throw new Error("Invalid Google identity");
  return {
    subject: payload.sub,
    nonce: payload.nonce,
    email: payload.email_verified === true && typeof payload.email === "string" ? payload.email.toLowerCase() : null,
  };
}
