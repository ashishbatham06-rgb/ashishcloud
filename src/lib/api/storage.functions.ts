import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireGatewayAuth } from "@/lib/gateway-auth.functions";

const MAX_FILE_BYTES = 1024 * 1024 * 1024; // 1 GB

// Block obvious executable/script types for security.
const BLOCKED_MIME = new Set([
  "application/x-msdownload", "application/x-msdos-program", "application/x-ms-installer",
  "application/x-sh", "application/x-bat", "application/x-msi",
]);
const BLOCKED_EXT = /\.(exe|bat|cmd|com|msi|scr|ps1|sh|jar|app|dmg|deb|rpm)$/i;

async function assertActiveProfile(userId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin
    .from("profiles")
    .select("storage_quota_bytes, storage_used_bytes, disabled")
    .eq("id", userId)
    .single();
  if (!data) throw new Error("Profile not found.");
  if (data.disabled) throw new Error("Account disabled.");
  return data;
}

async function bumpBilling(field: "class_a_ops" | "class_b_ops", by = 1) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin.from("billing_state").select(field).eq("id", 1).single();
  const current = Number((data as Record<string, unknown> | null)?.[field] ?? 0);
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  patch[field] = current + by;
  await supabaseAdmin.from("billing_state").update(patch as never).eq("id", 1);
}

export const presignUpload = createServerFn({ method: "POST" })
  .middleware([requireGatewayAuth])
  .inputValidator((d: { name: string; size: number; mime: string; quality?: string }) =>
    z.object({
      name: z.string().min(1).max(255),
      size: z.number().int().positive().max(MAX_FILE_BYTES),
      mime: z.string().min(1).max(127),
      quality: z.enum(["original", "high", "medium"]).default("original"),
    }).parse(d),
  )
  .handler(async () => {
    throw new Error("Direct-to-storage uploads are disabled. Upload through the Ashish Cloud gateway.");
  });

export const confirmUpload = createServerFn({ method: "POST" })
  .middleware([requireGatewayAuth])
  .inputValidator((d: { key: string; name: string; size: number; mime: string; quality?: string; folder?: string }) =>
    z.object({
      key: z.string().min(1),
      name: z.string().min(1).max(255),
      size: z.number().int().positive().max(MAX_FILE_BYTES),
      mime: z.string().min(1).max(127),
      quality: z.enum(["original", "high", "medium"]).default("original"),
      folder: z.string().default("/"),
    }).parse(d),
  )
  .handler(async () => {
    throw new Error("Direct upload confirmation is disabled. Upload through the Ashish Cloud gateway.");
  });

export const listFiles = createServerFn({ method: "GET" })
  .middleware([requireGatewayAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("files")
      .select("*")
      .eq("owner_id", context.userId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const listFolders = createServerFn({ method: "GET" })
  .middleware([requireGatewayAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("folders")
      .select("id, name, created_at")
      .eq("owner_id", context.userId)
      .order("name", { ascending: true });
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const createFolder = createServerFn({ method: "POST" })
  .middleware([requireGatewayAuth])
  .inputValidator((d: { name: string }) =>
    z.object({
      name: z.string().trim().min(1).max(60).regex(/^[a-zA-Z0-9 _\-]+$/, "Only letters, numbers, space, _ and - allowed"),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { logAudit } = await import("@/lib/audit.server");
    const { data: row, error } = await supabaseAdmin
      .from("folders")
      .insert({ owner_id: context.userId, name: data.name })
      .select("id, name, created_at")
      .single();
    if (error) {
      if (error.code === "23505") throw new Error("Folder already exists.");
      throw new Error(error.message);
    }
    await logAudit({ actorId: context.userId, action: "folder.create", target: row.id, meta: { name: data.name } });
    return row;
  });

export const deleteFolder = createServerFn({ method: "POST" })
  .middleware([requireGatewayAuth])
  .inputValidator((d: { name: string; moveTo?: string }) =>
    z.object({
      name: z.string().min(1).max(60),
      moveTo: z.string().min(1).max(60).optional(),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { logAudit } = await import("@/lib/audit.server");
    const target = data.moveTo ?? "/";
    await supabaseAdmin
      .from("files")
      .update({ folder: target })
      .eq("owner_id", context.userId)
      .eq("folder", data.name);
    await supabaseAdmin
      .from("folders")
      .delete()
      .eq("owner_id", context.userId)
      .eq("name", data.name);
    await logAudit({ actorId: context.userId, action: "folder.delete", meta: { name: data.name, moveTo: target } });
    return { ok: true };
  });

export const moveFiles = createServerFn({ method: "POST" })
  .middleware([requireGatewayAuth])
  .inputValidator((d: { fileIds: string[]; folder: string }) =>
    z.object({
      fileIds: z.array(z.string().uuid()).min(1).max(500),
      folder: z.string().min(1).max(60),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { logAudit } = await import("@/lib/audit.server");
    if (data.folder !== "/") {
      const { data: f } = await supabaseAdmin
        .from("folders")
        .select("id")
        .eq("owner_id", context.userId)
        .eq("name", data.folder)
        .maybeSingle();
      if (!f) throw new Error("Folder not found.");
    }
    const { error } = await supabaseAdmin
      .from("files")
      .update({ folder: data.folder })
      .in("id", data.fileIds)
      .eq("owner_id", context.userId);
    if (error) throw new Error(error.message);
    await logAudit({ actorId: context.userId, action: "file.move", meta: { count: data.fileIds.length, folder: data.folder } });
    return { ok: true };
  });

export const presignView = createServerFn({ method: "POST" })
  .middleware([requireGatewayAuth])
  .inputValidator((d: { fileId: string }) => z.object({ fileId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { signGatewayToken } = await import("@/lib/crypto.server");
    const { data: file } = await supabaseAdmin.from("files").select("*").eq("id", data.fileId).single();
    if (!file) throw new Error("File not found.");
    const { data: roles } = await supabaseAdmin.from("user_roles").select("role").eq("user_id", context.userId);
    const isAdmin = roles?.some((r) => r.role === "admin");
    if (file.owner_id !== context.userId && !isAdmin) throw new Error("Not allowed.");
    // inline view (no attachment disposition)
    const url = `/api/gw/file/${signGatewayToken(file.id, false)}`;
    await bumpBilling("class_b_ops", 1);
    return { url, mime: file.mime, name: file.name };
  });

export const presignDownload = createServerFn({ method: "POST" })
  .middleware([requireGatewayAuth])
  .inputValidator((d: { fileId: string }) => z.object({ fileId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { signGatewayToken } = await import("@/lib/crypto.server");
    const { logAudit } = await import("@/lib/audit.server");
    const { data: file } = await supabaseAdmin.from("files").select("*").eq("id", data.fileId).single();
    if (!file) throw new Error("File not found.");
    const { data: roles } = await supabaseAdmin.from("user_roles").select("role").eq("user_id", context.userId);
    const isAdmin = roles?.some((r) => r.role === "admin");
    if (file.owner_id !== context.userId && !isAdmin) throw new Error("Not allowed.");
    const url = `/api/gw/file/${signGatewayToken(file.id, true)}`;
    await bumpBilling("class_b_ops", 1);
    await logAudit({ actorId: context.userId, action: "file.download", target: file.id });
    return { url };
  });

export const softDeleteFile = createServerFn({ method: "POST" })
  .middleware([requireGatewayAuth])
  .inputValidator((d: { fileId: string }) => z.object({ fileId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { deleteObject } = await import("@/lib/r2.server");
    const { logAudit } = await import("@/lib/audit.server");
    const { data: file } = await supabaseAdmin.from("files").select("*").eq("id", data.fileId).single();
    if (!file) throw new Error("File not found.");
    const { data: roles } = await supabaseAdmin.from("user_roles").select("role").eq("user_id", context.userId);
    const isAdmin = roles?.some((r) => r.role === "admin");
    if (file.owner_id !== context.userId && !isAdmin) throw new Error("Not allowed.");
    await supabaseAdmin.from("files").update({ deleted_at: new Date().toISOString() }).eq("id", file.id);
    // Permanently remove from R2 and update quota
    await deleteObject(file.r2_key).catch(() => null);
    const { data: prof } = await supabaseAdmin.from("profiles").select("storage_used_bytes").eq("id", file.owner_id).single();
    if (prof) {
      await supabaseAdmin
        .from("profiles")
        .update({ storage_used_bytes: Math.max(0, prof.storage_used_bytes - file.size_bytes) })
        .eq("id", file.owner_id);
    }
    await logAudit({ actorId: context.userId, action: "file.delete", target: file.id });
    return { ok: true };
  });

export const createShareLink = createServerFn({ method: "POST" })
  .middleware([requireGatewayAuth])
  .inputValidator((d: { fileId: string; password?: string; expiresInHours?: number; maxDownloads?: number }) =>
    z.object({
      fileId: z.string().uuid(),
      password: z.string().min(4).max(64).optional(),
      expiresInHours: z.number().int().min(1).max(24 * 30).optional(),
      maxDownloads: z.number().int().min(1).max(10000).optional(),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { generateToken, sha256, hashSecret } = await import("@/lib/crypto.server");
    const { logAudit, durableRateLimit } = await import("@/lib/audit.server");
    if (!await durableRateLimit(`share:${context.userId}`, 20, 60)) throw new Error("Too many share links. Try again in a minute.");
    const { data: file } = await supabaseAdmin.from("files").select("id, owner_id").eq("id", data.fileId).single();
    if (!file || file.owner_id !== context.userId) throw new Error("Not allowed.");
    const token = generateToken(24);
    const token_hash = sha256(token);
    const password_hash = data.password ? await hashSecret(data.password) : null;
    const expires_at = data.expiresInHours ? new Date(Date.now() + data.expiresInHours * 3600 * 1000).toISOString() : null;
    const { error } = await supabaseAdmin.from("share_links").insert({
      file_id: file.id,
      created_by: context.userId,
      token_hash,
      password_hash,
      expires_at,
      max_downloads: data.maxDownloads ?? null,
    });
    if (error) throw new Error(error.message);
    await logAudit({ actorId: context.userId, action: "share.create", target: file.id });
    return { token };
  });

export const listShareLinks = createServerFn({ method: "POST" })
  .middleware([requireGatewayAuth])
  .inputValidator((d: { fileId: string }) => z.object({ fileId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows } = await supabaseAdmin
      .from("share_links")
      .select("id, expires_at, max_downloads, downloads, revoked, created_at, password_hash")
      .eq("file_id", data.fileId)
      .eq("created_by", context.userId)
      .order("created_at", { ascending: false });
    return (rows ?? []).map((r) => ({ ...r, has_password: !!r.password_hash, password_hash: undefined }));
  });

export const revokeShareLink = createServerFn({ method: "POST" })
  .middleware([requireGatewayAuth])
  .inputValidator((d: { linkId: string }) => z.object({ linkId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("share_links").update({ revoked: true }).eq("id", data.linkId).eq("created_by", context.userId);
    return { ok: true };
  });
