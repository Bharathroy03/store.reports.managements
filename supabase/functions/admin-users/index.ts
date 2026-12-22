import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const ALL_PAGES = [
  "forms",
  "form-builder",
  "tasks",
  "reports",
  "report-format",
  "create-report",
  "users",
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function normalizeRole(input: unknown): string {
  const val = String(input || "").trim().toLowerCase();
  if (val === "admin" || val === "asm" || val === "store_manager") return val;
  return "store_manager";
}

function sanitizePages(input: unknown, role: string): string[] {
  if (role === "admin") return [...ALL_PAGES];
  if (!Array.isArray(input)) return ["forms", "tasks", "reports", "create-report"];
  return input
    .filter((p): p is string => typeof p === "string" && ALL_PAGES.includes(p))
    .filter((v, i, a) => a.indexOf(v) === i);
}

function makeInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "TM";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) {
      return json({ error: "Server configuration missing" }, 500);
    }

    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) {
      return json({ error: "Unauthorized" }, 401);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Verify caller identity & admin role
    const { data: userData, error: userErr } = await admin.auth.getUser(token);
    if (userErr || !userData?.user) {
      return json({ error: "Unauthorized" }, 401);
    }

    const callerId = userData.user.id;
    const { data: callerProfile, error: profErr } = await admin
      .from("profiles")
      .select("role")
      .eq("id", callerId)
      .single();

    if (profErr || !callerProfile || callerProfile.role !== "admin") {
      return json({ error: "Admin access required" }, 403);
    }

    const body = await req.json();
    const action = String(body?.action || "");

    // --- CREATE USER ---
    if (action === "create") {
      const name = String(body?.name || "").trim();
      const email = String(body?.email || "").trim().toLowerCase();
      const password = String(body?.password || "");
      const role = normalizeRole(body?.role);
      const allowedPages = sanitizePages(body?.allowed_pages, role);

      if (name.length < 2 || name.length > 80) {
        return json({ error: "Name must be between 2 and 80 characters." }, 400);
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        return json({ error: "Please enter a valid email address." }, 400);
      }
      if (password.length < 8 || password.length > 128) {
        return json({ error: "Password must be at least 8 characters." }, 400);
      }

      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { name },
      });
      if (createErr || !created?.user) {
        const msg = createErr?.message?.toLowerCase().includes("already")
          ? "An account with this email already exists."
          : "Could not create user.";
        return json({ error: msg }, 400);
      }

      const profileRow = {
        id: created.user.id,
        name,
        email,
        role,
        initials: makeInitials(name),
        allowed_pages: allowedPages,
      };

      const { error: upsertErr } = await admin.from("profiles").upsert(profileRow);
      if (upsertErr) {
        await admin.auth.admin.deleteUser(created.user.id);
        return json({ error: "Could not save user profile." }, 500);
      }

      return json({ user: profileRow }, 201);
    }

    // --- UPDATE USER ---
    if (action === "update") {
      const id = String(body?.id || "").trim();
      if (!id) return json({ error: "User ID is required." }, 400);

      const updates: Record<string, unknown> = {};
      const authUpdates: Record<string, unknown> = {};

      if (typeof body?.name === "string") {
        const name = body.name.trim();
        if (name.length < 2 || name.length > 80) {
          return json({ error: "Name must be between 2 and 80 characters." }, 400);
        }
        updates.name = name;
        updates.initials = makeInitials(name);
        authUpdates.user_metadata = { name };
      }

      if (typeof body?.email === "string" && body.email.trim()) {
        const email = body.email.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
          return json({ error: "Please enter a valid email address." }, 400);
        }
        updates.email = email;
        authUpdates.email = email;
        authUpdates.email_confirm = true;
      }

      if (typeof body?.password === "string" && body.password.length > 0) {
        if (body.password.length < 8 || body.password.length > 128) {
          return json({ error: "New password must be at least 8 characters." }, 400);
        }
        authUpdates.password = body.password;
      }

      let nextRole: string | undefined;
      if (body?.role === "admin" || body?.role === "member") {
        if (id === callerId && body.role !== "admin") {
          return json({ error: "You cannot demote your own admin account." }, 400);
        }
        nextRole = body.role;
        updates.role = nextRole;
      }

      if (body?.allowed_pages !== undefined || nextRole === "admin") {
        const effectiveRole = nextRole || (body?.role === "admin" ? "admin" : "member");
        updates.allowed_pages = sanitizePages(body?.allowed_pages, effectiveRole);
      }

      if (Object.keys(authUpdates).length > 0) {
        const { error: authUpdErr } = await admin.auth.admin.updateUserById(id, authUpdates);
        if (authUpdErr) {
          return json({ error: "Could not update user credentials." }, 400);
        }
      }

      if (Object.keys(updates).length > 0) {
        const { data: updated, error: profUpdErr } = await admin
          .from("profiles")
          .update(updates)
          .eq("id", id)
          .select("id, name, email, role, initials, allowed_pages")
          .single();

        if (profUpdErr) {
          return json({ error: "Could not update user profile." }, 400);
        }
        return json({ user: updated }, 200);
      }

      return json({ ok: true }, 200);
    }

    // --- DELETE USER ---
    if (action === "delete") {
      const id = String(body?.id || "").trim();
      if (!id) return json({ error: "User ID is required." }, 400);
      if (id === callerId) {
        return json({ error: "You cannot delete your own account." }, 400);
      }

      const { error: delErr } = await admin.auth.admin.deleteUser(id);
      if (delErr) {
        return json({ error: "Could not delete user." }, 400);
      }
      return json({ ok: true }, 200);
    }

    return json({ error: "Invalid action." }, 400);
  } catch {
    return json({ error: "Unable to process request." }, 500);
  }
});
