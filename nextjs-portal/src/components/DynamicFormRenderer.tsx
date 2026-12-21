"use client";

import React, { useState } from "react";
import type { FormField } from "@/lib/types";
import { Button } from "./ui/Button";

interface DynamicFormRendererProps {
  fields: FormField[];
  submitLabel?: string;
  submitting?: boolean;
  onSubmit: (answers: Record<string, string | boolean>) => Promise<void> | void;
}

export function DynamicFormRenderer({
  fields,
  submitLabel = "Submit Response",
  submitting = false,
  onSubmit,
}: DynamicFormRendererProps) {
  const [values, setValues] = useState<Record<string, string | boolean>>(() => {
    const initial: Record<string, string | boolean> = {};
    fields.forEach((f) => {
      initial[f.id] = f.type === "Checkbox" ? false : "";
    });
    return initial;
  });
  const [error, setError] = useState<string>("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    for (const field of fields) {
      const val = values[field.id];
      if (field.required) {
        if (field.type === "Checkbox" && val !== true) {
          setError(`Please check "${field.label}" to continue.`);
          return;
        }
        if (field.type !== "Checkbox" && String(val || "").trim() === "") {
          setError(`"${field.label}" is required.`);
          return;
        }
      }
      if (field.type === "Number" && String(val || "").trim() !== "") {
        if (!Number.isFinite(Number(val))) {
          setError(`Enter a valid number for "${field.label}".`);
          return;
        }
      }
    }

    await onSubmit(values);
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
      {fields.map((field) => (
        <div key={field.id} className="flex flex-col gap-1.5">
          {field.type === "Checkbox" ? (
            <label className="flex items-start gap-3 p-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(values[field.id])}
                onChange={(e) =>
                  setValues((prev) => ({ ...prev, [field.id]: e.target.checked }))
                }
                className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1] text-[#2563EB] focus:ring-[#2563EB]"
              />
              <span className="text-[14px] font-medium text-[#0F172A]">
                {field.label}
                {field.required && <span className="text-[#DC2626] ml-1">*</span>}
              </span>
            </label>
          ) : (
            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium text-[#0F172A]">
                {field.label}
                {field.required && <span className="text-[#DC2626] ml-1">*</span>}
              </span>

              {field.type === "Short Text" && (
                <input
                  type="text"
                  maxLength={1000}
                  value={String(values[field.id] || "")}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, [field.id]: e.target.value }))
                  }
                  placeholder="Enter your answer"
                />
              )}

              {field.type === "Number" && (
                <input
                  type="number"
                  step="any"
                  value={String(values[field.id] || "")}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, [field.id]: e.target.value }))
                  }
                  placeholder="0"
                  className="tabular-nums"
                />
              )}

              {field.type === "Date" && (
                <input
                  type="date"
                  value={String(values[field.id] || "")}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, [field.id]: e.target.value }))
                  }
                />
              )}

              {field.type === "Dropdown" && (
                <select
                  value={String(values[field.id] || "")}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, [field.id]: e.target.value }))
                  }
                >
                  <option value="">Select an option...</option>
                  {(field.options || []).map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              )}
            </label>
          )}
        </div>
      ))}

      {error && (
        <p role="alert" className="text-[13px] text-[#DC2626] font-medium">
          {error}
        </p>
      )}

      <Button type="submit" size="lg" fullWidth disabled={submitting}>
        {submitting ? "Submitting..." : submitLabel}
      </Button>
    </form>
  );
}
