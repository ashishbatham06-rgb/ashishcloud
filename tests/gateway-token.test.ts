import { test, expect } from "bun:test";
import { createHash, createHmac } from "crypto";
process.env["GATEWAY_ENCRYPTION_SECRET"] = "test-gateway-secret-not-for-production";
process.env["GATEWAY_SIGNING_SECRET"] = "legacy-test-secret";
const { signGatewayToken, verifyGatewayToken } = await import("../src/lib/crypto.server");
const id = "11111111-1111-1111-1111-111111111111";
test("encrypted file capability verifies without exposing its file id", async () => {
  const token = await signGatewayToken(id, true);
  expect(token).not.toContain(id);
  expect((await verifyGatewayToken(token))?.f).toBe(id);
});
test("tampered encrypted token rejected", async () => {
  const token = await signGatewayToken(id, false);
  const [version, iv, ciphertext = ""] = token.split(".");
  const changed = `${ciphertext.slice(0, -1)}${ciphertext.endsWith("A") ? "B" : "A"}`;
  expect(await verifyGatewayToken(`${version}.${iv}.${changed}`)).toBeNull();
});
test("expired encrypted token rejected", async () => {
  expect(await verifyGatewayToken(await signGatewayToken(id, false, -1))).toBeNull();
});
test("short-lived legacy links still verify during migration", async () => {
  const key = createHash("sha256").update("ashish-gw-v1:legacy-test-secret").digest("hex");
  const body = Buffer.from(JSON.stringify({ f: id, d: 1, e: Math.floor(Date.now() / 1000) + 60, n: "legacy" })).toString("base64url");
  const signature = createHmac("sha256", key).update(body).digest("base64url");
  expect((await verifyGatewayToken(`${body}.${signature}`))?.f).toBe(id);
});
