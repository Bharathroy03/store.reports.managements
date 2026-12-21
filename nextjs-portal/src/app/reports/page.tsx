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
import { cn, safeErrorMessage, uid } from "@/lib/utils";

const REPORT_THEMES = [
  { id: "royal-blue", name: "Royal Blue", headerBg: "#1E3A8A", highlightBg: "#EFF6FF", highlightText: "#1E3A8A" },
  { id: "emerald", name: "Emerald", headerBg: "#065F46", highlightBg: "#ECFDF5", highlightText: "#065F46" },
  { id: "dark-slate", name: "Dark Slate", headerBg: "#0F172A", highlightBg: "#F1F5F9", highlightText: "#0F172A" },
  { id: "purple", name: "Purple", headerBg: "#5B21B6", highlightBg: "#F5F3FF", highlightText: "#5B21B6" },
] as const;

type ThemeId = (typeof REPORT_THEMES)[number]["id"];

const SYSTEM_FONT =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

function formatIndiaTimestamp(date = new Date()): string {
  const formatted = new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(date);
  return formatted.replace(/\b(am|pm)\b/gi, (m) => m.toUpperCase());
}

function toSafeNumber(raw: string): number {
  if (!raw || raw.trim() === "") return 0;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function getAttachBucket(pct: number): {
  label: string;
  bg: string;
  text: string;
  border: string;
} {
  if (pct > 10) {
    return { label: "Above 10%", bg: "#DCFCE7", text: "#166534", border: "#22C55E" };
  }
  if (pct > 5) {
    return { label: "5-10%", bg: "#DBEAFE", text: "#1E40AF", border: "#3B82F6" };
  }
  return { label: "0-5%", bg: "#FEF3C7", text: "#92400E", border: "#F59E0B" };
}

function emptyReportField(): ReportField {
  return { id: uid("rf"), label: "", type: "Text" };
}

interface SalesInputs {
  lysdt: string;
  tgtQty: string;
  achQty: string;
  totalValue: string;
  vasValue: string;
  cdValue: string;
  accValue: string;
  scoreLabel: string;
}

const BLANK_INPUTS: SalesInputs = {
  lysdt: "",
  tgtQty: "",
  achQty: "",
  totalValue: "",
  vasValue: "",
  cdValue: "",
  accValue: "",
  scoreLabel: "",
};

export default function ReportsPage() {
  const { profile, isAdmin, loading: authLoading } = useAuth();
  const [templates, setTemplates] = useState<ReportTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ text: string; isError?: boolean } | null>(null);

  // Admin Format Builder state (stored in Supabase report_templates)
  const [adminMode, setAdminMode] = useState<"create" | "edit">("create");
  const [selectedEditId, setSelectedEditId] = useState("");
  const [draftTitle, setDraftTitle] = useState("");
  const [draftSubtitle, setDraftSubtitle] = useState("");
  const [draftFields, setDraftFields] = useState<ReportField[]>([]);
  const [showDateStamp, setShowDateStamp] = useState(true);
  const [includeKpi, setIncludeKpi] = useState(true);
  const [saving, setSaving] = useState(false);

  // Member Report Studio state (LOCAL STATE ONLY — NEVER saved to Supabase!)
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [sales, setSales] = useState<SalesInputs>({ ...BLANK_INPUTS });
  const [focusValues, setFocusValues] = useState<Record<string, string>>({});
  const [themeId, setThemeId] = useState<ThemeId>("royal-blue");
  const [liveTimestamp, setLiveTimestamp] = useState(() => formatIndiaTimestamp());
  const [exporting, setExporting] = useState(false);
  const exportRef = useRef<HTMLDivElement>(null);

  // Keep live timestamp fresh every 30s
  useEffect(() => {
    const id = setInterval(() => setLiveTimestamp(formatIndiaTimestamp()), 30000);
    return () => clearInterval(id);
  }, []);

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

  useEffect(() => {
    if (!isAdmin) return;
    if (adminMode === "create") {
      setDraftTitle("");
      setDraftSubtitle("");
      setDraftFields([]);
      setShowDateStamp(true);
      setIncludeKpi(true);
      return;
    }
    const found = templates.find((t) => t.id === selectedEditId);
    if (found) {
      setDraftTitle(found.title);
      setDraftSubtitle(found.subtitle);
      setDraftFields(found.fields.map((f) => ({ ...f })));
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
        setMessage({ text: "Report format updated!" });
      } else {
        const { data, error } = await supabase
          .from("report_templates")
          .insert({ ...payload, created_by: profile.id })
          .select("id")
          .single();
        if (error) throw error;
        setMessage({ text: "Report format created!" });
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
      setMessage({ text: "Report format deleted." });
      setSelectedEditId("");
      setAdminMode("create");
      await loadTemplates();
    }
  }

  function resetMemberForm() {
    setSales({ ...BLANK_INPUTS });
    setFocusValues({});
    setLiveTimestamp(formatIndiaTimestamp());
  }

  async function handleExportPng() {
    if (!exportRef.current) return;
    setExporting(true);
    setMessage(null);

    // Refresh timestamp cleanly right before export
    const exportTime = formatIndiaTimestamp();
    setLiveTimestamp(exportTime);

    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    try {
      const canvas = await html2canvas(exportRef.current, {
        scale: 3,
        useCORS: true,
        backgroundColor: "#FFFFFF",
        width: 600,
        windowWidth: 600,
        logging: false,
      });

      const storeSlug = (profile?.full_name || "store")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-");
      const link = document.createElement("a");
      link.download = `${storeSlug}-report.png`;
      link.href = canvas.toDataURL("image/png");
      link.click();

      // Immediately clear all user input fields for the next entry
      resetMemberForm();
      setMessage({ text: "Report PNG downloaded! Form reset for next entry." });
    } catch {
      setMessage({ text: "Could not generate PNG. Please try again.", isError: true });
    } finally {
      setExporting(false);
    }
  }

  // =================================================================
  // ADMIN VIEW: Create Format / Edit Format (No dummy/hardcoded fields)
  // =================================================================
  if (isAdmin) {
    return (
      <AppShell title="Reports" subtitle="Manage report formats & focus parameters">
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
                  Select Existing Format
                </span>
                {templates.length === 0 ? (
                  <p className="text-[13px] text-[#64748B]">
                    No formats yet. Switch to Create Format first.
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
                      aria-label="Delete format"
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                )}
              </div>
            )}

            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium">Format Title</span>
              <input
                type="text"
                maxLength={120}
                required
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="Enter report format title"
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium">Subtitle (Optional)</span>
              <input
                type="text"
                maxLength={300}
                value={draftSubtitle}
                onChange={(e) => setDraftSubtitle(e.target.value)}
                placeholder="Optional description"
              />
            </label>

            <div className="flex flex-col gap-2 pt-2 border-t border-[#E2E8F0]">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#0F172A]">
                  Focus Parameters (Section 3)
                </span>
                <span className="text-[12px] text-[#64748B] tabular-nums">
                  {draftFields.length} fields
                </span>
              </div>

              {draftFields.length === 0 ? (
                <p className="text-[12px] text-[#64748B] bg-[#F8FAFC] border border-dashed border-[#CBD5E1] rounded-xl p-3 text-center">
                  No focus parameters added yet. Section 3 stays hidden on reports until you add fields.
                </p>
              ) : (
                draftFields.map((f, idx) => (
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
                      placeholder="Focus parameter label"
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
                ))
              )}

              <Button
                type="button"
                variant="outline"
                size="md"
                fullWidth
                className="border-dashed"
                onClick={() => setDraftFields((prev) => [...prev, emptyReportField()])}
              >
                <Plus className="w-4 h-4" />
                <span>Add Focus Parameter</span>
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
                  ? "Update Format"
                  : "Save Format"}
              </span>
            </Button>
          </form>
        </Card>
      </AppShell>
    );
  }

  // =================================================================
  // MEMBER VIEW: Local-Only Live Report Studio + Crisp 600px PNG Export
  // =================================================================
  const activeTemplate = templates.find((t) => t.id === selectedTemplateId) || null;
  const focusFields = (activeTemplate?.fields || []).filter((f) => f.label.trim().length > 0);
  const activeTheme = REPORT_THEMES.find((t) => t.id === themeId) || REPORT_THEMES[0];

  const lysdt = toSafeNumber(sales.lysdt);
  const tgtQty = toSafeNumber(sales.tgtQty);
  const achQty = toSafeNumber(sales.achQty);
  const totalValue = toSafeNumber(sales.totalValue);
  const vasValue = toSafeNumber(sales.vasValue);
  const cdValue = toSafeNumber(sales.cdValue);
  const accValue = toSafeNumber(sales.accValue);

  const achPct = tgtQty > 0 ? Math.round((achQty / tgtQty) * 100) : 0;
  const vasPct = totalValue > 0 ? (vasValue / totalValue) * 100 : 0;
  const cdPct = totalValue > 0 ? (cdValue / totalValue) * 100 : 0;
  const accPct = totalValue > 0 ? (accValue / totalValue) * 100 : 0;
  const totalAttach = vasValue + cdValue + accValue;
  const totalAttachPct = totalValue > 0 ? (totalAttach / totalValue) * 100 : 0;
  const bucket = getAttachBucket(totalAttachPct);

  const storeDisplayName = profile?.full_name || "Store";
  const scoreDisplay = sales.scoreLabel.trim() || liveTimestamp;

  const cellBase: React.CSSProperties = {
    border: "1px solid #CBD5E1",
    padding: "10px 14px",
    fontSize: "13px",
    lineHeight: "1.35",
    color: "#0F172A",
    fontFamily: SYSTEM_FONT,
  };

  const renderReportCard = (fixed600: boolean) => (
    <div
      style={{
        width: fixed600 ? "600px" : "100%",
        backgroundColor: "#FFFFFF",
        fontFamily: SYSTEM_FONT,
        color: "#0F172A",
        border: "1px solid #CBD5E1",
        boxSizing: "border-box",
      }}
    >
      {/* Header Banner */}
      <div
        style={{
          backgroundColor: activeTheme.headerBg,
          color: "#FFFFFF",
          padding: "14px 16px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          flexWrap: fixed600 ? "nowrap" : "wrap",
          fontWeight: 700,
          fontSize: "14px",
        }}
      >
        <div style={{ minWidth: 0 }}>Store Name: {storeDisplayName}</div>
        <div style={{ whiteSpace: "nowrap", fontSize: "13px" }}>
          Score @ {scoreDisplay}
        </div>
      </div>

      <div style={{ padding: "14px", display: "flex", flexDirection: "column", gap: "14px" }}>
        {/* Section 1: Sales & Achievement Table */}
        <table style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed" }}>
          <tbody>
            <tr>
              <td style={{ ...cellBase, width: "42%", fontWeight: 600 }}>LYSDT</td>
              <td style={{ ...cellBase, width: "30%", textAlign: "right", fontWeight: 600 }}>
                {lysdt.toLocaleString("en-IN")}
              </td>
              <td style={{ ...cellBase, width: "28%", backgroundColor: "#F8FAFC" }} />
            </tr>
            <tr>
              <td style={{ ...cellBase, fontWeight: 600 }}>TGT Quantity</td>
              <td style={{ ...cellBase, textAlign: "right", fontWeight: 600 }}>
                {tgtQty.toLocaleString("en-IN")}
              </td>
              <td style={{ ...cellBase, textAlign: "center", fontWeight: 700, backgroundColor: "#F8FAFC" }}>
                : % of ACH
              </td>
            </tr>
            <tr>
              <td style={{ ...cellBase, fontWeight: 600 }}>Ach Quantity</td>
              <td style={{ ...cellBase, textAlign: "right", fontWeight: 600 }}>
                {achQty.toLocaleString("en-IN")}
              </td>
              <td
                style={{
                  ...cellBase,
                  textAlign: "center",
                  fontWeight: 700,
                  fontSize: "15px",
                  backgroundColor: activeTheme.headerBg,
                  color: "#FFFFFF",
                }}
              >
                {achPct}%
              </td>
            </tr>
            <tr>
              <td style={{ ...cellBase, fontWeight: 600 }}>Total Value</td>
              <td style={{ ...cellBase, textAlign: "right", fontWeight: 600 }}>
                {totalValue.toLocaleString("en-IN")}
              </td>
              <td style={{ ...cellBase, backgroundColor: "#F8FAFC" }} />
            </tr>
          </tbody>
        </table>

        {/* Section 2: Attach Parameters Table */}
        <table style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed" }}>
          <thead>
            <tr>
              <th
                style={{
                  ...cellBase,
                  width: "42%",
                  backgroundColor: activeTheme.headerBg,
                  color: "#FFFFFF",
                  textAlign: "left",
                  fontWeight: 700,
                }}
              >
                Parameters
              </th>
              <th
                style={{
                  ...cellBase,
                  width: "30%",
                  backgroundColor: activeTheme.headerBg,
                  color: "#FFFFFF",
                  textAlign: "right",
                  fontWeight: 700,
                }}
              >
                Value
              </th>
              <th
                style={{
                  ...cellBase,
                  width: "28%",
                  backgroundColor: activeTheme.headerBg,
                  color: "#FFFFFF",
                  textAlign: "center",
                  fontWeight: 700,
                }}
              >
                % Attach
              </th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td style={{ ...cellBase, fontWeight: 500 }}>VAS value</td>
              <td style={{ ...cellBase, textAlign: "right" }}>
                {vasValue.toLocaleString("en-IN")}
              </td>
              <td style={{ ...cellBase, textAlign: "center", fontWeight: 600 }}>
                {vasPct.toFixed(1)}%
              </td>
            </tr>
            <tr>
              <td style={{ ...cellBase, fontWeight: 500 }}>CD Value</td>
              <td style={{ ...cellBase, textAlign: "right" }}>
                {cdValue.toLocaleString("en-IN")}
              </td>
              <td style={{ ...cellBase, textAlign: "center", fontWeight: 600 }}>
                {cdPct.toFixed(1)}%
              </td>
            </tr>
            <tr>
              <td style={{ ...cellBase, fontWeight: 500 }}>Acc Value</td>
              <td style={{ ...cellBase, textAlign: "right" }}>
                {accValue.toLocaleString("en-IN")}
              </td>
              <td style={{ ...cellBase, textAlign: "center", fontWeight: 600 }}>
                {accPct.toFixed(1)}%
              </td>
            </tr>
            <tr>
              <td
                style={{
                  ...cellBase,
                  fontWeight: 700,
                  backgroundColor: activeTheme.highlightBg,
                  color: activeTheme.highlightText,
                }}
              >
                Total attach
              </td>
              <td
                style={{
                  ...cellBase,
                  textAlign: "right",
                  fontWeight: 700,
                  backgroundColor: activeTheme.highlightBg,
                  color: activeTheme.highlightText,
                }}
              >
                {totalAttach.toLocaleString("en-IN")}
              </td>
              <td
                style={{
                  ...cellBase,
                  textAlign: "center",
                  fontWeight: 700,
                  backgroundColor: activeTheme.highlightBg,
                  color: activeTheme.highlightText,
                }}
              >
                {totalAttachPct.toFixed(1)}%
              </td>
            </tr>
            <tr>
              <td
                colSpan={3}
                style={{
                  ...cellBase,
                  textAlign: "center",
                  backgroundColor: "#F8FAFC",
                  fontWeight: 600,
                }}
              >
                <span style={{ marginRight: "8px", color: "#334155" }}>
                  % Attach Bucket:
                </span>
                <span
                  style={{
                    display: "inline-block",
                    padding: "3px 12px",
                    borderRadius: "9999px",
                    fontSize: "12px",
                    fontWeight: 700,
                    backgroundColor: bucket.bg,
                    color: bucket.text,
                    border: `1px solid ${bucket.border}`,
                  }}
                >
                  {bucket.label}
                </span>
              </td>
            </tr>
          </tbody>
        </table>

        {/* Section 3: Dynamic Focus Parameters (hidden when Admin hasn't added any) */}
        {focusFields.length > 0 && (
          <table style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed" }}>
            <thead>
              <tr>
                <th
                  style={{
                    ...cellBase,
                    width: "52%",
                    backgroundColor: activeTheme.headerBg,
                    color: "#FFFFFF",
                    textAlign: "left",
                    fontWeight: 700,
                  }}
                >
                  Field (Focus Parameters)
                </th>
                <th
                  style={{
                    ...cellBase,
                    width: "48%",
                    backgroundColor: activeTheme.headerBg,
                    color: "#FFFFFF",
                    textAlign: "right",
                    fontWeight: 700,
                  }}
                >
                  Value
                </th>
              </tr>
            </thead>
            <tbody>
              {focusFields.map((field) => (
                <tr key={field.id}>
                  <td style={{ ...cellBase, fontWeight: 500 }}>{field.label}</td>
                  <td
                    style={{
                      ...cellBase,
                      textAlign: "right",
                      fontWeight: 600,
                      wordBreak: "break-word",
                    }}
                  >
                    {focusValues[field.id]?.trim() || "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );

  return (
    <AppShell title="Reports" subtitle="Local scorecard generator & PNG export">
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

      {/* Inputs Card (Local React state only — never saved to Supabase) */}
      <Card className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[14px] font-semibold text-[#0F172A]">
            Sales &amp; Achievement Data
          </span>
          <span className="text-[12px] text-[#64748B] tabular-nums">{liveTimestamp}</span>
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-[12px] font-medium text-[#475569]">
            Score @ Label (optional — defaults to live timestamp)
          </span>
          <input
            type="text"
            maxLength={60}
            value={sales.scoreLabel}
            onChange={(e) => setSales((s) => ({ ...s, scoreLabel: e.target.value }))}
            placeholder={liveTimestamp}
          />
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-[12px] font-medium text-[#475569]">LYSDT</span>
            <input
              type="number"
              min="0"
              value={sales.lysdt}
              onChange={(e) => setSales((s) => ({ ...s, lysdt: e.target.value }))}
              placeholder="0"
              className="tabular-nums"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[12px] font-medium text-[#475569]">TGT Quantity</span>
            <input
              type="number"
              min="0"
              value={sales.tgtQty}
              onChange={(e) => setSales((s) => ({ ...s, tgtQty: e.target.value }))}
              placeholder="0"
              className="tabular-nums"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[12px] font-medium text-[#475569]">Ach Quantity</span>
            <input
              type="number"
              min="0"
              value={sales.achQty}
              onChange={(e) => setSales((s) => ({ ...s, achQty: e.target.value }))}
              placeholder="0"
              className="tabular-nums"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[12px] font-medium text-[#475569]">Total Value</span>
            <input
              type="number"
              min="0"
              step="any"
              value={sales.totalValue}
              onChange={(e) => setSales((s) => ({ ...s, totalValue: e.target.value }))}
              placeholder="0"
              className="tabular-nums"
            />
          </label>
        </div>

        <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#E2E8F0]">
          <label className="flex flex-col gap-1 min-w-0">
            <span className="text-[12px] font-medium text-[#475569] truncate">VAS value</span>
            <input
              type="number"
              min="0"
              step="any"
              value={sales.vasValue}
              onChange={(e) => setSales((s) => ({ ...s, vasValue: e.target.value }))}
              placeholder="0"
              className="tabular-nums px-2.5"
            />
          </label>
          <label className="flex flex-col gap-1 min-w-0">
            <span className="text-[12px] font-medium text-[#475569] truncate">CD Value</span>
            <input
              type="number"
              min="0"
              step="any"
              value={sales.cdValue}
              onChange={(e) => setSales((s) => ({ ...s, cdValue: e.target.value }))}
              placeholder="0"
              className="tabular-nums px-2.5"
            />
          </label>
          <label className="flex flex-col gap-1 min-w-0">
            <span className="text-[12px] font-medium text-[#475569] truncate">Acc Value</span>
            <input
              type="number"
              min="0"
              step="any"
              value={sales.accValue}
              onChange={(e) => setSales((s) => ({ ...s, accValue: e.target.value }))}
              placeholder="0"
              className="tabular-nums px-2.5"
            />
          </label>
        </div>

        {/* Admin-defined Focus Parameters (hidden if empty) */}
        {!loading && templates.length > 0 && (
          <div className="flex flex-col gap-3 pt-3 border-t border-[#E2E8F0]">
            {templates.length > 1 && (
              <label className="flex flex-col gap-1">
                <span className="text-[12px] font-semibold text-[#0F172A]">
                  Focus Parameter Format
                </span>
                <select
                  value={selectedTemplateId}
                  onChange={(e) => {
                    setSelectedTemplateId(e.target.value);
                    setFocusValues({});
                  }}
                >
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {focusFields.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {focusFields.map((field) => (
                  <label key={field.id} className="flex flex-col gap-1">
                    <span className="text-[12px] font-medium text-[#475569]">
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
                      value={focusValues[field.id] || ""}
                      onChange={(e) =>
                        setFocusValues((prev) => ({
                          ...prev,
                          [field.id]: e.target.value,
                        }))
                      }
                      placeholder={`Enter ${field.label}`}
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Theme Selector */}
      <Card className="flex items-center justify-between gap-3">
        <span className="text-[13px] font-semibold text-[#0F172A]">Header Theme</span>
        <div className="flex items-center gap-2.5">
          {REPORT_THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              title={t.name}
              aria-label={t.name}
              onClick={() => setThemeId(t.id)}
              style={{ backgroundColor: t.headerBg }}
              className={cn(
                "w-7 h-7 rounded-full cursor-pointer transition-transform",
                themeId === t.id
                  ? "ring-2 ring-offset-2 ring-[#0F172A] scale-110"
                  : "opacity-80 hover:opacity-100"
              )}
            />
          ))}
        </div>
      </Card>

      {/* Live Preview */}
      <div className="flex flex-col gap-2">
        <span className="text-[13px] font-semibold text-[#0F172A]">Live Preview</span>
        <div className="overflow-x-auto rounded-lg">{renderReportCard(false)}</div>
      </div>

      {/* Off-screen fixed 600px container for ultra-sharp scale:3 PNG export */}
      <div
        aria-hidden="true"
        style={{ position: "fixed", left: "-9999px", top: 0, width: "600px", background: "#FFFFFF" }}
      >
        <div ref={exportRef}>{renderReportCard(true)}</div>
      </div>

      <Button size="lg" fullWidth onClick={handleExportPng} disabled={exporting}>
        <Download className="w-4 h-4" />
        <span>{exporting ? "Generating crisp PNG..." : "Save Report as PNG"}</span>
      </Button>
    </AppShell>
  );
}
