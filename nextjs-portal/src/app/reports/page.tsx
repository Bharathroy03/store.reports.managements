"use client";

import React, { useEffect, useState, useCallback, useRef } from "react";
import html2canvas from "html2canvas";
import { Plus, Trash2, ArrowUp, ArrowDown, Download, Check } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/components/AuthProvider";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import type { ReportField, ReportFieldType, ReportTemplate } from "@/lib/types";
import { cn, formatDateTimeNow, safeErrorMessage, uid } from "@/lib/utils";

const THEMES = [
  { id: "royal-blue", name: "Royal Blue", bg: "#2563EB", soft: "#EFF6FF", text: "#1E3A8A" },
  { id: "emerald", name: "Emerald", bg: "#059669", soft: "#ECFDF5", text: "#065F46" },
  { id: "dark-slate", name: "Dark Slate", bg: "#0F172A", soft: "#F1F5F9", text: "#0F172A" },
  { id: "purple", name: "Purple", bg: "#7C3AED", soft: "#F5F3FF", text: "#5B21B6" },
] as const;

type ThemeId = (typeof THEMES)[number]["id"];

function emptyReportField(): ReportField {
  return { id: uid("rf"), label: "", type: "Text" };
}

export default function ReportsPage() {
  const { profile, isAdmin, loading: authLoading } = useAuth();
  const [templates, setTemplates] = useState<ReportTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ text: string; isError?: boolean } | null>(null);

  // Admin state: segmented switcher ("create" | "edit")
  const [adminMode, setAdminMode] = useState<"create" | "edit">("create");
  const [selectedEditId, setSelectedEditId] = useState("");
  const [draftTitle, setDraftTitle] = useState("");
  const [draftSubtitle, setDraftSubtitle] = useState("");
  const [draftFields, setDraftFields] = useState<ReportField[]>([emptyReportField()]);
  const [showDateStamp, setShowDateStamp] = useState(true);
  const [includeKpi, setIncludeKpi] = useState(true);
  const [saving, setSaving] = useState(false);

  // Member Unified Report Studio state
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [entryValues, setEntryValues] = useState<Record<string, string>>({});
  const [themeId, setThemeId] = useState<ThemeId>("royal-blue");
  const [layout, setLayout] = useState<"modern-card" | "clean-table">("modern-card");
  const [exporting, setExporting] = useState(false);
  const exportRef = useRef<HTMLDivElement>(null);

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    const supabase = createClient();
    const { data, error } = await supabase
      .from("report_templates")
      .select("id, title, subtitle, fields, show_date_stamp, include_kpi_summary, created_at, updated_at")
      .order("updated_at", { ascending: false });

    if (error) {
      setMessage({ text: safeErrorMessage(error), isError: true });
    } else {
      const list: ReportTemplate[] = (data || []).map((row) => ({
        id: row.id,
        title: row.title,
        subtitle: row.subtitle || "",
        fields: Array.isArray(row.fields) ? (row.fields as ReportField[]) : [],
        show_date_stamp: Boolean(row.show_date_stamp),
        include_kpi_summary: Boolean(row.include_kpi_summary),
        created_at: row.created_at,
        updated_at: row.updated_at,
      }));
      setTemplates(list);
      if (list[0]) {
        setSelectedTemplateId((prev) => prev || list[0].id);
        setSelectedEditId((prev) => prev || list[0].id);
      }
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!authLoading) loadTemplates();
  }, [authLoading, loadTemplates]);

  // Load selected template into Admin Edit form
  useEffect(() => {
    if (!isAdmin) return;
    if (adminMode === "create") {
      setDraftTitle("");
      setDraftSubtitle("");
      setDraftFields([emptyReportField()]);
      setShowDateStamp(true);
      setIncludeKpi(true);
      return;
    }
    const found = templates.find((t) => t.id === selectedEditId);
    if (found) {
      setDraftTitle(found.title);
      setDraftSubtitle(found.subtitle);
      setDraftFields(found.fields.length ? found.fields.map((f) => ({ ...f })) : [emptyReportField()]);
      setShowDateStamp(found.show_date_stamp);
      setIncludeKpi(found.include_kpi_summary);
    }
  }, [adminMode, selectedEditId, isAdmin, templates]);

  function moveDraftField(idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= draftFields.length) return;
    const next = [...draftFields];
    const tmp = next[idx];
    next[idx] = next[target];
    next[target] = tmp;
    setDraftFields(next);
  }

  async function saveTemplate(e: React.FormEvent) {
    e.preventDefault();
    if (!profile) return;
    setMessage(null);
    if (!draftTitle.trim()) return setMessage({ text: "Template title is required.", isError: true });
    const cleanedFields = draftFields
      .map((f) => ({ ...f, label: f.label.trim() }))
      .filter((f) => f.label.length > 0);
    if (cleanedFields.length === 0) {
      return setMessage({ text: "Add at least one field with a label.", isError: true });
    }

    setSaving(true);
    try {
      const supabase = createClient();
      const payload = {
        title: draftTitle.trim(),
        subtitle: draftSubtitle.trim(),
        fields: cleanedFields,
        show_date_stamp: showDateStamp,
        include_kpi_summary: includeKpi,
        updated_at: new Date().toISOString(),
      };

      if (adminMode === "edit" && selectedEditId) {
        const { error } = await supabase
          .from("report_templates")
          .update(payload)
          .eq("id", selectedEditId);
        if (error) throw error;
        setMessage({ text: "Report template updated!" });
      } else {
        const { data, error } = await supabase
          .from("report_templates")
          .insert({ ...payload, created_by: profile.id })
          .select("id")
          .single();
        if (error) throw error;
        setMessage({ text: "Report template created!" });
        if (data?.id) setSelectedEditId(data.id);
        setAdminMode("edit");
      }
      await loadTemplates();
    } catch (err) {
      setMessage({ text: safeErrorMessage(err), isError: true });
    } finally {
      setSaving(false);
    }
  }

  async function deleteTemplate() {
    if (!selectedEditId) return;
    setMessage(null);
    const supabase = createClient();
    const { error } = await supabase.from("report_templates").delete().eq("id", selectedEditId);
    if (error) {
      setMessage({ text: safeErrorMessage(error), isError: true });
    } else {
      setMessage({ text: "Report template deleted." });
      setSelectedEditId("");
      setAdminMode("create");
      await loadTemplates();
    }
  }

  async function handleExportPng() {
    if (!exportRef.current) return;
    setExporting(true);
    setMessage(null);
    try {
      const canvas = await html2canvas(exportRef.current, {
        backgroundColor: "#FFFFFF",
        scale: 2,
        width: 600,
        windowWidth: 600,
        useCORS: true,
        logging: false,
      });
      const activeTemplate = templates.find((t) => t.id === selectedTemplateId);
      const slug = (activeTemplate?.title || "report")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-");
      const link = document.createElement("a");
      link.download = `${slug}-600px.png`;
      link.href = canvas.toDataURL("image/png");
      link.click();
      setMessage({ text: "Report saved as crisp 600px PNG!" });
    } catch {
      setMessage({ text: "Could not export PNG. Please try again.", isError: true });
    } finally {
      setExporting(false);
    }
  }

  // =================================================================
  // ADMIN VIEW: Create Format / Edit Format
  // =================================================================
  if (isAdmin) {
    return (
      <AppShell title="Reports" subtitle="Manage report templates">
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

        {/* Top Segmented Switcher */}
        <div
          role="tablist"
          aria-label="Report format mode"
          className="grid grid-cols-2 gap-1 p-1 bg-white border border-[#E2E8F0] rounded-2xl"
        >
          <button
            type="button"
            role="tab"
            aria-selected={adminMode === "create"}
            onClick={() => setAdminMode("create")}
            className={cn(
              "py-2.5 px-3 rounded-xl text-[13px] font-semibold transition-colors cursor-pointer",
              adminMode === "create"
                ? "bg-[#2563EB] text-white"
                : "text-[#475569] hover:text-[#0F172A]"
            )}
          >
            Create Format
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={adminMode === "edit"}
            onClick={() => setAdminMode("edit")}
            className={cn(
              "py-2.5 px-3 rounded-xl text-[13px] font-semibold transition-colors cursor-pointer",
              adminMode === "edit"
                ? "bg-[#2563EB] text-white"
                : "text-[#475569] hover:text-[#0F172A]"
            )}
          >
            Edit Format
          </button>
        </div>

        <Card>
          <form onSubmit={saveTemplate} className="flex flex-col gap-4">
            {adminMode === "edit" && (
              <div className="flex flex-col gap-1.5">
                <span className="text-[13px] font-medium text-[#0F172A]">
                  Select Existing Template
                </span>
                {templates.length === 0 ? (
                  <p className="text-[13px] text-[#64748B]">
                    No report templates yet. Switch to Create Format first.
                  </p>
                ) : (
                  <div className="flex gap-2">
                    <select
                      value={selectedEditId}
                      onChange={(e) => setSelectedEditId(e.target.value)}
                      className="flex-1"
                    >
                      {templates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title}
                        </option>
                      ))}
                    </select>
                    <Button
                      type="button"
                      variant="danger"
                      size="md"
                      onClick={deleteTemplate}
                      aria-label="Delete template"
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                )}
              </div>
            )}

            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium">Template Title</span>
              <input
                type="text"
                maxLength={120}
                required
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="e.g., Daily Store Scorecard"
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium">Subtitle</span>
              <input
                type="text"
                maxLength={300}
                value={draftSubtitle}
                onChange={(e) => setDraftSubtitle(e.target.value)}
                placeholder="Short description shown under the title"
              />
            </label>

            <div className="flex flex-col gap-2 pt-2 border-t border-[#E2E8F0]">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#0F172A]">
                  Dynamic Report Fields
                </span>
                <span className="text-[12px] text-[#64748B] tabular-nums">
                  {draftFields.length} fields
                </span>
              </div>

              {draftFields.map((f, idx) => (
                <div
                  key={f.id}
                  className="flex flex-wrap sm:flex-nowrap items-center gap-2 p-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]"
                >
                  <input
                    type="text"
                    maxLength={80}
                    value={f.label}
                    onChange={(e) =>
                      setDraftFields((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, label: e.target.value } : item
                        )
                      )
                    }
                    placeholder="Field label"
                    className="flex-1 min-w-[130px] bg-white"
                  />
                  <select
                    value={f.type}
                    onChange={(e) =>
                      setDraftFields((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? { ...item, type: e.target.value as ReportFieldType }
                            : item
                        )
                      )
                    }
                    className="w-28 shrink-0 bg-white"
                  >
                    <option value="Text">Text</option>
                    <option value="Number">Number</option>
                    <option value="Date">Date</option>
                  </select>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      aria-label="Move up"
                      disabled={idx === 0}
                      onClick={() => moveDraftField(idx, -1)}
                      className="p-1.5 rounded-lg text-[#64748B] hover:bg-white disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowUp className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      aria-label="Move down"
                      disabled={idx === draftFields.length - 1}
                      onClick={() => moveDraftField(idx, 1)}
                      className="p-1.5 rounded-lg text-[#64748B] hover:bg-white disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowDown className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      aria-label="Remove field"
                      onClick={() =>
                        setDraftFields((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="p-1.5 rounded-lg text-[#64748B] hover:text-[#DC2626] cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}

              <Button
                type="button"
                variant="outline"
                size="md"
                fullWidth
                className="border-dashed"
                onClick={() => setDraftFields((prev) => [...prev, emptyReportField()])}
              >
                <Plus className="w-4 h-4" />
                <span>Add Field</span>
              </Button>
            </div>

            <div className="flex flex-col gap-3 pt-3 border-t border-[#E2E8F0]">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <span className="text-[14px] font-medium text-[#0F172A]">
                  Show Date Stamp
                </span>
                <input
                  type="checkbox"
                  checked={showDateStamp}
                  onChange={(e) => setShowDateStamp(e.target.checked)}
                  className="h-4 w-4 rounded border-[#CBD5E1] text-[#2563EB] focus:ring-[#2563EB]"
                />
              </label>

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <span className="text-[14px] font-medium text-[#0F172A]">
                  Include KPI Summary
                </span>
                <input
                  type="checkbox"
                  checked={includeKpi}
                  onChange={(e) => setIncludeKpi(e.target.checked)}
                  className="h-4 w-4 rounded border-[#CBD5E1] text-[#2563EB] focus:ring-[#2563EB]"
                />
              </label>
            </div>

            <Button type="submit" size="lg" fullWidth disabled={saving}>
              <Check className="w-4 h-4" />
              <span>
                {saving
                  ? "Saving..."
                  : adminMode === "edit"
                  ? "Update Template"
                  : "Save Template"}
              </span>
            </Button>
          </form>
        </Card>
      </AppShell>
    );
  }

  // =================================================================
  // MEMBER VIEW: Unified Report Studio + 600px PNG Export
  // =================================================================
  const activeTemplate = templates.find((t) => t.id === selectedTemplateId) || null;
  const activeTheme = THEMES.find((t) => t.id === themeId) || THEMES[0];
  const numericFields = (activeTemplate?.fields || []).filter((f) => f.type === "Number");
  const numericTotal = numericFields.reduce(
    (sum, f) => sum + (Number.isFinite(Number(entryValues[f.id])) ? Number(entryValues[f.id]) : 0),
    0
  );
  const dateStamp = formatDateTimeNow();

  const renderPreviewContent = (fixedWidth: boolean) => (
    <div
      style={{
        width: fixedWidth ? "600px" : "100%",
        backgroundColor: "#FFFFFF",
        border: "1px solid #E2E8F0",
        borderRadius: "16px",
        overflow: "hidden",
        fontFamily: "Inter, Arial, sans-serif",
      }}
    >
      {/* Accent Header */}
      <div style={{ backgroundColor: activeTheme.bg, color: "#FFFFFF", padding: "20px 24px" }}>
        <div style={{ fontSize: "11px", opacity: 0.85, textTransform: "uppercase", letterSpacing: "0.06em" }}>
          Team Operations Report
        </div>
        <div style={{ fontSize: "22px", fontWeight: 700, marginTop: "4px" }}>
          {activeTemplate?.title || "Report Preview"}
        </div>
        {activeTemplate?.subtitle && (
          <div style={{ fontSize: "13px", opacity: 0.9, marginTop: "2px" }}>
            {activeTemplate.subtitle}
          </div>
        )}
        {activeTemplate?.show_date_stamp && (
          <div style={{ fontSize: "12px", opacity: 0.85, marginTop: "8px" }}>
            {dateStamp}
          </div>
        )}
      </div>

      {/* Body */}
      <div style={{ padding: "20px 24px", display: "flex", flexDirection: "column", gap: "16px" }}>
        {activeTemplate?.include_kpi_summary && (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
            <div style={{ backgroundColor: activeTheme.soft, borderRadius: "12px", padding: "12px 14px" }}>
              <div style={{ fontSize: "12px", color: activeTheme.text }}>Fields Completed</div>
              <div style={{ fontSize: "22px", fontWeight: 700, color: "#0F172A" }}>
                {(activeTemplate.fields || []).filter((f) => String(entryValues[f.id] || "").trim() !== "").length}
                /{activeTemplate.fields.length}
              </div>
            </div>
            <div style={{ backgroundColor: activeTheme.soft, borderRadius: "12px", padding: "12px 14px" }}>
              <div style={{ fontSize: "12px", color: activeTheme.text }}>Numeric Total</div>
              <div style={{ fontSize: "22px", fontWeight: 700, color: "#0F172A" }}>
                {numericTotal.toLocaleString("en-US")}
              </div>
            </div>
          </div>
        )}

        {layout === "modern-card" ? (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
            {(activeTemplate?.fields || []).map((field) => (
              <div
                key={field.id}
                style={{
                  border: "1px solid #E2E8F0",
                  borderRadius: "12px",
                  padding: "12px",
                  backgroundColor: "#F8FAFC",
                }}
              >
                <div style={{ fontSize: "11px", color: "#64748B", fontWeight: 500 }}>
                  {field.label}
                </div>
                <div style={{ fontSize: "15px", color: "#0F172A", fontWeight: 600, marginTop: "4px", wordBreak: "break-word" }}>
                  {entryValues[field.id] || "—"}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse", border: "1px solid #E2E8F0", borderRadius: "12px", overflow: "hidden" }}>
            <thead>
              <tr style={{ backgroundColor: activeTheme.soft }}>
                <th style={{ textAlign: "left", padding: "10px 12px", fontSize: "12px", color: activeTheme.text, borderBottom: "1px solid #E2E8F0" }}>
                  Field
                </th>
                <th style={{ textAlign: "right", padding: "10px 12px", fontSize: "12px", color: activeTheme.text, borderBottom: "1px solid #E2E8F0" }}>
                  Value
                </th>
              </tr>
            </thead>
            <tbody>
              {(activeTemplate?.fields || []).map((field, idx) => (
                <tr key={field.id} style={{ borderBottom: idx < activeTemplate!.fields.length - 1 ? "1px solid #E2E8F0" : "none" }}>
                  <td style={{ padding: "10px 12px", fontSize: "13px", color: "#475569" }}>
                    {field.label}
                  </td>
                  <td style={{ padding: "10px 12px", fontSize: "13px", color: "#0F172A", fontWeight: 600, textAlign: "right", wordBreak: "break-word" }}>
                    {entryValues[field.id] || "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div style={{ fontSize: "11px", color: "#94A3B8", textAlign: "right", borderTop: "1px solid #F1F5F9", paddingTop: "10px" }}>
          Generated by {profile?.full_name || "Team Member"}
        </div>
      </div>
    </div>
  );

  return (
    <AppShell title="Report Studio" subtitle="Enter data, style, and export PNG">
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
        <Card className="text-center text-[14px] text-[#64748B] py-10">
          Loading report templates...
        </Card>
      ) : templates.length === 0 ? (
        <Card className="text-center text-[14px] text-[#64748B] py-10">
          No report formats created by an admin yet.
        </Card>
      ) : (
        <>
          {/* 1. Template Selection & Dynamic Input Fields */}
          <Card className="flex flex-col gap-4">
            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-semibold text-[#0F172A]">
                1. Select Report Format
              </span>
              <select
                value={selectedTemplateId}
                onChange={(e) => {
                  setSelectedTemplateId(e.target.value);
                  setEntryValues({});
                }}
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            </label>

            {activeTemplate && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#E2E8F0]">
                {activeTemplate.fields.map((field) => (
                  <label key={field.id} className="flex flex-col gap-1">
                    <span className="text-[13px] font-medium text-[#0F172A]">
                      {field.label}
                    </span>
                    <input
                      type={
                        field.type === "Number"
                          ? "number"
                          : field.type === "Date"
                          ? "date"
                          : "text"
                      }
                      value={entryValues[field.id] || ""}
                      onChange={(e) =>
                        setEntryValues((prev) => ({
                          ...prev,
                          [field.id]: e.target.value,
                        }))
                      }
                      placeholder={field.type === "Number" ? "0" : `Enter ${field.label}`}
                    />
                  </label>
                ))}
              </div>
            )}
          </Card>

          {/* 2. Theme Swatches & Layout Chips */}
          <Card className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13px] font-semibold text-[#0F172A]">
                2. Theme Color
              </span>
              <div className="flex items-center gap-2.5">
                {THEMES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    aria-label={t.name}
                    title={t.name}
                    onClick={() => setThemeId(t.id)}
                    style={{ backgroundColor: t.bg }}
                    className={cn(
                      "w-7 h-7 rounded-full cursor-pointer transition-transform",
                      themeId === t.id
                        ? "ring-2 ring-offset-2 ring-[#0F172A] scale-110"
                        : "opacity-80 hover:opacity-100"
                    )}
                  />
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setLayout("modern-card")}
                className={cn(
                  "py-2 px-3 rounded-full text-[13px] font-medium border cursor-pointer transition-colors",
                  layout === "modern-card"
                    ? "bg-[#EFF6FF] text-[#2563EB] border-[#2563EB]"
                    : "bg-white text-[#475569] border-[#E2E8F0]"
                )}
              >
                Modern Card
              </button>
              <button
                type="button"
                onClick={() => setLayout("clean-table")}
                className={cn(
                  "py-2 px-3 rounded-full text-[13px] font-medium border cursor-pointer transition-colors",
                  layout === "clean-table"
                    ? "bg-[#EFF6FF] text-[#2563EB] border-[#2563EB]"
                    : "bg-white text-[#475569] border-[#E2E8F0]"
                )}
              >
                Clean Table
              </button>
            </div>
          </Card>

          {/* 3. Live Preview */}
          <div className="flex flex-col gap-2">
            <span className="text-[13px] font-semibold text-[#0F172A]">
              3. Live Preview
            </span>
            {renderPreviewContent(false)}
          </div>

          {/* Hidden fixed 600px render for razor-sharp WhatsApp/mobile PNG capture */}
          <div
            aria-hidden="true"
            style={{ position: "fixed", left: "-9999px", top: 0, width: "600px" }}
          >
            <div ref={exportRef}>{renderPreviewContent(true)}</div>
          </div>

          {/* 4. Save Report as PNG */}
          <Button size="lg" fullWidth onClick={handleExportPng} disabled={exporting}>
            <Download className="w-4 h-4" />
            <span>{exporting ? "Generating 600px PNG..." : "Save Report as PNG"}</span>
          </Button>
        </>
      )}
    </AppShell>
  );
}
