import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import {
  ANALYTICS_READONLY_SCOPE,
  getAccessToken,
  GoogleApiError,
  privateKeyPem,
  signServiceAccountJwt,
  type GoogleServiceAccount,
} from "../../../src/lib/google-auth.js";
import { base64urlToBytes, decodeJwtPart, testServiceAccount } from "../helpers-google.js";

let account: GoogleServiceAccount;
let publicKey: CryptoKey;

beforeAll(async () => {
  ({ account, publicKey } = await testServiceAccount());
});

afterEach(() => vi.restoreAllMocks());

describe("privateKeyPem", () => {
  it("accepts a bare PEM, a JSON key file, and escaped newlines", () => {
    const pem = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----";
    expect(privateKeyPem(pem)).toBe(pem);
    expect(privateKeyPem(JSON.stringify({ private_key: pem }))).toBe(pem);
    expect(privateKeyPem(pem.replace(/\n/g, "\\n"))).toBe(pem);
  });
});

describe("signServiceAccountJwt", () => {
  it("signs an RS256 JWT for the analytics read-only scope that verifies with the public key", async () => {
    const jwt = await signServiceAccountJwt(account, ANALYTICS_READONLY_SCOPE, 1_800_000_000);
    const [header, claims, signature] = jwt.split(".");
    expect(decodeJwtPart(header)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(decodeJwtPart(claims)).toEqual({
      iss: account.email,
      scope: "https://www.googleapis.com/auth/analytics.readonly",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_800_000_000,
      exp: 1_800_003_600,
    });
    const sig = base64urlToBytes(signature);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, sig, new TextEncoder().encode(`${header}.${claims}`));
    expect(ok).toBe(true);
  });

  it("throws a permanent GoogleApiError for a malformed key", async () => {
    const err = await signServiceAccountJwt({ email: "x@y", key: "not a key" }, ANALYTICS_READONLY_SCOPE).catch((e) => e);
    expect(err).toBeInstanceOf(GoogleApiError);
    expect(err.status).toBe(0);
    expect(err.permanent).toBe(true);
  });
});

describe("getAccessToken", () => {
  it("exchanges the JWT for an access token", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ access_token: "ya29.token" }));
    expect(await getAccessToken(account, ANALYTICS_READONLY_SCOPE)).toBe("ya29.token");
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("https://oauth2.googleapis.com/token");
    expect(String((init as RequestInit).body)).toContain("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer");
  });

  it("turns a rejected key into a readable, permanent error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ error: "invalid_grant", error_description: "Invalid JWT Signature." }, { status: 400 })
    );
    const err = await getAccessToken(account, ANALYTICS_READONLY_SCOPE).catch((e) => e);
    expect(err).toBeInstanceOf(GoogleApiError);
    expect(err.permanent).toBe(true);
    expect(err.readableReason).toContain(account.email);
    expect(err.message).toContain("Invalid JWT Signature");
  });
});

describe("GoogleApiError.permanent", () => {
  it("is true for settings problems and false for ones that may pass", () => {
    expect(new GoogleApiError(403, "x").permanent).toBe(true);
    expect(new GoogleApiError(404, "x").permanent).toBe(true);
    expect(new GoogleApiError(429, "x").permanent).toBe(false);
    expect(new GoogleApiError(503, "x").permanent).toBe(false);
  });
});
