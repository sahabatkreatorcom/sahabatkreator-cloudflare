// React binding for the i18n core.
//
// `useI18n()` is the only thing components need: it returns the active
// language, a setter, and the `t()` function. The provider re-renders its
// subtree on change so every formatter (numbers, dates) recomputes too.

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  detectLang,
  getLang,
  setLang as setLangModule,
  t as translate,
  type Lang,
  type TVars,
} from "./i18n-core";

// Align module state with the persisted choice before the first render.
if (typeof window !== "undefined") {
  setLangModule(detectLang());
}

interface I18nValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  toggle: () => void;
  t: (key: string, vars?: TVars) => string;
}

const I18nCtx = createContext<I18nValue>({
  lang: getLang(),
  setLang: () => undefined,
  toggle: () => undefined,
  t: translate,
});

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => detectLang());

  useEffect(() => {
    setLangModule(lang);
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = useCallback((next: Lang) => {
    setLangModule(next);
    setLangState(next);
    document.documentElement.lang = next;
  }, []);

  const toggle = useCallback(() => {
    setLang(getLang() === "en" ? "id" : "en");
  }, [setLang]);

  const value = useMemo<I18nValue>(
    () => ({ lang, setLang, toggle, t: (key: string, vars?: TVars) => translate(key, vars) }),
    [lang, setLang, toggle],
  );

  return <I18nCtx.Provider value={value}>{children}</I18nCtx.Provider>;
}

export function useI18n(): I18nValue {
  return useContext(I18nCtx);
}

export { LANGS, registerKeys, hasKey } from "./i18n-core";
export type { Lang } from "./i18n-core";
