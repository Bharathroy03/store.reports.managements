"use client";

import React, { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { UserPlus, Trash2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/components/AuthProvider";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import type { Profile, UserRole } from "@/lib/types";
import { getInitials, safeErrorMessage } from "@/lib/utils";

export default function UsersPage() {
  const router = useRouter();
  const { profile, isAdmin, loading: authLoading } = useAuth();
  const [users, setUsers] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ text: string; isError?: boolean } | null>(null);

  // Create user form state
  const [showCreate, setShowCreate] = useState(false);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<UserRole>("member");
  const [creating, setCreating] = useState(false);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    const supabase = createClient();
    const { data, error } = await supabase
      .from("profiles")
      .select("id, full_name, name, email, role, initials, created_at")
      .order("created_at", { ascending: true });

    if (error) {
      setMessage({ text: safeErrorMessage(error), isError: true });
    } else {
      setUsers(
        (data || []).map((u) => ({
          id: u.id,
          full_name: u.full_name || u.name || u.email,
          email: u.email,
          role: u.role === "admin" ? "admin" : "member",
          initials: u.initials || getInitials(u.full_name || u.name || u.email),
          created_at: u.created_at,
        }))
      );
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (!isAdmin) {
      router.replace("/tasks");
      return;
    }
    loadUsers();
  }, [authLoading, isAdmin, router, loadUsers]);

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    setCreating(true);
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: fullName.trim(),
          email: email.trim().toLowerCase(),
          password,
          role,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not create user.");

      setShowCreate(false);
      setFullName("");
      setEmail("");
      setPassword("");
      setRole("member");
      setMessage({ text: "Team member created successfully!" });
      await loadUsers();
    } catch (err) {
      setMessage({ text: safeErrorMessage(err), isError: true });
    } finally {
      setCreating(false);
    }
  }

  async function handleRoleChange(userId: string, nextRole: UserRole) {
    setMessage(null);
    try {
      const res = await fetch("/api/admin/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: userId, role: nextRole }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not update role.");
      setMessage({ text: "Role updated." });
      await loadUsers();
    } catch (err) {
      setMessage({ text: safeErrorMessage(err), isError: true });
    }
  }

  async function handleDeleteUser(userId: string) {
    setMessage(null);
    try {
      const res = await fetch(`/api/admin/users?id=${encodeURIComponent(userId)}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not remove user.");
      setMessage({ text: "User removed." });
      await loadUsers();
    } catch (err) {
      setMessage({ text: safeErrorMessage(err), isError: true });
    }
  }

  if (authLoading || !isAdmin) {
    return null;
  }

  return (
    <AppShell
      title="Users"
      subtitle={`${users.length} team members`}
      headerRight={
        <Button size="sm" onClick={() => setShowCreate((v) => !v)}>
          <UserPlus className="w-4 h-4" />
          <span>Add User</span>
        </Button>
      }
    >
      {message && (
        <div
          className={`px-4 py-2.5 rounded-xl text-[13px] font-medium border ${
            message.isError
              ? "bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]"
              : "bg-[#F0FDF4] text-[#15803D] border-[#BBF7D0]"
          }`}
        >
          {message.text}
        </div>
      )}

      {showCreate && (
        <Card>
          <h2 className="text-[16px] font-semibold text-[#0F172A] mb-3">
            Create Team Member
          </h2>
          <form onSubmit={handleCreateUser} className="flex flex-col gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[13px] font-medium">Store Name</span>
              <input
                type="text"
                required
                maxLength={80}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Enter store name"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[13px] font-medium">Email Address</span>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="store@company.com"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[13px] font-medium">Password (min 8 chars)</span>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Temporary password"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[13px] font-medium">Role</span>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as UserRole)}
              >
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </select>
            </label>

            <div className="flex gap-2 pt-1">
              <Button type="button" variant="secondary" fullWidth onClick={() => setShowCreate(false)}>
                Cancel
              </Button>
              <Button type="submit" fullWidth disabled={creating}>
                {creating ? "Creating..." : "Create User"}
              </Button>
            </div>
          </form>
        </Card>
      )}

      {loading ? (
        <Card className="text-center text-[14px] text-[#64748B] py-10">
          Loading team members...
        </Card>
      ) : (
        users.map((u) => {
          const isSelf = u.id === profile?.id;
          return (
            <Card key={u.id} className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className="w-10 h-10 rounded-full bg-[#EFF6FF] text-[#2563EB] flex items-center justify-center text-[13px] font-semibold shrink-0">
                  {u.initials}
                </div>
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold text-[#0F172A] truncate">
                    {u.full_name} {isSelf ? "(You)" : ""}
                  </div>
                  <div className="text-[12px] text-[#64748B] truncate">{u.email}</div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <select
                  aria-label="User role"
                  value={u.role}
                  disabled={isSelf}
                  onChange={(e) => handleRoleChange(u.id, e.target.value as UserRole)}
                  className="w-28 py-1.5 px-2 text-[13px]"
                >
                  <option value="member">Member</option>
                  <option value="admin">Admin</option>
                </select>
                {!isSelf && (
                  <button
                    type="button"
                    aria-label="Remove user"
                    onClick={() => handleDeleteUser(u.id)}
                    className="p-2 rounded-xl text-[#64748B] hover:bg-[#FEE2E2] hover:text-[#DC2626] cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </Card>
          );
        })
      )}
    </AppShell>
  );
}
