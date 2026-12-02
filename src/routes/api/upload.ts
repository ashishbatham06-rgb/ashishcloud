import { createFileRoute } from "@tanstack/react-router";

const MAX_FILE_BYTES = 1024 * 1024 * 1024;

function withSessionCookie(response: Response, cookie?: string) {
  if (!cookie) return response;
  const headers = new Headers(response.headers);
  headers.set("set-cookie", cookie);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export const Route = createFileRoute("/api/upload")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { makeKey, putObject, deleteObject, isR2Configured } = await import("@/lib/r2.server");
        const { logAudit, durableRateLimit } = await import("@/lib/audit.server");
        const {
          clearSessionCookie,
          consumeRequestNonce,
          isSameOriginRequest,
          resolveGatewayIdentity,
        } = await import("@/lib/auth-session.server");
        let sessionCookie: string | undefined;
        const reply = (response: Response) => withSessionCookie(response, sessionCookie);

        try {
          if (!isR2Configured()) return reply(new Response("Storage is not configured yet.", { status: 503 }));

          const origin = request.headers.get("origin");
          const nativeOrigins = new Set(["capacitor://localhost", "https://localhost"]);
          if ((origin && !isSameOriginRequest(request) && !nativeOrigins.has(origin)) ||
              (!origin && request.headers.get("cookie"))) {
            return reply(new Response("Forbidden origin", { status: 403 }));
          }

          const ip = request.headers.get("cf-connecting-ip") || "unknown";
          if (!await durableRateLimit(`upload-ip:${ip}`, 90, 60)) return reply(new Response("Too many uploads. Slow down and try again in a minute.", { status: 429 }));
          if (!await consumeRequestNonce(request, "upload")) return reply(new Response("Request expired or already used. Please retry.", { status: 409 }));
          const identity = await resolveGatewayIdentity(request, true);
          if (!identity || identity.clearCookie) {
            if (identity?.clearCookie) sessionCookie = clearSessionCookie();
            return reply(new Response("Unauthorized", { status: 401 }));
          }
          sessionCookie = identity.setCookie;
          const userId = identity.userId;
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

          if (!await durableRateLimit(`upload:${userId}`, 60, 60)) return reply(new Response("Too many uploads. Slow down and try again in a minute.", { status: 429 }));

          const ua = request.headers.get("user-agent") || null;

          const form = await request.formData();
          const file = form.get("file");
          const quality = String(form.get("quality") || "original");
          const folder = String(form.get("folder") || "/").trim() || "/";
          if (!(file instanceof File)) return reply(new Response("Missing file.", { status: 400 }));
          if (!file.size || file.size > MAX_FILE_BYTES) return reply(new Response("Invalid file size.", { status: 400 }));
          if (/\.(exe|bat|cmd|com|msi|scr|ps1|sh|jar|app|dmg|deb|rpm)$/i.test(file.name)) return reply(new Response("File type not allowed.", { status: 415 }));
          if (!["original", "high", "medium"].includes(quality)) return reply(new Response("Invalid quality.", { status: 400 }));
          if (folder !== "/" && !/^[a-zA-Z0-9 _\-]{1,60}$/.test(folder)) return reply(new Response("Invalid folder.", { status: 400 }));

          if (folder !== "/") {
            const { data: f } = await supabaseAdmin.from("folders").select("id").eq("owner_id", userId).eq("name", folder).maybeSingle();
            if (!f) return reply(new Response("Folder not found.", { status: 404 }));
          }

          const { data: prof } = await supabaseAdmin
            .from("profiles")
            .select("storage_quota_bytes, storage_used_bytes, disabled")
            .eq("id", userId)
            .single();
          if (!prof) return reply(new Response("Profile not found.", { status: 404 }));
          if (prof.disabled) return reply(new Response("Account disabled.", { status: 403 }));
          if (prof.storage_used_bytes + file.size > prof.storage_quota_bytes) return reply(new Response("Quota exceeded.", { status: 413 }));

          const key = makeKey(userId, file.name);
          const mime = file.type || "application/octet-stream";
          await putObject(key, new Uint8Array(await file.arrayBuffer()), mime);

          const { data: bs } = await supabaseAdmin.from("billing_state").select("class_a_ops").eq("id", 1).single();
          const currentOps = Number((bs as Record<string, unknown> | null)?.class_a_ops ?? 0);
          await supabaseAdmin.from("billing_state").update({ class_a_ops: currentOps + 1, updated_at: new Date().toISOString() } as never).eq("id", 1);

          const { data: saved, error } = await supabaseAdmin
            .from("files")
            .insert({ owner_id: userId, r2_key: key, name: file.name, size_bytes: file.size, mime, quality, folder })
            .select("*")
            .single();
          if (error) {
            console.error("[upload] db insert failed", error);
            await deleteObject(key).catch(() => null);
            return reply(new Response("Could not save file. Please try again.", { status: 500 }));
          }

          await supabaseAdmin.from("profiles").update({ storage_used_bytes: prof.storage_used_bytes + file.size }).eq("id", userId);
          await logAudit({ actorId: userId, action: "file.upload", target: saved.id, meta: { size: file.size, name: file.name, folder }, ip, ua: ua ?? undefined });
          return reply(Response.json(saved, { headers: { "cache-control": "no-store" } }));
        } catch (error) {
          if (error instanceof Response) return error;
          console.error("[upload] internal error", error);
          return reply(new Response("Upload failed. Please try again.", { status: 500 }));
        }
      },
    },
  },
});
