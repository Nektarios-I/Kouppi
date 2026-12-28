"use client";

import { useEffect } from "react";
import { startGreek } from "@/lib/domTranslator";
import { preferredLanguage, useLanguageStore } from "@/lib/i18n";

export default function Translator() {
  const language = useLanguageStore((s) => s.language);
  // After the first render, so that it matches the page the server sent.
  useEffect(() => useLanguageStore.setState({ language: preferredLanguage() }), []);
  useEffect(() => {
    document.documentElement.lang = language;
    if (language === "el") return startGreek(document.body);
  }, [language]);
  return null;
}
