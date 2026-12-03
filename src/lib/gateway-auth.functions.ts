import { createMiddleware } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";

function unauthorized(): Error & { statusCode: number } {
  return Object.assign(new Error("Unauthorized"), { statusCode: 401 });
}

export const requireGatewayAuth = createMiddleware({ type: "function" }).server(async ({ next }) => {
  const request = getRequest();
  if (!request) throw unauthorized();
  const { createUserSupabase, resolveGatewayIdentity, clearSessionCookie } = await import("@/lib/auth-session.server");
  const identity = await resolveGatewayIdentity(request);
  if (identity?.setCookie) setResponseHeader("Set-Cookie", identity.setCookie);
  if (!identity || identity.clearCookie) {
    if (identity?.clearCookie) setResponseHeader("Set-Cookie", clearSessionCookie());
    throw unauthorized();
  }
  const supabase = await createUserSupabase(identity.accessToken);
  const { data: adminRole, error: roleError } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", identity.userId)
    .eq("role", "admin")
    .maybeSingle();
  return next({
    context: {
      userId: identity.userId,
      claims: { sub: identity.userId, email: identity.email },
      supabase,
      isAdmin: !roleError && !!adminRole,
    },
  });
});