"use client";

import React from "react";
import { cn } from "@/lib/utils";

type ButtonVariant = "primary" | "secondary" | "outline" | "danger" | "ghost";
type ButtonSize = "sm" | "md" | "lg";

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
}

const variantStyles: Record<ButtonVariant, string> = {
  primary: "bg-[#2563EB] text-white hover:bg-[#1D4ED8] border-transparent shadow-sm",
  secondary: "bg-white text-[#0F172A] border-[#E2E8F0] hover:bg-[#F1F5F9]",
  outline: "bg-white text-[#2563EB] border-[#CBD5E1] hover:bg-[#EFF6FF] hover:border-[#2563EB]",
  danger: "bg-[#DC2626] text-white hover:bg-[#B91C1C] border-transparent",
  ghost: "bg-transparent text-[#475569] border-transparent hover:bg-[#F1F5F9] hover:text-[#0F172A]",
};

const sizeStyles: Record<ButtonSize, string> = {
  sm: "min-h-[36px] px-3 text-[13px] rounded-xl",
  md: "min-h-[42px] px-4 text-[14px] rounded-xl",
  lg: "min-h-[46px] px-5 text-[14px] rounded-2xl",
};

export function Button({
  variant = "primary",
  size = "md",
  fullWidth = false,
  className,
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      className={cn(
        "inline-flex items-center justify-center gap-1.5 border font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed",
        variantStyles[variant],
        sizeStyles[size],
        fullWidth && "w-full",
        className
      )}
    />
  );
}
