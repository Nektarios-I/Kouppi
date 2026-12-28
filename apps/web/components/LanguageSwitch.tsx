"use client";

import { useLanguageStore, type Language } from "@/lib/i18n";

const LANGUAGES: { id: Language; name: string }[] = [
  { id: "el", name: "Ελληνικά" },
  { id: "en", name: "English" },
];

export default function LanguageSwitch({ className = "" }: { className?: string }) {
  const { language, setLanguage } = useLanguageStore();
  return (
    <div role="group" aria-label="Language" className={`language-switch font-ui ${className}`}>
      {LANGUAGES.map(({ id, name }) => (
        <button key={id} type="button" lang={id} translate="no" aria-pressed={language === id} onClick={() => setLanguage(id)}>
          {name}
        </button>
      ))}
    </div>
  );
}
