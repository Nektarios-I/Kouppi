"use client";

import { useEffect } from "react";
import { installCrashReporter } from "@/lib/crashReporter";

export default function CrashReporter() {
  useEffect(() => installCrashReporter(), []);
  return null;
}
