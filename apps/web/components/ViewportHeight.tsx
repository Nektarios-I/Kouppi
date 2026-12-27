"use client";

import { useEffect } from "react";

/**
 * On iPhones the keyboard covers the page instead of shrinking it. While it is open,
 * --app-h holds the height that is really visible and --app-top how far it moved.
 */
export default function ViewportHeight() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const update = () => {
      const keyboard = vv.scale === 1 && window.innerHeight - vv.height > 120;
      if (keyboard) {
        root.style.setProperty("--app-h", `${vv.height}px`);
        root.style.setProperty("--app-top", `${vv.offsetTop}px`);
      } else {
        root.style.removeProperty("--app-h");
        root.style.removeProperty("--app-top");
      }
    };
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
  return null;
}
