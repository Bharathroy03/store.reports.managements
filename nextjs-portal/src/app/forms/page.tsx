"use client";

import React, { useEffect, useState, useCallback } from "react";
import { Plus, Trash2, ArrowUp, ArrowDown, ArrowLeft, Check } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/components/AuthProvider";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { DynamicFormRenderer } from "@/components/DynamicFormRenderer";
import type { FormField, FormFieldType, FormTemplate } from "@/lib/types";
import { formatDate, safeErrorMessage, uid } from "@/lib/utils";

const FIELD_TYPES: FormFieldType[] = [
  "Short Text",
  "Number",
  "Date",
  "Dropdown",
  "Checkbox",
];

function emptyField(): FormField {
  return { id: uid("fld"), label: "", type: "Short Text", options: [], required: false };
}

export default function FormsPage() {
  const { profile, isAdmin, loading: authLoading } = useAuth();
  const [forms, setForms] = useState<FormTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ text: string; isError?: boolean } | null>(null);

  // Admin Builder state
  const [editing, setEditing] = useState<FormTemplate | null>(null);
  const [saving, setSaving] = useState(false);

  // Member Fill state
  const [activeFill, setActiveFill] = useState<FormTemplate | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadForms = useCallback(async () => {
    setLoading(true);
    const supabase = createClient();
    const { data, error } = await supabase
      .from("forms")
      .select("id, title, description, subtitle, fields, created_at, updated_at")
      .order("updated_at", { ascending: false });

    if (error) {
      setMessage({ text: safeErrorMessage(error), isError: true });
    } else {
      setForms(
        (data || []).map((row) => ({
          id: row.id,
          title: row.title,
          description: row.description || row.subtitle || "",
          fields: Array.isArray(row.fields) ? (row.fields as FormField[]) : [],
          created_at: row.created_at,
          updated_at: row.updated_at,
        }))
      );
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!authLoading) loadForms();
  }, [authLoading, loadForms]);

  function startCreate() {
    setMessage(null);
    setEditing({
      id: "",
      title: "",
      description: "",
      fields: [emptyField()],
    });
  }

  function updateField(idx: number, patch: Partial<FormField>) {
    if (!editing) return;
    const next = editing.fields.map((f, i) => (i === idx ? { ...f, ...patch } : f));
    setEditing({ ...editing, fields: next });
  }

  function moveField(idx: number, dir: -1 | 1) {
    if (!editing) return;
    const target = idx + dir;
    if (target < 0 || target >= editing.fields.length) return;
    const next = [...editing.fields];
    const tmp = next[idx];
    next[idx] = next[target];
    next[target] = tmp;
    setEditing({ ...editing, fields: next });
  }

  async function saveForm() {
    if (!editing || !profile) return;
    setMessage(null);
    const title = editing.title.trim();
    if (!title) return setMessage({ text: "Form title is required.", isError: true });
    if (editing.fields.length === 0) {
      return setMessage({ text: "Add at least one question.", isError: true });
    }
    for (let i = 0; i < editing.fields.length; i++) {
      const f = editing.fields[i];
      if (!f.label.trim()) {
        return setMessage({ text: `Question ${i + 1} needs a label.`, isError: true });
      }
      if (f.type === "Dropdown" && f.options.filter(Boolean).length === 0) {
        return setMessage({
          text: `Question ${i + 1} needs at least one dropdown option.`,
          isError: true,
        });
      }
    }

    setSaving(true);
    try {
      const supabase = createClient();
      const payload = {
        title,
        description: editing.description.trim(),
        subtitle: editing.description.trim(),
        fields: editing.fields.map((f) => ({
          ...f,
          label: f.label.trim(),
          options: f.type === "Dropdown" ? f.options.map((o) => o.trim()).filter(Boolean) : [],
        })),
        updated_at: new Date().toISOString(),
      };

      if (editing.id) {
        const { error } = await supabase.from("forms").update(payload).eq("id", editing.id);
        if (error) throw error;
      } else {
        const { error } = await supabase
          .from("forms")
          .insert({ ...payload, created_by: profile.id });
        if (error) throw error;
      }

      setEditing(null);
      setMessage({ text: "Form template saved successfully!" });
      await loadForms();
    } catch (err) {
      setMessage({ text: safeErrorMessage(err), isError: true });
    } finally {
      setSaving(false);
    }
  }

  async function deleteForm(id: string) {
    setMessage(null);
    const supabase = createClient();
    const { error } = await supabase.from("forms").delete().eq("id", id);
    if (error) {
      setMessage({ text: safeErrorMessage(error), isError: true });
    } else {
      setMessage({ text: "Form deleted." });
      await loadForms();
    }
  }

  async function handleMemberSubmit(answers: Record<string, string | boolean>) {
    if (!activeFill || !profile) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const supabase = createClient();
      const { error } = await supabase.from("submissions").insert({
        form_id: activeFill.id,
        user_id: profile.id,
        answers,
      });
      if (error) throw error;
      setActiveFill(null);
      setMessage({ text: "Response submitted successfully!" });
    } catch (err) {
      setMessage({ text: safeErrorMessage(err), isError: true });
    } finally {
      setSubmitting(false);
    }
  }

  // --- ADMIN: DYNAMIC FORM BUILDER VIEW ---
  if (isAdmin && editing) {
    return (
      <AppShell
        title={editing.title || "Form Builder"}
        subtitle="Dynamic JSONB Form Builder"
        headerRight={
          <Button size="sm" onClick={saveForm} disabled={saving}>
            <Check className="w-4 h-4" />
            <span>{saving ? "Saving..." : "Save Form"}</span>
          </Button>
        }
      >
        <Button variant="ghost" size="sm" onClick={() => setEditing(null)} className="self-start">
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Forms</span>
        </Button>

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

        <Card className="p-0 overflow-hidden">
          <div className="h-1.5 w-full bg-[#2563EB]" />
          <div className="p-5 flex flex-col gap-3">
            <input
              type="text"
              maxLength={120}
              value={editing.title}
              onChange={(e) => setEditing({ ...editing, title: e.target.value })}
              placeholder="Form Title"
              className="text-[20px] font-semibold bg-white border-transparent border-b-[#E2E8F0] rounded-none px-0"
            />
            <textarea
              rows={2}
              maxLength={500}
              value={editing.description}
              onChange={(e) => setEditing({ ...editing, description: e.target.value })}
              placeholder="Form description (optional)"
              className="bg-white border-transparent border-b-[#E2E8F0] rounded-none px-0 resize-none"
            />
          </div>
        </Card>

        <div className="flex flex-col gap-3">
          {editing.fields.map((field, idx) => (
            <Card key={field.id} className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-medium text-[#64748B]">
                  Question {idx + 1}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label="Move up"
                    disabled={idx === 0}
                    onClick={() => moveField(idx, -1)}
                    className="p-1.5 rounded-lg text-[#64748B] hover:bg-[#F1F5F9] disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowUp className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Move down"
                    disabled={idx === editing.fields.length - 1}
                    onClick={() => moveField(idx, 1)}
                    className="p-1.5 rounded-lg text-[#64748B] hover:bg-[#F1F5F9] disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowDown className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <input
                type="text"
                maxLength={250}
                value={field.label}
                onChange={(e) => updateField(idx, { label: e.target.value })}
                placeholder="Enter question text"
              />

              <select
                value={field.type}
                onChange={(e) => {
                  const nextType = e.target.value as FormFieldType;
                  updateField(idx, {
                    type: nextType,
                    options:
                      nextType === "Dropdown" && field.options.length === 0
                        ? ["Option 1", "Option 2"]
                        : field.options,
                  });
                }}
              >
                {FIELD_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>

              {field.type === "Dropdown" && (
                <label className="flex flex-col gap-1">
                  <span className="text-[12px] text-[#64748B]">
                    Options (comma-separated)
                  </span>
                  <input
                    type="text"
                    value={field.options.join(", ")}
                    onChange={(e) =>
                      updateField(idx, {
                        options: e.target.value.split(",").map((s) => s.trim()),
                      })
                    }
                    placeholder="Yes, Needs Attention, N/A"
                  />
                </label>
              )}

              <div className="pt-3 border-t border-[#E2E8F0] flex items-center justify-between">
                <label className="flex items-center gap-2 text-[13px] font-medium text-[#0F172A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={field.required}
                    onChange={(e) => updateField(idx, { required: e.target.checked })}
                    className="h-4 w-4 rounded border-[#CBD5E1] text-[#2563EB] focus:ring-[#2563EB]"
                  />
                  <span>Required</span>
                </label>
                <button
                  type="button"
                  aria-label="Delete question"
                  onClick={() =>
                    setEditing({
                      ...editing,
                      fields: editing.fields.filter((_, i) => i !== idx),
                    })
                  }
                  className="p-2 rounded-lg text-[#64748B] hover:bg-[#FEE2E2] hover:text-[#DC2626] cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </Card>
          ))}
        </div>

        <Button
          variant="outline"
          size="lg"
          fullWidth
          onClick={() =>
            setEditing({ ...editing, fields: [...editing.fields, emptyField()] })
          }
          className="border-dashed"
        >
          <Plus className="w-4 h-4" />
          <span>Add Question</span>
        </Button>
      </AppShell>
    );
  }

  // --- MEMBER / PREVIEW: FILL DYNAMIC FORM ---
  if (activeFill) {
    return (
      <AppShell title={activeFill.title} subtitle="Fill out and submit response">
        <Button variant="ghost" size="sm" onClick={() => setActiveFill(null)} className="self-start">
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Forms</span>
        </Button>
        <Card className="flex flex-col gap-4">
          {activeFill.description && (
            <p className="text-[14px] text-[#475569]">{activeFill.description}</p>
          )}
          <DynamicFormRenderer
            fields={activeFill.fields}
            submitting={submitting}
            onSubmit={handleMemberSubmit}
          />
        </Card>
      </AppShell>
    );
  }

  // --- FORMS LIST ---
  return (
    <AppShell
      title="Forms"
      subtitle={isAdmin ? "Build & manage dynamic forms" : "Select a form to submit"}
      headerRight={
        isAdmin ? (
          <Button size="sm" onClick={startCreate}>
            <Plus className="w-4 h-4" />
            <span>New</span>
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

      {loading ? (
        <Card className="text-center text-[14px] text-[#64748B] py-10">Loading forms...</Card>
      ) : forms.length === 0 ? (
        <Card className="text-center text-[14px] text-[#64748B] py-10">
          {isAdmin
            ? 'No forms yet. Tap "New" to create your first dynamic form.'
            : "No forms available yet."}
        </Card>
      ) : (
        forms.map((form) => (
          <Card key={form.id} className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-[16px] font-semibold text-[#0F172A] break-words">
                  {form.title}
                </h2>
                {form.description && (
                  <p className="text-[13px] text-[#475569] mt-1 break-words">
                    {form.description}
                  </p>
                )}
              </div>
              <span className="px-2.5 py-1 rounded-full bg-[#EFF6FF] text-[#2563EB] text-[12px] font-medium shrink-0 tabular-nums">
                {form.fields.length} Q
              </span>
            </div>

            <div className="pt-3 border-t border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12px] text-[#64748B]">
                Updated {formatDate(form.updated_at)}
              </span>
              <div className="flex items-center gap-2">
                <Button size="sm" onClick={() => setActiveFill(form)}>
                  Fill Form →
                </Button>
                {isAdmin && (
                  <>
                    <Button variant="outline" size="sm" onClick={() => setEditing(form)}>
                      Edit
                    </Button>
                    <button
                      type="button"
                      aria-label="Delete form"
                      onClick={() => deleteForm(form.id)}
                      className="p-2 rounded-xl text-[#64748B] hover:bg-[#FEE2E2] hover:text-[#DC2626] cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </>
                )}
              </div>
            </div>
          </Card>
        ))
      )}
    </AppShell>
  );
}
