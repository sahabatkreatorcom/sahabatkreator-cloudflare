import React from "react";
import { Icon } from "../ui";
import { useI18n } from "../lib/i18n";

/**
 * The one and only language switcher. Used in the topbar, the mobile "More"
 * sheet and the login screen so the choice is available before signing in.
 */
export default function LanguageSwitch({ full = false }: { full?: boolean }) {
  const { lang, setLang, t } = useI18n();
  return (
    <div className={`lang-switch ${full ? "full" : ""}`} role="group" aria-label={t("lang.label")}>
      <Icon name="globe" size={13.5} />
      <button
        type="button"
        className={`lang-opt ${lang === "en" ? "active" : ""}`}
        onClick={() => setLang("en")}
        aria-pressed={lang === "en"}
        title={t("lang.en")}
      >
        EN
      </button>
      <button
        type="button"
        className={`lang-opt ${lang === "id" ? "active" : ""}`}
        onClick={() => setLang("id")}
        aria-pressed={lang === "id"}
        title={t("lang.id")}
      >
        ID
      </button>
    </div>
  );
}
