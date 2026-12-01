// Navigation — the single source of truth.
//
// The sidebar (desktop), the bottom bar (mobile) and the "More" sheet are all
// rendered from `NAV`. To add a page you add one entry here; nothing else needs
// to know about it. Labels are dictionary keys, never literal copy.

export interface NavItem {
  path: string;
  /** i18n key for the label — resolved at render time. */
  labelKey: string;
  /** i18n key for the page title shown in the topbar. */
  titleKey: string;
  /** i18n key for the topbar subtitle. */
  subKey: string;
  icon: string;
  /** Shows the unread counter badge. */
  badge?: "unread";
  /** Pin to the mobile bottom bar (max 4 + "More"). */
  mobile?: boolean;
  /** Only rendered for platform operators (`user.is_super_admin`). */
  superAdminOnly?: boolean;
}

export interface NavGroup {
  id: string;
  sectionKey: string;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  {
    id: "workspace",
    sectionKey: "nav.workspace",
    items: [
      {
        path: "/",
        labelKey: "nav.overview",
        titleKey: "page.overview.title",
        subKey: "page.overview.sub",
        icon: "dashboard",
        mobile: true,
      },
      {
        path: "/inbox",
        labelKey: "nav.inbox",
        titleKey: "page.inbox.title",
        subKey: "page.inbox.sub",
        icon: "inbox",
        badge: "unread",
        mobile: true,
      },
      {
        path: "/contacts",
        labelKey: "nav.contacts",
        titleKey: "page.contacts.title",
        subKey: "page.contacts.sub",
        icon: "users",
      },
    ],
  },
  {
    id: "content",
    sectionKey: "nav.content",
    items: [
      {
        path: "/calendar",
        labelKey: "nav.calendar",
        titleKey: "page.calendar.title",
        subKey: "page.calendar.sub",
        icon: "calendar",
      },
      {
        path: "/posts",
        labelKey: "nav.posts",
        titleKey: "page.posts.title",
        subKey: "page.posts.sub",
        icon: "send",
        mobile: true,
      },
      {
        path: "/channels",
        labelKey: "nav.channels",
        titleKey: "page.channels.title",
        subKey: "page.channels.sub",
        icon: "share",
      },
    ],
  },
  {
    id: "automation",
    sectionKey: "nav.automation",
    items: [
      {
        path: "/flows",
        labelKey: "nav.flows",
        titleKey: "page.flows.title",
        subKey: "page.flows.sub",
        icon: "flow",
        mobile: true,
      },
      {
        path: "/agent",
        labelKey: "nav.agent",
        titleKey: "page.agent.title",
        subKey: "page.agent.sub",
        icon: "sparkles",
      },
      {
        path: "/settings",
        labelKey: "nav.settings",
        titleKey: "page.settings.title",
        subKey: "page.settings.sub",
        icon: "settings",
      },
    ],
  },
  {
    // Operator console. Hidden from every tenant user; `superAdminOnly` items are
    // stripped by `navFor()` unless the signed-in account carries the flag.
    id: "platform",
    sectionKey: "nav.platform",
    items: [
      {
        path: "/admin",
        labelKey: "nav.admin",
        titleKey: "page.admin.title",
        subKey: "page.admin.sub",
        icon: "shield",
        superAdminOnly: true,
      },
    ],
  },
];

export const NAV_FLAT: NavItem[] = NAV.flatMap((group) => group.items);

/** Nav groups visible to the current account, with empty groups removed. */
export function navFor(isSuperAdmin: boolean): NavGroup[] {
  return NAV.map((group) => ({
    ...group,
    items: group.items.filter((item) => !item.superAdminOnly || isSuperAdmin),
  })).filter((group) => group.items.length > 0);
}

/** Items pinned to the mobile bottom bar, in config order. */
export const MOBILE_NAV: NavItem[] = NAV_FLAT.filter((item) => item.mobile);

export function navItemFor(path: string): NavItem {
  return NAV_FLAT.find((item) => item.path === path) ?? NAV_FLAT[0];
}
