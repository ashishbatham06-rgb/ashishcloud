import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";

export const API_BASE = "https://ashishcloud.lovable.app";
const SESSION_KEY = "ashish-cloud-session-v1";

async function nonce() {
  return Crypto.randomUUID();
}

async function readSavedSession() {
  const raw = await SecureStore.getItemAsync(SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    await SecureStore.deleteItemAsync(SESSION_KEY);
    return null;
  }
}

async function storeSession(session) {
  await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session));
}

async function authRequest(body, accessToken) {
  const headers = {
    "Content-Type": "application/json",
    "X-Request-Nonce": await nonce(),
  };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const response = await fetch(`${API_BASE}/api/mobile/auth`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload?.error || "Authentication failed.");
  return payload;
}

export async function signIn(email, password) {
  const result = await authRequest({ action: "login", email: email.trim(), password });
  await storeSession(result.session);
  return result.session;
}

export async function restoreSession() {
  const previous = await readSavedSession();
  if (!previous?.refresh_token) return null;
  if (Number(previous.expires_at) > Math.floor(Date.now() / 1000) + 90) return previous;
  try {
    const result = await authRequest({ action: "refresh", refreshToken: previous.refresh_token });
    await storeSession(result.session);
    return result.session;
  } catch {
    await SecureStore.deleteItemAsync(SESSION_KEY);
    return null;
  }
}

export async function signOut() {
  const session = await readSavedSession();
  try {
    if (session?.refresh_token) {
      await authRequest(
        { action: "logout", refreshToken: session.refresh_token },
        session.access_token,
      );
    }
  } finally {
    await SecureStore.deleteItemAsync(SESSION_KEY);
  }
}

async function token() {
  const session = await restoreSession();
  if (!session?.access_token) throw new Error("Please sign in again.");
  return session.access_token;
}

async function dataRequest(body) {
  const accessToken = await token();
  const response = await fetch(`${API_BASE}/api/mobile/data`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "X-Request-Nonce": await nonce(),
    },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error || "Request failed.");
  return result;
}

export async function listFiles(folder) {
  return dataRequest({ action: "files", ...(folder ? { folder } : {}) });
}

export async function listFolders() {
  return dataRequest({ action: "folders" });
}

export async function getProfile() {
  return dataRequest({ action: "profile" });
}

export async function fileUrl(id, download = false) {
  const res = await fetch(`${API_BASE}/api/mobile/file-url`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await token()}`,
      "Content-Type": "application/json",
      "X-Request-Nonce": await nonce(),
    },
    body: JSON.stringify({ id, download }),
  });
  if (!res.ok) throw new Error(await res.text());
  return (await res.json()).url;
}

export async function uploadUri({ uri, name, mime, folder = "/" }) {
  const form = new FormData();
  form.append("file", { uri, name, type: mime || "application/octet-stream" });
  form.append("quality", "original");
  form.append("folder", folder);
  const res = await fetch(`${API_BASE}/api/upload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await token()}`, "X-Request-Nonce": await nonce() },
    body: form,
  });
  if (!res.ok) throw new Error((await res.text()) || `Upload failed (${res.status})`);
  return res.json();
}

export function fmtBytes(n = 0) {
  if (n < 1024) return `${n} B`;
  const u = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}
