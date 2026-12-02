import { expect, test } from "bun:test";

process.env["BFF_SESSION_SECRET"] = "unit-test-session-secret-not-for-production";
const { createSessionCookie, isSameOriginRequest, isValidRequestNonce } = await import("../src/lib/auth-session.server");

test("web session cookie is encrypted and protected from browser scripts", async () => {
  const tokens = {
    access_token: "test-access-token-value",
    refresh_token: "test-refresh-token-value",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: "11111111-1111-1111-1111-111111111111", email: "test@example.invalid" },
  };
  const cookie = await createSessionCookie(tokens);
  expect(cookie).toContain("__Host-ashish-session=");
  expect(cookie).toContain("; Path=/;");
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("Secure");
  expect(cookie).toContain("SameSite=Strict");
  expect(cookie).not.toContain(tokens.access_token);
  expect(cookie).not.toContain(tokens.refresh_token);
});

test("only same-origin requests pass the CSRF origin check", () => {
  expect(isSameOriginRequest(new Request("https://ashishcloud.example/api/auth", { headers: { origin: "https://ashishcloud.example" } }))).toBe(true);
  expect(isSameOriginRequest(new Request("https://ashishcloud.example/api/auth", { headers: { origin: "https://attacker.example" } }))).toBe(false);
  expect(isSameOriginRequest(new Request("https://ashishcloud.example/api/auth"))).toBe(false);
});

test("one-use request nonces accept strong values and reject short values", () => {
  expect(isValidRequestNonce("123e4567-e89b-12d3-a456-426614174000")).toBe(true);
  expect(isValidRequestNonce("short")).toBe(false);
  expect(isValidRequestNonce("x".repeat(129))).toBe(false);
});