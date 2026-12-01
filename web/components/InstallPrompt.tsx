import { useEffect, useState } from "react";
import { Icon, useToast } from "../ui";
import { useI18n } from "../lib/i18n";

/** Chromium-only event; not in lib.dom yet. */
interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const DISMISS_KEY = "sk.install.dismissed";
/** Delay so the prompt never competes with first paint. */
const SHOW_AFTER_MS = 3500;

function isStandalone(): boolean {
  if (window.matchMedia?.("(display-mode: standalone)").matches) return true;
  // iOS Safari predates display-mode.
  return (navigator as unknown as { standalone?: boolean }).standalone === true;
}

/** iOS Safari (not Chrome/Firefox on iOS — those can't install anyway). */
function isIosSafari(): boolean {
  const ua = navigator.userAgent;
  if (!/iphone|ipad|ipod/i.test(ua)) return false;
  return !/crios|fxios|edgios/i.test(ua);
}

export default function InstallPrompt() {
  const { t } = useI18n();
  const toast = useToast();
  const [mode, setMode] = useState<"hidden" | "native" | "ios">("hidden");
  const [deferred, setDeferred] = useState<InstallEvent | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (isStandalone()) return;
    try {
      if (localStorage.getItem(DISMISS_KEY)) return;
    } catch {
      /* private mode: fall through and just show it */
    }

    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      setDeferred(event as InstallEvent);
      setMode("native");
    };

    const onInstalled = () => {
      setMode("hidden");
      setDeferred(null);
      try {
        localStorage.setItem(DISMISS_KEY, "1");
      } catch {
        /* ignore */
      }
      toast.push(t("install.done"), "success");
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);

    // iOS never fires beforeinstallprompt, so we can only show instructions.
    const timer = window.setTimeout(() => {
      if (isIosSafari()) setMode((current) => (current === "hidden" ? "ios" : current));
    }, SHOW_AFTER_MS);

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
      window.clearTimeout(timer);
    };
  }, [t, toast]);

  const dismiss = () => {
    setMode("hidden");
    try {
      localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* ignore */
    }
  };

  const install = async () => {
    if (!deferred) return;
    setBusy(true);
    try {
      await deferred.prompt();
      const choice = await deferred.userChoice;
      // The event is single-use, so drop it either way.
      setDeferred(null);
      // `appinstalled` normally fires right after an accept, but remembering
      // here keeps the prompt from nagging if the browser defers the install.
      if (choice.outcome === "accepted") {
        try {
          localStorage.setItem(DISMISS_KEY, "1");
        } catch {
          /* ignore */
        }
      }
      dismiss();
    } catch {
      dismiss();
    } finally {
      setBusy(false);
    }
  };

  if (mode === "hidden") return null;

  return (
    <aside className="install-prompt" role="dialog" aria-label={t("install.title")}>
      <div className="install-icon">
        <Icon name="sparkles" size={17} />
      </div>
      <div className="install-copy">
        <div className="install-title">{t("install.title")}</div>
        <div className="install-body">{mode === "ios" ? t("install.ios") : t("install.body")}</div>
      </div>
      <div className="install-actions">
        {mode === "native" ? (
          <button className="btn btn-sm btn-primary" onClick={install} disabled={busy}>
            {t("install.cta")}
          </button>
        ) : null}
        <button className="btn btn-sm btn-ghost" onClick={dismiss}>
          {t("install.later")}
        </button>
      </div>
      <button className="install-close" onClick={dismiss} aria-label={t("install.later")}>
        <Icon name="close" size={13} />
      </button>
    </aside>
  );
}
