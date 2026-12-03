import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

// Native app helper: returns a short-lived signed URL for one of the caller's own files.
const Body = z.object({ id: z.string().uuid(), download: z.boolean().optional() });

export const Route = createFileRoute("/api/mobile/file-url")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { isR2Configured } = await import("@/lib/r2.server");
        const { signGatewayToken } = await import("@/lib/crypto.server");
        const { consumeGatewayLimit, consumeRequestNonce, isSameOriginRequest, resolveGatewayIdentity } = await import("@/lib/auth-session.server");
        if (!isR2Configured()) return new Response("Storage not configured", { status: 503 });
        const origin = request.headers.get("origin");
        if ((origin && !isSameOriginRequest(request)) || !await consumeRequestNonce(request, "mobile-file-url")) {
          return new Response("Forbidden request", { status: 403 });
        }
        const identity = await resolveGatewayIdentity(request, true);
        if (!identity) return new Response("Unauthorized", { status: 401 });
        if (!await consumeGatewayLimit(`mobile-url:${identity.userId}`, 240, 60)) return new Response("Too many requests", { status: 429 });
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const parsed = Body.safeParse(await request.json().catch(() => null));
        if (!parsed.success) return new Response("Bad request", { status: 400 });
        const { data: f } = await supabaseAdmin
          .from("files")
          .select("r2_key, name, owner_id, deleted_at")
          .eq("id", parsed.data.id)
          .maybeSingle();
        if (!f || f.owner_id !== identity.userId || f.deleted_at) return new Response("Not found", { status: 404 });
        const url = new URL(`/api/gw/file/${await signGatewayToken(parsed.data.id, !!parsed.data.download, 900)}`, request.url).toString();
        return Response.json({ url });
      },
    },
  },
});
