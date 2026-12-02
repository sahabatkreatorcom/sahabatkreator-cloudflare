import React, { Suspense, createContext, useCallback, useContext, useEffect, useState } from "react";
import { api } from "./api";
import { Avatar, Icon, Modal, ToastProvider } from "./ui";
import LanguageSwitch from "./components/LanguageSwitch";
import InstallPrompt from "./components/InstallPrompt";
import { I18nProvider, useI18n } from "./lib/i18n";
import { MOBILE_NAV, navFor, navItemFor, type NavItem } from "./lib/nav";
import Login from "./pages/Login";
import Forgot from "./pages/Forgot";
import ResetPassword from "./pages/Reset";
import Dashboard from "./pages/Dashboard";
import Inbox from "./pages/Inbox";
import Contacts from "./pages/Contacts";
import CalendarPage from "./pages/Calendar";
import Posts from "./pages/Posts";
import Channels from "./pages/Channels";
const Flows = React.lazy(() => import("./pages/Flows"));
import Agent from "./pages/Agent";
import Settings from "./pages/Settings";
import Admin from "./pages/Admin";

export interface Me {
  user: { id: string; email: string; name: string; avatar_url?: string | null; is_super_admin?: number };
  tenant: {
    id: string;
    slug: string;
    name: string;
    plan: string;
    status: string;
    timezone: string;
    primaryColor: string;
    accentColor: string;
    logoUrl: string | null;
    hideBranding: boolean;
    trialEndsAt: string | null;
  };
  role: string;
}

export interface Branding {
  appName: string;
  name?: string;
  slug?: string;
  logoUrl?: string | null;
  primaryColor: string;
  accentColor: string;
  loginHeadline?: string;
  supportEmail?: string | null;
  hideBranding?: boolean;
  customCss?: string | null;
}

const AppCtx = createContext<{
  me: Me;
  branding: Branding;
  path: string;
  navigate: (to: string) => void;
  refreshMe: () => Promise<void>;
  logout: () => Promise<void>;
}>(null as any);

export const useApp = () => useContext(AppCtx);

function applyBranding(branding: Branding) {
  const root = document.documentElement;
  root.style.setProperty("--tenant-primary", branding.primaryColor || "#6D5EF8");
  root.style.setProperty("--tenant-accent", branding.accentColor || "#22D3EE");
  document.title = branding.appName || "SahabatKreator";

  if (branding.customCss) {
    let el = document.getElementById("tenant-css") as HTMLStyleElement | null;
    if (!el) {
      el = document.createElement("style");
      el.id = "tenant-css";
      document.head.appendChild(el);
    }
    el.textContent = branding.customCss;
  }
}

function Shell() {
  const { t } = useI18n();
  const [me, setMe] = useState<Me | null>(null);
  const [branding, setBranding] = useState<Branding>({
    appName: "SahabatKreator",
    primaryColor: "#6D5EF8",
    accentColor: "#22D3EE",
  });
  const [loading, setLoading] = useState(true);
  const [path, setPath] = useState(window.location.pathname);
  const [unread, setUnread] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);

  const navigate = useCallback((to: string) => {
    setMoreOpen(false);
    if (to === window.location.pathname) return;
    window.history.pushState({}, "", to);
    setPath(to);
    document.querySelector(".content")?.scrollTo({ top: 0 });
  }, []);

  const refreshMe = useCallback(async () => {
    const data = await api<Me>("/api/auth/me");
    setMe(data.user && data.tenant ? (data as Me) : null);
  }, []);

  const logout = useCallback(async () => {
    await api("/api/auth/logout", { method: "POST" });
    setMe(null);
    navigate("/");
  }, [navigate]);

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [brand, session] = await Promise.all([
          api<Branding>("/api/auth/branding").catch(() => null),
          api<Me>("/api/auth/me"),
        ]);
        if (brand) {
          setBranding(brand);
          applyBranding(brand);
        }
        setMe(session.user && session.tenant ? (session as Me) : null);
      } catch {
        setMe(null);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  // Unread badge, refreshed on navigation and every 45s.
  useEffect(() => {
    if (!me) return;
    let cancelled = false;
    const load = async () => {
      try {
        const data = await api<{ counts: { unread: number } }>("/api/inbox?limit=1");
        if (!cancelled) setUnread(data.counts?.unread ?? 0);
      } catch {
        /* ignore */
      }
    };
    load();
    const timer = setInterval(load, 45000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [me, path]);

  // A non-operator who lands on /admin is sent back to the dashboard. Without
  // this the page would render Overview while the topbar still said "Admin
  // console", because the title comes from the URL.
  useEffect(() => {
    if (me && path === "/admin" && !me.user.is_super_admin) {
      window.history.replaceState({}, "", "/");
      setPath("/");
    }
  }, [me, path]);

  if (loading) {
    return (
      <div className="loading-screen">
        <div className="spinner" />
        <span className="small">{t("app.loading")}</span>
      </div>
    );
  }

  // Public auth screens. They must render before the session gate below: someone
  // following a reset link is, by definition, signed out.
  if (path === "/forgot") {
    return (
      <Forgot
        branding={branding}
        onBack={() => {
          window.history.pushState({}, "", "/");
          setPath("/");
        }}
      />
    );
  }

  if (path === "/reset") {
    return (
      <ResetPassword
        branding={branding}
        onBack={() => {
          // Drop the token from the address bar so a refresh cannot replay it.
          window.history.replaceState({}, "", "/");
          setPath("/");
        }}
      />
    );
  }

  if (!me) {
    return (
      <Login
        branding={branding}
        onForgot={() => {
          window.history.pushState({}, "", "/forgot");
          setPath("/forgot");
        }}
        onDone={async () => {
          await refreshMe();
          navigate("/");
        }}
      />
    );
  }

  const isSuperAdmin = !!me.user.is_super_admin;
  // Title/nav must agree with the redirect above even on the first frame.
  const current = navItemFor(path === "/admin" && !isSuperAdmin ? "/" : path);
  const navGroups = navFor(isSuperAdmin);
  const page = (() => {
    switch (path) {
      case "/inbox":
        return <Inbox />;
      case "/contacts":
        return <Contacts />;
      case "/calendar":
        return <CalendarPage />;
      case "/posts":
        return <Posts />;
      case "/channels":
        return <Channels />;
      case "/flows":
        return <Flows />;
      case "/agent":
        return <Agent />;
      case "/settings":
        return <Settings />;
      case "/admin":
        // Belt and braces: the server rejects non-operators anyway, but a stale
        // `me` must never render the console shell.
        return isSuperAdmin ? <Admin /> : <Dashboard />;
      default:
        return <Dashboard />;
    }
  })();

  const isFlush = path === "/inbox";
  const inMobileBar = MOBILE_NAV.some((item) => item.path === path);

  const renderNavButton = (item: NavItem, variant: "sidebar" | "sheet") => (
    <button
      key={item.path}
      className={`${variant === "sidebar" ? "nav-item" : "sheet-item"} ${path === item.path ? "active" : ""}`}
      onClick={() => navigate(item.path)}
    >
      <Icon name={item.icon} size={variant === "sidebar" ? 16.5 : 18} />
      <span className="truncate">{t(item.labelKey)}</span>
      {item.badge === "unread" && unread > 0 && <span className="nav-badge">{unread}</span>}
    </button>
  );

  return (
    <AppCtx.Provider value={{ me, branding, path, navigate, refreshMe, logout }}>
      <div className="app-shell">
        <aside className="sidebar">
          <div className="brand">
            <div className="brand-mark">
              {branding.logoUrl ? (
                <img src={branding.logoUrl} alt="" />
              ) : (
                (branding.appName ?? "S").slice(0, 1).toUpperCase()
              )}
            </div>
            <div className="brand-text">
              <div className="brand-name">{branding.appName}</div>
              <div className="brand-plan">
                {me.tenant.plan} · {me.role}
              </div>
            </div>
          </div>

          {navGroups.map((group) => (
            <div key={group.id}>
              <div className="nav-section">{t(group.sectionKey)}</div>
              {group.items.map((item) => renderNavButton(item, "sidebar"))}
            </div>
          ))}

          <div className="sidebar-footer">
            <div className="user-chip" onClick={() => navigate("/settings")}>
              <Avatar name={me.user.name} src={me.user.avatar_url} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="truncate" style={{ fontSize: 12.5, fontWeight: 600 }}>
                  {me.user.name}
                </div>
                <div className="truncate tiny muted">{me.user.email}</div>
              </div>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                onClick={(e) => {
                  e.stopPropagation();
                  logout();
                }}
                title={t("app.logout")}
              >
                <Icon name="logout" size={14} />
              </button>
            </div>
          </div>
        </aside>

        <main className="main">
          <header className="topbar">
            <div style={{ minWidth: 0 }}>
              <h1 className="truncate">{t(current.titleKey)}</h1>
              <div className="topbar-sub truncate">{t(current.subKey)}</div>
            </div>
            <div className="spacer" />
            <div className="row topbar-actions" style={{ gap: 6 }}>
              <div className="topbar-lang">
                <LanguageSwitch />
              </div>
              <button
                className="btn btn-sm"
                onClick={() => {
                  if (path !== "/calendar" && path !== "/posts") navigate("/calendar");
                  setTimeout(() => window.dispatchEvent(new Event("sk:new-post")), 90);
                }}
              >
                <Icon name="plus" size={14} /> <span className="hide-sm">{t("app.newPost")}</span>
              </button>
              <button className="btn btn-sm btn-ghost btn-icon" title={t("app.notifications")}>
                <Icon name="bell" size={16} />
              </button>
            </div>
          </header>

          <div className={`content ${isFlush ? "flush" : ""}`}>
            <Suspense fallback={<div className="center-fill"><div className="spinner" /></div>}>{page}</Suspense>
          </div>
        </main>

        {/* Mobile bottom bar — same NAV source, filtered by `mobile: true`. */}
        <nav className="bottom-nav" aria-label="Primary">
          {MOBILE_NAV.map((item) => (
            <button
              key={item.path}
              className={`bottom-item ${path === item.path ? "active" : ""}`}
              onClick={() => navigate(item.path)}
            >
              <span className="bottom-icon">
                <Icon name={item.icon} size={19} />
                {item.badge === "unread" && unread > 0 && <span className="bottom-dot" />}
              </span>
              <span className="bottom-label">{t(item.labelKey)}</span>
            </button>
          ))}
          <button
            className={`bottom-item ${!inMobileBar ? "active" : ""}`}
            onClick={() => setMoreOpen(true)}
            aria-expanded={moreOpen}
          >
            <span className="bottom-icon">
              <Icon name="more" size={19} />
            </span>
            <span className="bottom-label">{t("nav.more")}</span>
          </button>
        </nav>

        <Modal open={moreOpen} title={t("nav.moreMenu")} onClose={() => setMoreOpen(false)}>
          <div className="sheet-list">
            {navGroups
              .flatMap((group) => group.items)
              .filter((item) => !item.mobile)
              .map((item) => renderNavButton(item, "sheet"))}
          </div>
          <div className="sheet-divider" />
          <div className="sheet-row">
            <span className="small muted">{t("lang.label")}</span>
            <LanguageSwitch full />
          </div>
          <div className="sheet-row">
            <div className="row" style={{ gap: 9, minWidth: 0 }}>
              <Avatar name={me.user.name} src={me.user.avatar_url} />
              <div style={{ minWidth: 0 }}>
                <div className="truncate small" style={{ fontWeight: 600 }}>
                  {me.user.name}
                </div>
                <div className="truncate tiny muted">{me.user.email}</div>
              </div>
            </div>
            <button className="btn btn-sm btn-ghost" onClick={() => logout()}>
              <Icon name="logout" size={14} /> {t("app.logout")}
            </button>
          </div>
        </Modal>

        <InstallPrompt />
      </div>
    </AppCtx.Provider>
  );
}

export default function App() {
  return (
    <I18nProvider>
      <ToastProvider>
        <Shell />
      </ToastProvider>
    </I18nProvider>
  );
}
