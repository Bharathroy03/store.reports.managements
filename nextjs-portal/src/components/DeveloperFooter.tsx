import React from "react";

interface DeveloperFooterProps {
  withBottomNavOffset?: boolean;
}

export function DeveloperFooter({ withBottomNavOffset = false }: DeveloperFooterProps) {
  return (
    <footer
      className={`w-full border-t border-[#E2E8F0] py-4 px-4 text-center text-[11.5px] leading-relaxed text-[#64748B] ${
        withBottomNavOffset ? "mb-16" : "mt-6 max-w-md"
      }`}
    >
      <p>
        Designed &amp; Developed by <strong className="font-semibold text-[#475569]">Bharath Kumar</strong>
      </p>
      <p className="mt-0.5 flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5">
        <a
          href="https://hreeem.com"
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-[#2563EB] hover:underline transition-colors"
        >
          www.hreeem.com
        </a>
        <span aria-hidden="true">|</span>
        <a
          href="mailto:support@hreeem.com"
          className="hover:text-[#2563EB] hover:underline transition-colors"
        >
          support@hreeem.com
        </a>
      </p>
      <p className="mt-0.5 flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5">
        <a
          href="tel:+917975774472"
          className="hover:text-[#2563EB] hover:underline transition-colors"
        >
          Mobile: 7975774472
        </a>
        <span aria-hidden="true">|</span>
        <a
          href="https://wa.me/918453036381"
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-[#2563EB] hover:underline transition-colors"
        >
          WhatsApp: 8453036381
        </a>
      </p>
      <p className="mt-1 text-[11px]">© 2026 HREEEM. All rights reserved.</p>
    </footer>
  );
}
