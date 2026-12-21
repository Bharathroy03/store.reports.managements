export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

export function uid(prefix = "id"): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

export function getInitials(name: string): string {
  const parts = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "TM";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function formatDate(dateStr?: string | null): string {
  if (!dateStr) return "—";
  const d = new Date(dateStr.length === 10 ? `${dateStr}T00:00:00` : dateStr);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function formatDateTimeNow(): string {
  return new Date().toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function safeErrorMessage(err: unknown): string {
  if (!err || typeof err !== "object") {
    return "Something went wrong. Please try again.";
  }
  const e = err as { message?: string; code?: string; status?: number };
  const raw = String(e.message || "").toLowerCase();
  const code = String(e.code || e.status || "");

  if (code === "over_email_send_rate_limit" || raw.includes("email rate limit")) {
    return "Supabase email limit reached. Add SUPABASE_SERVICE_ROLE_KEY in .env.local or disable Confirm email in Supabase Auth.";
  }
  if (raw.includes("invalid login credentials")) {
    return "Incorrect email or password.";
  }
  if (raw.includes("email not confirmed")) {
    return "Please confirm your email address before signing in.";
  }
  if (raw.includes("already registered") || raw.includes("already exists")) {
    return "An account with this email already exists.";
  }
  if (code === "42501" || raw.includes("row-level security") || raw.includes("permission denied")) {
    return "You do not have permission to perform this action.";
  }
  if (code === "429" || raw.includes("rate limit")) {
    return "Too many requests. Please wait a moment and try again.";
  }
  if (raw.includes("failed to fetch") || raw.includes("network")) {
    return "Network error. Please check your internet connection.";
  }
  return typeof e.message === "string" && e.message.length < 140
    ? e.message
    : "Unable to complete this request. Please try again.";
}
