export type WebAuthAction = { action: "login"; email: string; password: string } | { action: "logout" | "refresh" };

export async function postWebAuth(action: WebAuthAction): Promise<Record<string, unknown>> {
  const response = await fetch("/api/auth", {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "content-type": "application/json",
      "x-request-nonce": crypto.randomUUID(),
    },
    body: JSON.stringify(action),
  });
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const message = typeof payload?.error === "string" ? payload.error : "The request could not be completed.";
    throw new Error(message);
  }
  return payload ?? {};
}