"use client";

import React, { useEffect, useState, useCallback } from "react";
import { Plus, Trash2, ArrowLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/components/AuthProvider";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { DynamicFormRenderer } from "@/components/DynamicFormRenderer";
import type { FormField, FormTemplate, Profile, TaskItem, TaskStatus } from "@/lib/types";
import { cn, formatDate, getInitials, safeErrorMessage } from "@/lib/utils";

export default function TasksPage() {
  const { profile, isAdmin, loading: authLoading } = useAuth();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [forms, setForms] = useState<FormTemplate[]>([]);
  const [users, setUsers] = useState<Profile[]>([]);
  const [filter, setFilter] = useState<"All" | TaskStatus>("All");
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ text: string; isError?: boolean } | null>(null);

  // Admin Assign Task Form
  const [showAssign, setShowAssign] = useState(false);
  const [formId, setFormId] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [dueDate, setDueDate] = useState(() =>
    new Date(Date.now() + 86400000).toISOString().slice(0, 10)
  );
  const [saving, setSaving] = useState(false);

  // Member Fill Task Form
  const [activeTask, setActiveTask] = useState<{ task: TaskItem; form: FormTemplate } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    const supabase = createClient();
    const [tRes, fRes, pRes] = await Promise.all([
      supabase
        .from("tasks")
        .select("id, form_id, assignee_id, due_date, status, completed_at, created_at")
        .order("created_at", { ascending: false }),
      supabase
        .from("forms")
        .select("id, title, description, subtitle, fields")
        .order("title", { ascending: true }),
      supabase
        .from("profiles")
        .select("id, full_name, name, email, role, initials")
        .order("created_at", { ascending: true }),
    ]);

    if (tRes.error) setMessage({ text: safeErrorMessage(tRes.error), isError: true });
    else setTasks((tRes.data || []) as TaskItem[]);

    const mappedForms: FormTemplate[] = (fRes.data || []).map((f) => ({
      id: f.id,
      title: f.title,
      description: f.description || f.subtitle || "",
      fields: Array.isArray(f.fields) ? (f.fields as FormField[]) : [],
    }));
    setForms(mappedForms);
    if (!formId && mappedForms[0]) setFormId(mappedForms[0].id);

    const mappedUsers: Profile[] = (pRes.data || []).map((u) => ({
      id: u.id,
      full_name: u.full_name || u.name || u.email,
      email: u.email,
      role: u.role === "admin" ? "admin" : "member",
      initials: u.initials || getInitials(u.full_name || u.name || u.email),
    }));
    setUsers(mappedUsers);
    if (!assigneeId && mappedUsers[0]) setAssigneeId(mappedUsers[0].id);

    setLoading(false);
  }, [assigneeId, formId]);

  useEffect(() => {
    if (!authLoading) loadData();
  }, [authLoading, loadData]);

  async function handleAssign(e: React.FormEvent) {
    e.preventDefault();
    if (!profile || !formId || !assigneeId || !dueDate) return;
    setSaving(true);
    setMessage(null);
    try {
      const supabase = createClient();
      const { error } = await supabase.from("tasks").insert({
        form_id: formId,
        assignee_id: assigneeId,
        assigned_by: profile.id,
        due_date: dueDate,
        status: "Pending",
      });
      if (error) throw error;
      setShowAssign(false);
      setMessage({ text: "Task assigned successfully!" });
      await loadData();
    } catch (err) {
      setMessage({ text: safeErrorMessage(err), isError: true });
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteTask(id: string) {
    const supabase = createClient();
    const { error } = await supabase.from("tasks").delete().eq("id", id);
    if (error) setMessage({ text: safeErrorMessage(error), isError: true });
    else {
      setMessage({ text: "Task removed." });
      await loadData();
    }
  }

  async function handleTaskSubmit(answers: Record<string, string | boolean>) {
    if (!activeTask || !profile) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const supabase = createClient();
      const { error: subErr } = await supabase.from("submissions").insert({
        form_id: activeTask.form.id,
        user_id: profile.id,
        task_id: activeTask.task.id,
        answers,
      });
      if (subErr) throw subErr;

      const { error: updErr } = await supabase
        .from("tasks")
        .update({
          status: "Completed",
          completed_at: new Date().toISOString(),
        })
        .eq("id", activeTask.task.id);
      if (updErr) throw updErr;

      setActiveTask(null);
      setMessage({ text: "Submission recorded & task marked Completed!" });
      await loadData();
    } catch (err) {
      setMessage({ text: safeErrorMessage(err), isError: true });
    } finally {
      setSubmitting(false);
    }
  }

  const visibleTasks = isAdmin
    ? tasks
    : tasks.filter((t) => t.assignee_id === profile?.id);

  const filteredTasks =
    filter === "All"
      ? visibleTasks
      : visibleTasks.filter((t) => t.status === filter);

  if (activeTask) {
    return (
      <AppShell title={activeTask.form.title} subtitle="Complete assigned task">
        <Button variant="ghost" size="sm" onClick={() => setActiveTask(null)} className="self-start">
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Tasks</span>
        </Button>
        <Card className="flex flex-col gap-4">
          {activeTask.form.description && (
            <p className="text-[14px] text-[#475569]">{activeTask.form.description}</p>
          )}
          <DynamicFormRenderer
            fields={activeTask.form.fields}
            submitLabel="Submit & Complete Task"
            submitting={submitting}
            onSubmit={handleTaskSubmit}
          />
        </Card>
      </AppShell>
    );
  }

  return (
    <AppShell
      title="Tasks"
      subtitle={`${visibleTasks.length} total · ${visibleTasks.filter((t) => t.status === "Pending").length} pending`}
      headerRight={
        isAdmin ? (
          <Button size="sm" onClick={() => setShowAssign((v) => !v)}>
            <Plus className="w-4 h-4" />
            <span>Assign</span>
          </Button>
        ) : undefined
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

      {isAdmin && showAssign && (
        <Card>
          <h2 className="text-[16px] font-semibold text-[#0F172A] mb-3">
            Assign New Task
          </h2>
          {forms.length === 0 ? (
            <p className="text-[13px] text-[#64748B]">
              Create a form in the Forms tab first before assigning a task.
            </p>
          ) : (
            <form onSubmit={handleAssign} className="flex flex-col gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-[13px] font-medium">Form</span>
                <select value={formId} onChange={(e) => setFormId(e.target.value)} required>
                  {forms.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.title}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[13px] font-medium">Assign To</span>
                <select
                  value={assigneeId}
                  onChange={(e) => setAssigneeId(e.target.value)}
                  required
                >
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.full_name} ({u.role})
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[13px] font-medium">Due Date</span>
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  required
                />
              </label>

              <div className="flex gap-2 pt-1">
                <Button type="button" variant="secondary" fullWidth onClick={() => setShowAssign(false)}>
                  Cancel
                </Button>
                <Button type="submit" fullWidth disabled={saving}>
                  {saving ? "Assigning..." : "Assign Task"}
                </Button>
              </div>
            </form>
          )}
        </Card>
      )}

      {/* Filter Chips */}
      <div className="flex items-center gap-2 flex-wrap" role="tablist" aria-label="Task status filters">
        {(["All", "Pending", "Completed"] as const).map((chip) => (
          <button
            key={chip}
            type="button"
            role="tab"
            aria-selected={filter === chip}
            onClick={() => setFilter(chip)}
            className={cn(
              "px-4 py-1.5 rounded-full text-[13px] font-medium border transition-colors cursor-pointer",
              filter === chip
                ? "bg-[#EFF6FF] text-[#2563EB] border-[#2563EB]"
                : "bg-white text-[#475569] border-[#E2E8F0] hover:bg-[#F8FAFC]"
            )}
          >
            {chip}
          </button>
        ))}
      </div>

      {loading ? (
        <Card className="text-center text-[14px] text-[#64748B] py-10">Loading tasks...</Card>
      ) : filteredTasks.length === 0 ? (
        <Card className="text-center text-[14px] text-[#64748B] py-10">
          No tasks match this filter.
        </Card>
      ) : (
        filteredTasks.map((task) => {
          const form = forms.find((f) => f.id === task.form_id);
          const assignee = users.find((u) => u.id === task.assignee_id);
          const done = task.status === "Completed";
          return (
            <Card key={task.id} className="flex flex-col gap-3">
              <div className="flex items-start justify-between gap-3">
                <h2 className="text-[16px] font-semibold text-[#0F172A] break-words">
                  {form?.title || "Form Unavailable"}
                </h2>
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-medium shrink-0",
                    done
                      ? "bg-[#DCFCE7] text-[#166534]"
                      : "bg-[#FEF3C7] text-[#92400E]"
                  )}
                >
                  <span
                    className={cn(
                      "w-1.5 h-1.5 rounded-full",
                      done ? "bg-[#16A34A]" : "bg-[#D97706]"
                    )}
                  />
                  {task.status}
                </span>
              </div>

              <div className="pt-3 border-t border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-full bg-[#EFF6FF] text-[#2563EB] flex items-center justify-center text-[12px] font-semibold shrink-0">
                    {assignee?.initials || "TM"}
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[#0F172A] truncate">
                      {assignee?.full_name || "Assigned Member"}
                    </div>
                    <div className="text-[12px] text-[#64748B] tabular-nums">
                      Due {formatDate(task.due_date)}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {form && (
                    <Button
                      size="sm"
                      variant={done ? "outline" : "primary"}
                      onClick={() => setActiveTask({ task, form })}
                    >
                      Fill Form →
                    </Button>
                  )}
                  {isAdmin && (
                    <button
                      type="button"
                      aria-label="Delete task"
                      onClick={() => handleDeleteTask(task.id)}
                      className="p-2 rounded-xl text-[#64748B] hover:bg-[#FEE2E2] hover:text-[#DC2626] cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            </Card>
          );
        })
      )}
    </AppShell>
  );
}
