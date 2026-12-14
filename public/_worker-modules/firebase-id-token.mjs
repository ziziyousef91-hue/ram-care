// Verify Firebase ID tokens with Google's published Secure Token JWKS.
// Trust only the RAM CLINICS production Firebase project and verified email.
const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const CACHE_MS = 5 * 60 * 1000;
let jwksCache = { expiresAt: 0, keys: null };

function base64UrlBytes(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function decodeJson(value) {
  return JSON.parse(new TextDecoder().decode(base64UrlBytes(value)));
}

async function getJwks(force = false) {
  if (!force && jwksCache.keys && Date.now() < jwksCache.expiresAt) return jwksCache.keys;
  const response = await fetch(JWKS_URL, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error("Firebase signing keys unavailable");
  const body = await response.json();
  if (!body || !Array.isArray(body.keys) || body.keys.length === 0) {
    throw new Error("Invalid Firebase signing-key response");
  }
  jwksCache = { keys: body.keys, expiresAt: Date.now() + CACHE_MS };
  return body.keys;
}

function claimsAreValid(claims, projectId, nowSeconds) {
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) return false;
  if (claims.aud !== projectId || claims.iss !== "https://securetoken.google.com/" + projectId) return false;
  if (typeof claims.sub !== "string" || claims.sub.length < 1 || claims.sub.length > 128) return false;
  if (!Number.isFinite(claims.exp) || claims.exp <= nowSeconds) return false;
  if (!Number.isFinite(claims.iat) || claims.iat > nowSeconds + 300 || claims.iat < nowSeconds - 7500) return false;
  if (!Number.isFinite(claims.auth_time) || claims.auth_time > nowSeconds + 300) return false;
  if (claims.email_verified !== true || typeof claims.email !== "string" || !claims.email.includes("@")) return false;
  if (claims.firebase && claims.firebase.sign_in_provider === "anonymous") return false;
  return true;
}

export async function verifyFirebaseIdToken(token, projectId = "ram-clinics-f55dd") {
  if (typeof token !== "string" || token.length > 12000) return null;
  const segments = token.split(".");
  if (segments.length !== 3 || segments.some((segment) => !segment)) return null;

  let header;
  let claims;
  let signature;
  try {
    header = decodeJson(segments[0]);
    claims = decodeJson(segments[1]);
    signature = base64UrlBytes(segments[2]);
  } catch {
    return null;
  }
  if (!header || header.alg !== "RS256" || typeof header.kid !== "string" || header.kid.length > 200) return null;

  let keys = await getJwks();
  let jwk = keys.find((key) => key && key.kid === header.kid && key.kty === "RSA");
  if (!jwk) {
    keys = await getJwks(true);
    jwk = keys.find((key) => key && key.kid === header.kid && key.kty === "RSA");
  }
  if (!jwk) return null;

  let validSignature = false;
  try {
    const publicKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    validSignature = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      signature,
      new TextEncoder().encode(segments[0] + "." + segments[1]),
    );
  } catch {
    return null;
  }
  if (!validSignature || !claimsAreValid(claims, projectId, Math.floor(Date.now() / 1000))) return null;

  return {
    sub: claims.sub,
    email: claims.email,
    emailVerified: claims.email_verified === true,
    adminClaim: claims.admin === true,
  };
}
