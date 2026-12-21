"use client";

import React, { createContext, useContext, useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import type { Profile } from "@/lib/types";
import { getInitials } from "@/lib/utils";

interface AuthContextValue {
  profile: Profile | null;
  loading: boolean;
  isAdmin: boolean;
  refreshProfile: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  profile: null,
  loading: true,
  isAdmin: false,
  refreshProfile: async () => {},
  signOut: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const router = useRouter();

  const loadProfile = useCallback(async () => {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      setProfile(null);
      setLoading(false);
      return;
    }

    const { data } = await supabase
      .from("profiles")
      .select("id, full_name, name, email, role, initials, created_at")
      .eq("id", user.id)
      .maybeSingle();

    if (data) {
      const displayName = data.full_name || data.name || user.email?.split("@")[0] || "Member";
      setProfile({
        id: data.id,
        full_name: displayName,
        email: data.email || user.email || "",
        role: data.role === "admin" ? "admin" : "member",
        initials: data.initials || getInitials(displayName),
        created_at: data.created_at,
      });
    } else {
      const fallback = String(user.user_metadata?.full_name || user.user_metadata?.name || user.email?.split("@")[0] || "Member");
      setProfile({
        id: user.id,
        full_name: fallback,
        email: user.email || "",
        role: "member",
        initials: getInitials(fallback),
      });
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadProfile();
    const supabase = createClient();
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        setProfile(null);
        setLoading(false);
      } else if (event === "SIGNED_IN" || event === "USER_UPDATED") {
        loadProfile();
      }
    });
    return () => subscription.unsubscribe();
  }, [loadProfile]);

  const signOut = useCallback(async () => {
    const supabase = createClient();
    await supabase.auth.signOut();
    setProfile(null);
    router.replace("/login");
    router.refresh();
  }, [router]);

  return (
    <AuthContext.Provider
      value={{
        profile,
        loading,
        isAdmin: profile?.role === "admin",
        refreshProfile: loadProfile,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
