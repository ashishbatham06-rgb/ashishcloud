// Server-only crypto helpers for tokens and OTPs.
import { createHash, randomBytes } from "crypto";
import bcrypt from "bcryptjs";

export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function generateOtpCode(): string {
  // 6-digit numeric
  const n = randomBytes(3).readUIntBE(0, 3) % 1000000;
  return n.toString().padStart(6, "0");
}

export async function hashSecret(secret: string): Promise<string> {
  return bcrypt.hash(secret, 10);
}

export async function compareSecret(secret: string, hash: string): Promise<boolean> {
  return bcrypt.compare(secret, hash);
}

// ---- Gateway capability tokens (AES-GCM encrypted, short-lived) ----
import { createHmac, timingSafeEqual } from "crypto";

function gwSecret(): string {
  const base = process.env["GATEWAY_SIGNING_SECRET"] || process.env["R2_SECRET_ACCESS_KEY"] || process.env["SUPABASE_SERVICE_ROLE_KEY"];
  if (!base) throw new Error("Gateway signing secret unavailable");
  return createHash("sha256").update("ashish-gw-v1:" + base).digest("hex");
}

export type GwClaims = { f: string; d: 0 | 1; e: number; n: string };

const gatewayAad = new TextEncoder().encode("ashish-cloud-file-gateway-v2");

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

async function gatewayEncryptionKey(): Promise<CryptoKey> {
  const secret = process.env["GATEWAY_ENCRYPTION_SECRET"];
  if (!secret || secret.length < 32) throw new Error("Gateway encryption secret unavailable");
  const material = new TextEncoder().encode(`ashish-file-token-v2:${secret}`);
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(material));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function signGatewayToken(fileId: string, download: boolean, ttlSec = 600): Promise<string> {
  const claims: GwClaims = { f: fileId, d: download ? 1 : 0, e: Math.floor(Date.now() / 1000) + ttlSec, n: randomBytes(8).toString("base64url") };
  const ivBuffer = new ArrayBuffer(12);
  const iv = new Uint8Array(ivBuffer);
  crypto.getRandomValues(iv);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: ivBuffer, additionalData: toArrayBuffer(gatewayAad) },
    await gatewayEncryptionKey(),
    toArrayBuffer(new TextEncoder().encode(JSON.stringify(claims))),
  );
  return `v2.${Buffer.from(iv).toString("base64url")}.${Buffer.from(ciphertext).toString("base64url")}`;
}

export async function verifyGatewayToken(token: string): Promise<GwClaims | null> {
  if (token.length > 2048) return null;
  if (token.startsWith("v2.")) return verifyEncryptedGatewayToken(token);
  return verifyLegacyGatewayToken(token);
}

async function verifyEncryptedGatewayToken(token: string): Promise<GwClaims | null> {
  const [version, ivText, ciphertextText, extra] = token.split(".");
  if (version !== "v2" || !ivText || !ciphertextText || extra) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(ivText) || !/^[A-Za-z0-9_-]+$/.test(ciphertextText)) return null;
  const iv = Buffer.from(ivText, "base64url");
  const ciphertext = Buffer.from(ciphertextText, "base64url");
  if (iv.length !== 12 || !ciphertext.length) return null;
  try {
    const clear = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv), additionalData: toArrayBuffer(gatewayAad) },
      await gatewayEncryptionKey(),
      toArrayBuffer(ciphertext),
    );
    const claims = JSON.parse(new TextDecoder().decode(clear)) as Partial<GwClaims>;
    const now = Date.now() / 1000;
    if (!isValidGatewayClaims(claims) || claims.e < now || claims.e > now + 900) return null;
    return claims as GwClaims;
  } catch {
    return null;
  }
}

function verifyLegacyGatewayToken(token: string): GwClaims | null {
  const [body, sig] = token.split(".");
  if (!body || !sig || token.length > 512) return null;
  const expected = createHmac("sha256", gwSecret()).update(body).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(body, "base64url").toString()) as Partial<GwClaims>;
    const now = Date.now() / 1000;
    if (!isValidGatewayClaims(claims) || claims.e < now || claims.e > now + 900) return null;
    return claims as GwClaims;
  } catch { return null; }
}

function isValidGatewayClaims(claims: Partial<GwClaims>): claims is GwClaims {
  return typeof claims.f === "string" && claims.f.length <= 128 &&
    (claims.d === 0 || claims.d === 1) && typeof claims.e === "number" &&
    Number.isFinite(claims.e) && typeof claims.n === "string" && claims.n.length <= 128;
}
