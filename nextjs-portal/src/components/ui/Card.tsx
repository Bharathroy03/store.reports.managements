import React from "react";
import { cn } from "@/lib/utils";

export function Card({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      className={cn(
        "bg-white border border-[#E2E8F0] rounded-[16px] p-5 shadow-xs",
        className
      )}
    >
      {children}
    </div>
  );
}
