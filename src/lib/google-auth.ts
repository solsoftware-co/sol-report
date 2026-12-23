// Service-account auth for Google APIs: a self-signed RS256 JWT exchanged for
// an access token (Google's "two-legged OAuth"). google-auth-library, which
// the old notification service used, needs Node APIs Workers don't have, so
// the JWT is signed with WebCrypto. Ported from sol-integrate's
// src/lib/google-sheets.ts; only the scope and the error type differ.

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const FETCH_TIMEOUT_MS = 10_000;

export const ANALYTICS_READONLY_SCOPE = "https://www.googleapis.com/auth/analytics.readonly";

/** A site's Google service account, as sol-api returns it (?include=googleServiceAccount). */
export interface GoogleServiceAccount {
  email: string;
  /** A PEM private key, or a whole JSON key file (how older credentials were stored). */
  key: string;
}

/** A failed Google call, with a reason fit for logs and (later) the client. Never holds credentials. */
export class GoogleApiError extends Error {
  constructor(
    /** Google's HTTP status, or 0 for a problem found before any request (e.g. a malformed key). */
    public readonly status: number,
    public readonly readableReason: string,
    message?: string
  ) {
    super(message ?? `Google API ${status}: ${readableReason}`);
    this.name = "GoogleApiError";
  }

  /**
   * A 4xx other than 429 is a settings problem (no access, wrong property, a
   * revoked key): retrying won't change the answer. So is a key we couldn't
   * even sign with.
   */
  get permanent(): boolean {
    if (this.status === 0) return true;
    return this.status >= 400 && this.status < 500 && this.status !== 429;
  }
}

/** The PEM from either a bare PEM or a whole JSON key file, with escaped newlines restored. */
export function privateKeyPem(key: string): string {
  let pem = key.trim();
  if (pem.startsWith("{")) {
    try {
      pem = String((JSON.parse(pem) as { private_key?: unknown }).private_key ?? "");
    } catch {
      pem = "";
    }
  }
  return pem.replace(/\\n/g, "\n").trim();
}

const MALFORMED_KEY = "The Google service account's private key is malformed";

async function importPrivateKey(key: string): Promise<CryptoKey> {
  const base64 = privateKeyPem(key)
    .replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  try {
    const der = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    return await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  } catch (err) {
    throw new GoogleApiError(0, MALFORMED_KEY, `Couldn't import the service account key: ${(err as Error).message}`);
  }
}

function base64url(input: string | ArrayBuffer): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function signServiceAccountJwt(
  account: GoogleServiceAccount,
  scope: string,
  nowSeconds = Math.floor(Date.now() / 1000)
): Promise<string> {
  const privateKey = await importPrivateKey(account.key);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(JSON.stringify({ iss: account.email, scope, aud: TOKEN_URL, iat: nowSeconds, exp: nowSeconds + 3600 }));
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(`${header}.${claims}`));
  return `${header}.${claims}.${base64url(signature)}`;
}

export async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = FETCH_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

/** An access token for `scope`. Valid for an hour: get one per use, never store it. */
export async function getAccessToken(account: GoogleServiceAccount, scope: string): Promise<string> {
  const assertion = await signServiceAccountJwt(account, scope);
  const response = await fetchWithTimeout(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });

  // OAuth errors are { error, error_description }, e.g. invalid_grant /
  // "Invalid JWT Signature." for a revoked or mismatched key.
  const body = (await response.json().catch(() => null)) as
    | { access_token?: string; error?: string; error_description?: string }
    | null;
  if (!response.ok || !body?.access_token) {
    const technical = [body?.error, body?.error_description].filter(Boolean).join(": ") || `HTTP ${response.status}`;
    const readable =
      response.status >= 400 && response.status < 500
        ? `Google rejected the service account ${account.email}: check its key is current and the account still exists`
        : "Google's sign-in service didn't respond properly";
    throw new GoogleApiError(response.status, readable, `Google token exchange ${response.status}: ${technical}`);
  }
  return body.access_token;
}
