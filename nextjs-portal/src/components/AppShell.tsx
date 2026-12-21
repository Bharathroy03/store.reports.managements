"use client";

import React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FileText, CheckSquare, BarChart3, Users, LogOut } from "lucide-react";
import { useAuth } from "./AuthProvider";
import { cn } from "@/lib/utils";
import { Button } from "./ui/Button";
import { DeveloperFooter } from "./DeveloperFooter";

interface AppShellProps {
  title: string;
  subtitle?: string;
  headerRight?: React.ReactNode;
  children: React.ReactNode;
}

export function AppShell({ title, subtitle, headerRight, children }: AppShellProps) {
  const pathname = usePathname();
  const { profile, isAdmin, signOut } = useAuth();

  const tabs = [
    { href: "/forms", label: "Forms", icon: FileText },
    { href: "/tasks", label: "Tasks", icon: CheckSquare },
    { href: "/reports", label: "Reports", icon: BarChart3 },
    ...(isAdmin ? [{ href: "/users", label: "Users", icon: Users }] : []),
  ];

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col">
      {/* Sticky Top App Bar */}
      <header className="sticky top-0 z-20 bg-white border-b border-[#E2E8F0]">
        <div className="max-w-2xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-9 h-9 rounded-xl bg-[#2563EB] text-white flex items-center justify-center shrink-0">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <rect x="3" y="3" width="8" height="8" rx="2" fill="currentColor" />
                <rect x="13" y="3" width="8" height="8" rx="2" fill="currentColor" fillOpacity="0.45" />
                <rect x="3" y="13" width="8" height="8" rx="2" fill="currentColor" fillOpacity="0.45" />
                <path d="M14.5 17L16.5 19L20 15" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <div className="min-w-0">
              <h1 className="text-[16px] font-semibold text-[#0F172A] truncate leading-tight">
                {title}
              </h1>
              <p className="text-[12px] text-[#64748B] truncate leading-tight">
                {subtitle || (profile ? `${profile.full_name} · ${profile.role}` : "Team Operations Portal")}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {headerRight}
            <Button
              variant="ghost"
              size="sm"
              onClick={signOut}
              aria-label="Sign out"
              title="Sign out"
              className="px-2"
            >
              <LogOut className="w-4 h-4" />
            </Button>
          </div>
        </div>
      </header>

      {/* Main Scroll Area */}
      <main className="flex-1 w-full max-w-2xl mx-auto px-4 py-5 pb-6 flex flex-col gap-4">
        {children}
      </main>

      <DeveloperFooter withBottomNavOffset />

      {/* Sticky 4-Tab Bottom Navigation Bar (Users hidden for members) */}
      <nav
        aria-label="Primary navigation"
        className="fixed bottom-0 left-0 right-0 z-30 bg-white border-t border-[#E2E8F0] pb-[env(safe-area-inset-bottom)]"
      >
        <div
          className={cn(
            "max-w-2xl mx-auto px-2 py-1.5 grid gap-1",
            tabs.length === 4 ? "grid-cols-4" : "grid-cols-3"
          )}
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
            return (
              <Link
                key={tab.href}
                href={tab.href}
                className={cn(
                  "flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-xl text-[12px] font-medium transition-colors min-w-0",
                  active
                    ? "bg-[#EFF6FF] text-[#2563EB]"
                    : "text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC]"
                )}
              >
                <Icon className="w-5 h-5 shrink-0" />
                <span className="truncate max-w-full">{tab.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
