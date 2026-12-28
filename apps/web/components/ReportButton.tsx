"use client";

import dynamic from "next/dynamic";
import { useState, type ReactNode } from "react";

const ReportDialog = dynamic(() => import("./ReportDialog"), { ssr: false });

export default function ReportButton({ className, children = "Report a problem" }: { className?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        {children}
      </button>
      {open && <ReportDialog onClose={() => setOpen(false)} />}
    </>
  );
}
