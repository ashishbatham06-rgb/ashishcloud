import { createMiddleware } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";

export const requireGatewayAuth = createMiddleware({ type: "function" }).server(async ({ next }) => {
  const request = getRequest();
  if (!request) throw new Response("Unauthorized", { status: 401 });
  const { resolveGatewayIdentity, clearSessionCookie } = await import("@/lib/auth-session.server");
  const identity = await resolveGatewayIdentity(request);
  if (identity?.setCookie) setResponseHeader("Set-Cookie", identity.setCookie);
  if (!identity || identity.clearCookie) {
    if (identity?.clearCookie) setResponseHeader("Set-Cookie", clearSessionCookie());
    throw new Response("Unauthorized", { status: 401 });
  }
  return next({
    context: {
      userId: identity.userId,
      claims: { sub: identity.userId, email: identity.email },
    },
  });
});