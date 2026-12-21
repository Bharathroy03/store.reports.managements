import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getInitials } from "@/lib/utils";

const ALL_PAGES = [
  "forms",
  "form-builder",
  "tasks",
  "reports",
  "report-format",
  "create-report",
  "users",
];

async function requireAdmin() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (!profile || profile.role !== "admin") {
    return { error: NextResponse.json({ error: "Admin access required" }, { status: 403 }) };
  }

  return { callerId: user.id, supabase };
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      {
        error:
          "SUPABASE_SERVICE_ROLE_KEY is not set in .env.local. Add your rotated secret key to enable instant admin user creation.",
      },
      { status: 503 }
    );
  }

  try {
    const body = await request.json();
    const fullName = String(body?.full_name || "").trim();
    const email = String(body?.email || "").trim().toLowerCase();
    const password = String(body?.password || "");
    const role = body?.role === "admin" ? "admin" : "member";

    if (fullName.length < 2 || fullName.length > 80) {
      return NextResponse.json({ error: "Full name must be 2–80 characters." }, { status: 400 });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
    }
    if (password.length < 8) {
      return NextResponse.json({ error: "Password must be at least 8 characters." }, { status: 400 });
    }

    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { name: fullName, full_name: fullName },
    });

    if (createErr || !created?.user) {
      const msg = createErr?.message?.toLowerCase().includes("already")
        ? "An account with this email already exists."
        : "Could not create user account.";
      return NextResponse.json({ error: msg }, { status: 400 });
    }

    const profileRow = {
      id: created.user.id,
      name: fullName,
      full_name: fullName,
      email,
      role,
      initials: getInitials(fullName),
      allowed_pages: role === "admin" ? ALL_PAGES : ["forms", "tasks", "reports"],
    };

    const { error: upsertErr } = await admin.from("profiles").upsert(profileRow);
    if (upsertErr) {
      await admin.auth.admin.deleteUser(created.user.id);
      return NextResponse.json({ error: "Could not save user profile." }, { status: 500 });
    }

    return NextResponse.json({ user: profileRow }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;

  try {
    const body = await request.json();
    const id = String(body?.id || "").trim();
    const role = body?.role === "admin" ? "admin" : "member";
    if (!id) return NextResponse.json({ error: "User ID required." }, { status: 400 });
    if (id === auth.callerId && role !== "admin") {
      return NextResponse.json({ error: "You cannot demote yourself." }, { status: 400 });
    }

    const admin = createAdminClient();
    const client = admin || auth.supabase;

    const { data, error } = await client
      .from("profiles")
      .update({
        role,
        allowed_pages: role === "admin" ? ALL_PAGES : ["forms", "tasks", "reports"],
      })
      .eq("id", id)
      .select("id, name, full_name, email, role, initials, created_at")
      .single();

    if (error) return NextResponse.json({ error: "Could not update role." }, { status: 400 });
    return NextResponse.json({ user: data });
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;

  try {
    const { searchParams } = new URL(request.url);
    const id = String(searchParams.get("id") || "").trim();
    if (!id) return NextResponse.json({ error: "User ID required." }, { status: 400 });
    if (id === auth.callerId) {
      return NextResponse.json({ error: "You cannot delete your own account." }, { status: 400 });
    }

    const admin = createAdminClient();
    if (admin) {
      const { error } = await admin.auth.admin.deleteUser(id);
      if (error) return NextResponse.json({ error: "Could not delete user." }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    const { error } = await auth.supabase.from("profiles").delete().eq("id", id);
    if (error) return NextResponse.json({ error: "Could not delete profile." }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
