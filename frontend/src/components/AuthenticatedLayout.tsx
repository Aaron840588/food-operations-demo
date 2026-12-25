"use client";

import React, { useState, useEffect, useRef } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import packageMetadata from "../../package.json";
import { api, clearFinancialCaches, getAccessToken } from "@/lib/api";
import { PUBLIC_DEMO, demoRole } from "@/lib/demoWorkspace";
import {
  APP_UPDATE_TIMESTAMP_KEY,
  compareAppUpdate,
  parseAppVersionResponse,
} from "@/lib/appVersion";
import {
  SESSION_REFRESH_TIMEOUT_MS,
  SessionRefreshTimeoutError,
  isSessionRefreshUnreachableError,
} from "@/lib/sessionRefresh";
import {
  getAuthenticatedHomePath,
  getRoleRouteRedirect,
  isPublicRoute,
  isRouteAllowedForRole,
} from "@/lib/routeAccess";
import {
  ChartColumn,
  LayoutDashboard,
  ChefHat,
  CalendarRange,
  Truck,
  Receipt,
  Package,
  ClipboardCheck,
  Clock3,
  Menu,
  X,
  LogOut,
  Settings,
  Bell,
  UserCheck,
  Store,
  BookOpen,
  Search,
  Loader2,
  Edit3,
  CircleCheck,
  PanelLeftClose,
  PanelLeftOpen,
  BarChart3,
} from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";

interface LayoutClientProps {
  children: React.ReactNode;
}

const NAV_SECTIONS = [
  {
    title: "Overview",
    items: [
      { name: "Dashboard", path: "/", icon: LayoutDashboard },
      { name: "Product Analytics", path: "/analytics", icon: BarChart3 },
      ...(PUBLIC_DEMO ? [{ name: "Sales reports", path: "/reports", icon: ChartColumn }] : []),
    ]
  },
  {
    title: "Sales & Orders",
    items: [
      { name: "Pre-Orders", path: "/preorders", icon: Clock3 },
      { name: "Consignment", path: "/consignment", icon: Truck },
      { name: "Wholesale POS", path: "/resellers", icon: Receipt },
      { name: "Market Events", path: "/market-events", icon: Store },
      { name: "Books of Accounts", path: "/books", icon: BookOpen },
    ]
  },
  {
    title: "Operations",
    items: [
      { name: "Production Planner", path: "/planner", icon: CalendarRange },
      { name: "Inventory", path: "/inventory", icon: Package },
      { name: "Facility Tasks", path: "/tasks", icon: ClipboardCheck },
      { name: "Timesheets", path: "/timesheets", icon: Clock3 }
    ]
  },
  {
    title: "Management",
    ownerOnly: true,
    items: [
      { name: "Recipes & Costing", path: "/recipes", icon: ChefHat },
      { name: "Settings & Users", path: "/settings", icon: Settings }
    ]
  }
];

interface ActionCenterItem {
  label: string;
  count: number;
  path: string;
  tone: "warning" | "danger" | "info";
}

const SHEET_AUTO_CHECK_STORAGE_KEY = "hh_sheet_auto_check_started_at";

export default function LayoutClient({ children }: LayoutClientProps) {
  const pathname = usePathname();
  const isPublicPage = isPublicRoute(pathname);
  const router = useRouter();
  const { showToast } = useToast();
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return localStorage.getItem("hh_sidebar_collapsed") === "true";
    } catch {
      return false;
    }
  });

  const toggleSidebar = () => {
    setIsSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("hh_sidebar_collapsed", String(next));
      } catch {
        // Ignore storage block
      }
      return next;
    });
  };
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [sessionVerified, setSessionVerified] = useState(false);
  const [userRole, setUserRole] = useState<string | null>(null);
  const [userName, setUserName] = useState<string | null>(null);
  const [userDisplayName, setUserDisplayName] = useState<string | null>(null);
  const [isEditProfileOpen, setIsEditProfileOpen] = useState(false);
  const [profileDisplayNameInput, setProfileDisplayNameInput] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [authCheckTimeout, setAuthCheckTimeout] = useState(false);

  const handleOpenEditProfile = () => {
    setProfileDisplayNameInput(userDisplayName || userName || "");
    setIsEditProfileOpen(true);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileDisplayNameInput.trim()) return;
    setSavingProfile(true);
    try {
      await api.updateUserProfile({ display_name: profileDisplayNameInput.trim() });
      setUserDisplayName(profileDisplayNameInput.trim());
      localStorage.setItem("hh_user_display_name", profileDisplayNameInput.trim());
      setIsEditProfileOpen(false);
    } catch (err: unknown) {
      alert(`Error updating profile: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingProfile(false);
    }
  };
  const [appVersion, setAppVersion] = useState(packageMetadata.version);
  const [isOnline, setIsOnline] = useState(true);
  const [discardedLegacyActions, setDiscardedLegacyActions] = useState(0);
  const [pendingUpdateTimestamp, setPendingUpdateTimestamp] = useState<string | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);

  const applyPendingUpdate = () => {
    if (!pendingUpdateTimestamp) return;
    try {
      localStorage.setItem(APP_UPDATE_TIMESTAMP_KEY, pendingUpdateTimestamp);
    } catch {}
    window.location.reload();
  };
  const [isCmdOpen, setIsCmdOpen] = useState(false);
  const [cmdSearch, setCmdSearch] = useState("");
  const [selectedCmdIdx, setSelectedCmdIdx] = useState(0);
  const [isActionCenterOpen, setIsActionCenterOpen] = useState(false);
  const [actionCenterLoading, setActionCenterLoading] = useState(false);
  const [actionCenterItems, setActionCenterItems] = useState<ActionCenterItem[]>([]);
  const [actionCenterError, setActionCenterError] = useState<string | null>(null);
  const mobileDrawerRef = useRef<HTMLElement>(null);
  const mobileCloseRef = useRef<HTMLButtonElement>(null);
  const actionCenterCloseRef = useRef<HTMLButtonElement>(null);

  const categories = NAV_SECTIONS
    .filter(section => !section.ownerOnly || userRole === "owner")
    .map(section => ({
      ...section,
      items: section.items.filter(item => isRouteAllowedForRole(userRole, item.path)),
    }))
    .filter(section => section.items.length > 0);

  // Command Palette Items
  const allCommands = categories.flatMap(category => category.items).map(item => ({
    ...item,
    name: `Open ${item.name}`
  }));

  const filteredCommands = allCommands.filter(cmd =>
    cmd.name.toLowerCase().includes(cmdSearch.toLowerCase())
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIsCmdOpen(prev => !prev);
        setCmdSearch("");
        setSelectedCmdIdx(0);
      } else if (e.key === "Escape") {
        setIsCmdOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [userRole]);

  useEffect(() => {
    if (!isMobileOpen) return;

    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    mobileCloseRef.current?.focus();

    const handleDrawerKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setIsMobileOpen(false);
        return;
      }

      if (event.key !== "Tab") return;
      const focusable = mobileDrawerRef.current?.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleDrawerKeyDown);
    return () => {
      window.removeEventListener("keydown", handleDrawerKeyDown);
      previouslyFocused?.focus();
    };
  }, [isMobileOpen]);

  useEffect(() => {
    if (!isActionCenterOpen) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    actionCenterCloseRef.current?.focus();
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setIsActionCenterOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("keydown", closeOnEscape);
      previouslyFocused?.focus();
    };
  }, [isActionCenterOpen]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (PUBLIC_DEMO) return;
    api.syncOfflineChanges()
      .then((result) => setDiscardedLegacyActions(result.discarded))
      .catch((error) => console.error("Unable to sanitize the retired offline queue:", error));
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined") {
      queueMicrotask(() => {
        setIsOnline(navigator.onLine);
      });

      const handleOnline = () => {
        setIsOnline(true);
      };
      const handleOffline = () => setIsOnline(false);

      window.addEventListener("online", handleOnline);
      window.addEventListener("offline", handleOffline);

      return () => {
        window.removeEventListener("online", handleOnline);
        window.removeEventListener("offline", handleOffline);
      };
    }
  }, []);

  useEffect(() => {
    if (PUBLIC_DEMO) return;
    // Programmatic cleanup of old Service Workers to prevent cache/hydration transition loops on laptop
    if (typeof window !== "undefined" && 'serviceWorker' in navigator) {
      try {
        const hasCleared = localStorage.getItem("hh_sw_cleared_v10");
        if (!hasCleared) {
          navigator.serviceWorker.getRegistrations().then(registrations => {
            if (registrations.length > 0) {
              Promise.all(registrations.map(r => r.unregister())).then(() => {
                console.log("Stale Service Worker purged successfully.");
                try { localStorage.setItem("hh_sw_cleared_v10", "true"); } catch {}
                window.location.reload();
              });
            } else {
              try { localStorage.setItem("hh_sw_cleared_v10", "true"); } catch {}
            }
          });
        }
      } catch (e) {
        console.warn("Storage check failed:", e);
      }
    }
  }, []);

  useEffect(() => {
    if (PUBLIC_DEMO) return;
    if (typeof window === "undefined") return;

    // Purge obsolete service worker caches from previous versions
    const swClearedKey = "hh_sw_cleared_v11";
    if (!localStorage.getItem(swClearedKey)) {
      if ("caches" in window) {
        caches.keys().then((names) => {
          names.forEach((name) => caches.delete(name));
        });
      }
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.getRegistrations().then((registrations) => {
          registrations.forEach((reg) => reg.update().catch(() => {}));
        });
      }
      localStorage.setItem(swClearedKey, "true");
    }

    const handleChunkError = (event: ErrorEvent | PromiseRejectionEvent) => {
      const error = "error" in event ? event.error : (event as PromiseRejectionEvent).reason;
      const message = error?.message || String(error || "");
      if (
        message.includes("Failed to load chunk") ||
        message.includes("ChunkLoadError") ||
        message.includes("Loading chunk")
      ) {
        const reloadKey = "hh_chunk_reload_attempted";
        const lastReload = sessionStorage.getItem(reloadKey);
        const now = Date.now();
        if (!lastReload || now - parseInt(lastReload, 10) > 15000) {
          sessionStorage.setItem(reloadKey, String(now));
          console.warn("[LayoutClient] Stale chunk detected after deployment. Purging caches and reloading...", message);
          if (typeof caches !== "undefined") {
            caches.keys().then((names) => Promise.all(names.map((n) => caches.delete(n)))).finally(() => {
              window.location.reload();
            });
          } else {
            window.location.reload();
          }
        }
      }
    };

    window.addEventListener("error", handleChunkError);
    window.addEventListener("unhandledrejection", handleChunkError);
    return () => {
      window.removeEventListener("error", handleChunkError);
      window.removeEventListener("unhandledrejection", handleChunkError);
    };
  }, []);

  useEffect(() => {
    if ('serviceWorker' in navigator && 'PushManager' in window) {
      navigator.serviceWorker.register('/sw.js')
        .then(reg => {
          console.log('Service Worker registered:', reg);
          // Force update check on load to clear old caches
          reg.update().catch(() => {});
        })
        .catch(err => {
          console.error('Service Worker registration failed:', err);
        });
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;

    if (PUBLIC_DEMO) return;
    // Never reload automatically: a forced reload would wipe an in-progress
    // POS cart, closeout count, or form. Offer the update and let staff choose.
    const checkAppVersion = async () => {
      try {
        const data = parseAppVersionResponse(await api.getAppVersion());
        if (!data) return;
        setAppVersion(data.version);
        const localTimestamp = localStorage.getItem(APP_UPDATE_TIMESTAMP_KEY);
        const status = compareAppUpdate(localTimestamp, data.update_timestamp);
        if (status === "baseline") {
          localStorage.setItem(APP_UPDATE_TIMESTAMP_KEY, data.update_timestamp);
        } else if (status === "update-available") {
          setPendingUpdateTimestamp(data.update_timestamp);
        }
      } catch (e) {
        console.warn("[Version Check] Failed to query application version:", e);
      }
    };

    void checkAppVersion();

    const intervalId = setInterval(checkAppVersion, 30000);
    return () => clearInterval(intervalId);
  }, []);

  const openCommandPalette = () => {
    setCmdSearch("");
    setSelectedCmdIdx(0);
    setIsCmdOpen(true);
  };

  const openActionCenter = async () => {
    setIsActionCenterOpen(true);
    setActionCenterLoading(true);
    setActionCenterError(null);
    try {
      const summary = await api.getDashboardSummary();
      const nextItems: ActionCenterItem[] = [
        { label: userRole === "owner" ? "Pending timesheet approvals" : "Your pending timesheets", count: summary.pending_timesheets_count || 0, path: "/timesheets", tone: "warning" },
        { label: "Low-stock items", count: summary.low_stock?.length || 0, path: "/inventory", tone: "danger" },
        { label: "Expiring ingredient batches", count: summary.expiring_batches?.length || 0, path: "/inventory", tone: "warning" },
        { label: "Costing records to review", count: summary.missing_cost_warnings_count || 0, path: "/recipes", tone: "warning" },
        { label: "Unpaid consignment deliveries", count: summary.unpaid_deliveries?.length || 0, path: "/consignment", tone: "info" },
      ];
      setActionCenterItems(nextItems.filter(item => item.count > 0 && isRouteAllowedForRole(userRole, item.path)));
    } catch (error) {
      setActionCenterError(error instanceof Error ? error.message : "Unable to load action center.");
    } finally {
      setActionCenterLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;

    const checkAuth = async () => {
      if (isPublicPage) {
        if (!cancelled) {
          setSessionVerified(false);
          setCheckingAuth(false);
          setAuthCheckTimeout(false);
        }
        return;
      }

      const finishAuthenticatedCheck = (role: string | null, username: string | null) => {
        if (cancelled) return;

        if (role !== "owner") clearFinancialCaches();
        setUserRole(role);
        setUserName(username);
        setSessionVerified(true);
        setCheckingAuth(false);
        setAuthCheckTimeout(false);

        const redirectPath = pathname === "/login"
          ? getAuthenticatedHomePath(role)
          : getRoleRouteRedirect(role, pathname);
        if (redirectPath) {
          if (pathname !== "/login") showToast("You don't have access to that page.", "warning");
          router.replace(redirectPath);
          return;
        }
      };

      if (PUBLIC_DEMO) {
        const role = demoRole();
        finishAuthenticatedCheck(role, role === 'owner' ? 'Sample Owner' : 'Sample Staff');
        return;
      }
      try {
        const loggedIn = localStorage.getItem("hh_logged_in") === "true";

        if (
          sessionVerified
          && (userRole === "owner" || userRole === "staff")
          && loggedIn
          && (Boolean(getAccessToken()) || (typeof window !== "undefined" && !navigator.onLine))
        ) {
          const redirectPath = getRoleRouteRedirect(userRole, pathname);
          if (redirectPath) {
            showToast("You don't have access to that page.", "warning");
            router.replace(redirectPath);
          }
          return;
        }

        if (typeof window !== "undefined" && !navigator.onLine) {
          // Offline mode check
          if (loggedIn) {
            const offlineRole = localStorage.getItem("hh_user_role");
            finishAuthenticatedCheck(offlineRole, localStorage.getItem("hh_user_name"));
          } else {
            if (pathname !== "/login") router.replace("/login");
            else if (!cancelled) setCheckingAuth(false);
          }
          return;
        }

        // Online mode: verify/refresh session
        if (loggedIn) {
          try {
            // api.refreshSession() stores the new access token itself when it
            // resolves, so a refresh that outlives the timeout below still
            // replaces the token cleanly. Swallow its late rejection here; the
            // race below handles the outcome.
            const refreshPromise = api.refreshSession();
            refreshPromise.catch(() => undefined);
            let timeoutId: ReturnType<typeof setTimeout> | undefined;
            const timeoutPromise = new Promise<never>((_, reject) => {
              timeoutId = setTimeout(
                () => reject(new SessionRefreshTimeoutError()),
                SESSION_REFRESH_TIMEOUT_MS,
              );
            });
            const res = await Promise.race([refreshPromise, timeoutPromise]).finally(() => {
              if (timeoutId) clearTimeout(timeoutId);
            });
            try {
              const u = await api.getCurrentUser();
              if (u.display_name) {
                setUserDisplayName(u.display_name);
                localStorage.setItem("hh_user_display_name", u.display_name);
              }
            } catch {}
            finishAuthenticatedCheck(res.role, res.username);
          } catch (err) {
            console.warn("Session refresh network check failed or timed out:", err);
            // Offline fallback is ONLY valid if the network or server is unreachable
            // (offline, fetch failed at the network layer, a slow mobile connection
            // that exceeded the timeout, or a 5xx from the server). A 401/403 from
            // /auth/refresh proves the backend was reached and the session is invalid.
            const isNetworkUnreachable = isSessionRefreshUnreachableError(err);
            const offlineRole = localStorage.getItem("hh_user_role");
            const hasValidOfflineRole = offlineRole === "owner" || offlineRole === "staff";

            if (isNetworkUnreachable && loggedIn && hasValidOfflineRole) {
              console.log("[LayoutClient] Device offline; allowing offline session fallback.");
              finishAuthenticatedCheck(offlineRole, localStorage.getItem("hh_user_name"));
            } else {
              try {
                localStorage.removeItem("hh_logged_in");
                localStorage.removeItem("hh_user_name");
                localStorage.removeItem("hh_user_role");
                clearFinancialCaches();
              } catch {}
              if (pathname !== "/login") {
                window.location.href = "/login";
              } else if (!cancelled) {
                setCheckingAuth(false);
              }
            }
          }
        } else {
          if (pathname !== "/login") {
            window.location.href = "/login";
          } else if (!cancelled) {
            setCheckingAuth(false);
          }
        }
      } catch {
        if (pathname !== "/login") {
          window.location.href = "/login";
        } else if (!cancelled) {
          setCheckingAuth(false);
        }
      }
    };

    void checkAuth();
    return () => {
      cancelled = true;
    };
  }, [isPublicPage, pathname, router, sessionVerified, showToast, userRole]);

  useEffect(() => {
    if (!checkingAuth || isPublicPage) return;
    const timer = setTimeout(() => {
      setAuthCheckTimeout(true);
    }, 3500);
    return () => clearTimeout(timer);
  }, [checkingAuth, isPublicPage, pathname]);

  useEffect(() => {
    if (PUBLIC_DEMO || isPublicPage || userRole !== "owner" || !isOnline) return;

    let cancelled = false;
    const runAutomaticPriceCheck = async () => {
      if (cancelled || document.visibilityState === "hidden") return;

      try {
        const status = await api.getSheetSyncStatus();
        if (
          cancelled
          || !status.configured
          || !status.auto_apply_prices_enabled
        ) {
          return;
        }

        const intervalMs = Math.max(status.auto_check_interval_minutes, 1) * 60_000;
        const lastStartedAt = Number(localStorage.getItem(SHEET_AUTO_CHECK_STORAGE_KEY) || 0);
        if (Date.now() - lastStartedAt < intervalMs) return;

        localStorage.setItem(SHEET_AUTO_CHECK_STORAGE_KEY, String(Date.now()));
        const run = await api.autoCheckSheetSyncUpdates();
        window.dispatchEvent(new CustomEvent("hh-sheet-sync-updated", {
          detail: { runPublicId: run.public_id },
        }));
      } catch (error) {
        console.warn("[GoogleSheetsSync] Automatic price check skipped:", error);
      }
    };

    const initialTimer = window.setTimeout(() => {
      void runAutomaticPriceCheck();
    }, 1_500);
    const intervalTimer = window.setInterval(() => {
      void runAutomaticPriceCheck();
    }, 5 * 60_000);
    const handleFocus = () => {
      void runAutomaticPriceCheck();
    };
    window.addEventListener("focus", handleFocus);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalTimer);
      window.removeEventListener("focus", handleFocus);
    };
  }, [isOnline, isPublicPage, userRole]);

  const getPageTitle = (path: string) => {
    if (path === "/") return "Dashboard";
    if (path === "/market-events/tally") return "Daily Tally";
    if (path === "/analytics") return "Product Analytics";
    if (path === "/reports" || path.startsWith("/reports/")) return "Sales reports";
    const found = categories
      .flatMap(c => c.items)
      .find(i => i.path === path);
    return found ? found.name : "System Details";
  };

  const navContent = (
    <div className="flex h-full min-h-0 flex-col bg-[#1e293b] select-none">
      {/* Brand & Collapse Toggle */}
      <div className={`flex h-16 shrink-0 items-center border-b border-white/10 bg-[#1e293b] ${isSidebarCollapsed ? "justify-center px-2" : "justify-between px-4 lg:px-5"}`}>
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 shrink-0 overflow-hidden rounded-xl shadow-md ring-2 ring-white/20">
            <Image src="/grain.svg" alt="Food Operations Logo" width={36} height={36} className="h-full w-full object-cover" />
          </div>
          {!isSidebarCollapsed && (
            <div className="flex min-w-0 flex-col">
              <span className="font-heading text-sm font-black leading-none tracking-wide whitespace-nowrap text-white">Food Operations</span>
              <span className="mt-1 whitespace-nowrap text-[11px] font-bold tracking-[0.04em] text-[#bc9037]">DEMO WORKSPACE</span>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={toggleSidebar}
          className="hidden lg:flex items-center justify-center h-8 w-8 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          title={isSidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {isSidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
        </button>
      </div>

      <nav
        aria-label="Primary navigation"
        className={`min-h-0 flex-1 overflow-y-auto overscroll-contain py-3 [scrollbar-gutter:stable] ${isSidebarCollapsed ? "px-2" : "px-3"}`}
      >
        <button
          type="button"
          onClick={() => { setIsMobileOpen(false); openCommandPalette(); }}
          className={`mb-3 flex min-h-11 w-full items-center gap-3 rounded-xl border border-white/10 bg-white/5 text-left text-sm font-bold text-slate-400 hover:bg-white/10 hover:text-white ${isSidebarCollapsed ? "justify-center px-2" : "px-3.5"}`}
          title="Search pages (Ctrl+K)"
        >
          <Search size={17} aria-hidden="true" className="shrink-0" />
          {!isSidebarCollapsed && (
            <>
              <span className="flex-1 whitespace-nowrap">Search pages</span>
              <kbd aria-hidden="true" className="hidden whitespace-nowrap rounded-md border border-white/15 bg-white/10 px-1.5 py-0.5 text-[11px] font-black text-slate-200 lg:inline">Ctrl K</kbd>
            </>
          )}
        </button>
        <div className="space-y-3">
          {categories.map((cat) => {
            const headingId = `nav-${cat.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
            return (
              <section key={cat.title} aria-labelledby={headingId} className="space-y-1">
                {!isSidebarCollapsed ? (
                  <h2 id={headingId} className="block px-3.5 text-[11px] font-black uppercase tracking-[0.12em] text-slate-400">
                    {cat.title}
                  </h2>
                ) : (
                  <div className="h-px bg-white/10 mx-2 my-2" />
                )}
                <div className="space-y-0.5 pt-0.5">
                  {cat.items.map((item) => {
                    const Icon = item.icon;
                    const isActive = pathname === item.path || (item.path === "/reports" && pathname.startsWith("/reports/"));
                    return (
                      <Link
                        key={item.name}
                        href={item.path}
                        onClick={() => setIsMobileOpen(false)}
                        aria-current={isActive ? "page" : undefined}
                        title={isSidebarCollapsed ? item.name : undefined}
                        className={`relative flex min-h-11 items-center gap-3 rounded-xl py-2 text-sm font-bold transition-colors touch-optimize focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/30 ${
                          isSidebarCollapsed ? "justify-center px-2" : "px-3.5"
                        } ${
                          isActive
                            ? "bg-[#2563eb] text-white shadow-sm"
                            : "text-slate-300 hover:bg-white/8 hover:text-white"
                        }`}
                      >
                        <Icon aria-hidden="true" size={17} className={`shrink-0 ${isActive ? "text-white" : "text-slate-400"}`} />
                        {!isSidebarCollapsed && <span className="truncate">{item.name}</span>}
                      </Link>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </nav>

      {/* Account actions remain available without covering navigation links. */}
      <div className={`flex shrink-0 flex-col gap-2.5 border-t border-white/10 bg-[#162032] ${isSidebarCollapsed ? "p-2 items-center" : "p-3.5 lg:p-4"}`}>
        {userName && (
          <button
            type="button"
            onClick={handleOpenEditProfile}
            className={`flex w-full items-center gap-2.5 rounded-xl text-left hover:bg-white/8 cursor-pointer transition-all border border-transparent hover:border-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${isSidebarCollapsed ? "p-1.5 justify-center" : "px-2 py-1.5"}`}
            title="Click to edit display name"
          >
            <div className="w-8 h-8 rounded-full bg-[#3b82f6]/20 border border-[#3b82f6]/30 flex items-center justify-center text-[#60a5fa] font-black text-xs uppercase font-heading shrink-0">
              {(userDisplayName || userName).slice(0, 2)}
            </div>
            {!isSidebarCollapsed && (
              <>
                <div className="flex flex-col truncate flex-1 min-w-0">
                  <span className="text-xs font-black text-white truncate leading-none mb-1">{userDisplayName || userName}</span>
                  <span className="text-[11px] text-slate-400 font-black uppercase tracking-wider">
                    {userRole === "owner" ? "Owner Account" : "Kitchen Staff"}
                  </span>
                </div>
                <Edit3 size={13} className="text-slate-400 shrink-0" />
              </>
            )}
          </button>
        )}
        <button
          type="button"
          onClick={async () => {
            try {
              await api.logout();
            } catch (err) {
              console.warn("Logout request failed, continuing client-side clear:", err);
            }
            try {
              setSessionVerified(false);
              localStorage.removeItem("hh_logged_in");
              localStorage.removeItem("hh_user_name");
              localStorage.removeItem("hh_user_role");
              clearFinancialCaches();
            } catch { /* iOS Private Browsing — ignore */ }
            // A fresh document drops all in-memory user caches after logout.
            window.location.href = "/login";
          }}
          className={`py-2 bg-white/10 hover:bg-white/15 text-slate-300 hover:text-white text-xs font-heading font-black rounded-xl transition-all border border-white/10 cursor-pointer flex items-center justify-center gap-2 ${isSidebarCollapsed ? "w-10 h-10 p-0" : "w-full"}`}
          title="Sign Out"
        >
          <LogOut size={14} />
          {!isSidebarCollapsed && "Sign Out"}
        </button>
        {!isSidebarCollapsed && (
          <div className="mt-0.5 text-center text-[11px] font-black uppercase tracking-widest text-slate-400">
            v{appVersion}
          </div>
        )}
      </div>
    </div>
  );

  if (isPublicPage) {
    return <>{PUBLIC_DEMO && <section aria-label="Demo notice" className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-center text-sm text-amber-950">Fictional sample form. Use sample contact details only. No real order or payment is processed.</section>}{children}</>;
  }

  const roleRedirect = userRole ? getRoleRouteRedirect(userRole, pathname) : null;
  if (checkingAuth || !sessionVerified || roleRedirect) {
    return (
      <div className="min-h-[100dvh] w-full flex flex-col items-center justify-center bg-[#faf8f5] text-muted-ink p-6 text-center">
        <div className="w-9 h-9 border-3 border-[#885625] border-t-transparent rounded-full animate-spin mb-4"></div>
        <span className="text-xs font-heading font-bold tracking-widest uppercase text-[#2d1f0e]">Securing Session...</span>
        {checkingAuth && authCheckTimeout && (
          <div className="mt-4 flex flex-col items-center gap-2">
            <p className="text-xs text-muted-ink">Verification is taking longer than expected.</p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  try {
                    localStorage.removeItem("hh_logged_in");
                    localStorage.removeItem("hh_user_name");
                    localStorage.removeItem("hh_user_role");
                    clearFinancialCaches();
                  } catch {}
                  window.location.href = "/login";
                }}
                className="px-3.5 py-1.5 bg-[#885625] text-white text-xs font-bold rounded-lg hover:bg-[#70461e] transition-colors cursor-pointer"
              >
                Go to Sign In
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-3.5 py-1.5 border border-[#dfd5c6] bg-white text-[#2d1f0e] text-xs font-bold rounded-lg hover:bg-[#f5ede4] transition-colors cursor-pointer"
              >
                Reload
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="app-shell flex bg-[#faf8f5] text-[#2d1f0e] font-sans antialiased overflow-hidden print:h-auto print:bg-white print:overflow-visible">
      {/* 1. DESKTOP SIDEBAR */}
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-300 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-bold focus:text-primary focus:shadow-lg">
        Skip to main content
      </a>
      <aside aria-label="Sidebar" className={`hidden h-full shrink-0 flex-col border-r border-[#1e293b] bg-[#1e293b] select-none lg:flex print:hidden transition-[width] duration-200 ease-in-out ${isSidebarCollapsed ? "w-16" : "w-60"}`}>
        {navContent}
      </aside>

      {/* 2. MOBILE/TABLET MENU DRAWER OVERLAY */}
      {isMobileOpen && (
        <div className="app-shell fixed inset-0 z-50 flex select-none lg:hidden">
          {/* Backdrop blur overlay */}
          <div
            aria-hidden="true"
            onClick={() => setIsMobileOpen(false)}
            className="fixed inset-0 bg-slate-900/30 backdrop-blur-xs transition-opacity duration-300"
          ></div>

          {/* Slide-out Drawer Panel */}
          <aside
            ref={mobileDrawerRef}
            role="dialog"
            aria-modal="true"
            aria-label="Quick navigation"
            className="app-safe-drawer relative flex h-full w-[min(88vw,20rem)] flex-col border-r border-[#1e293b] bg-[#1e293b] shadow-xl animate-slide-in"
          >
            <button
              ref={mobileCloseRef}
              type="button"
              onClick={() => setIsMobileOpen(false)}
              aria-label="Close navigation"
              className="absolute right-3 top-3 z-20 flex h-10 w-10 items-center justify-center rounded-xl border border-white/15 bg-white/10 text-slate-500 shadow-xs hover:bg-white/20 hover:text-white lg:hidden cursor-pointer touch-optimize"
            >
              <X size={18} />
            </button>
            {navContent}
          </aside>
        </div>
      )}

      {/* 3. MAIN CONTENT AREA */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden print:h-auto print:overflow-visible">
        {PUBLIC_DEMO && <div role="region" aria-label="Demo controls" className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-950 print:hidden"><span><strong>Fictional demo</strong> · Food operations sandbox. Changes reset on refresh. Use sample data only.</span><div className="flex items-center gap-3"><label>View as <select aria-label="Demo role" value={userRole ?? 'owner'} onChange={e => { localStorage.setItem('hh_user_role', e.target.value); window.location.assign(new URL(e.target.value === 'staff' ? '/market-events' : '/', window.location.origin).href); }} className="min-h-10 rounded border border-amber-300 bg-white px-2"><option value="owner">Owner</option><option value="staff">Staff</option></select></label><button className="min-h-10 underline underline-offset-4" onClick={() => { if (window.confirm('Reset all fictional changes in this tab?')) window.location.reload(); }}>Reset demo</button></div></div>}
        {/* Header bar */}
        <header className="app-safe-header h-16 border-b border-[#ece5da] bg-white/95 backdrop-blur-sm flex items-center justify-between px-3 sm:px-6 shrink-0 print:hidden shadow-xs z-20">
          <div className="flex items-center gap-4">
            {/* Hamburger Button for mobile */}
            <button
              type="button"
              onClick={() => setIsMobileOpen(true)}
              aria-label="Open navigation"
              className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-50 hover:text-slate-700 lg:hidden cursor-pointer touch-optimize"
            >
              <Menu size={24} />
            </button>

            <h1 className="max-w-[13rem] truncate font-heading text-lg font-bold leading-none text-slate-900 sm:max-w-none sm:text-xl">
              {getPageTitle(pathname)}
            </h1>
          </div>

          <div className="flex items-center gap-2 text-xs font-bold text-slate-500">
            <button
              type="button"
              onClick={openCommandPalette}
              className="hidden h-10 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 text-slate-600 transition-colors hover:bg-primary-light hover:text-primary sm:flex"
            >
              <Search size={16} />
              <span className="sr-only xl:not-sr-only">Search</span>
              <kbd aria-hidden="true" className="hidden whitespace-nowrap rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-500 lg:inline">Ctrl K</kbd>
            </button>
            <button
              type="button"
              onClick={() => void openActionCenter()}
              aria-label="Open action center"
              className="relative p-2.5 rounded-xl transition-all cursor-pointer border bg-slate-50 border-slate-200 text-slate-500 hover:text-primary hover:bg-primary-light"
            >
              <Bell size={18} />
              {actionCenterItems.length > 0 && <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full border-2 border-white bg-rose-500" />}
            </button>

            {userRole && (
              <button
                type="button"
                onClick={handleOpenEditProfile}
                className="hidden md:flex items-center gap-2 bg-slate-50 hover:bg-stone-100 text-slate-700 px-3 py-1.5 rounded-xl border border-slate-250 cursor-pointer transition-all"
                title="Click to edit profile display name"
              >
                <UserCheck size={14} className="text-primary" />
                <span className="tracking-wide font-bold">{userDisplayName || userName || userRole}</span>
              </button>
            )}

            {isOnline ? (
              <div className="flex h-10 items-center gap-2 bg-teal-light text-teal-ink px-3 rounded-xl border border-teal/25" role="status" aria-label="System online">
                <div className="w-2 h-2 rounded-full bg-teal animate-pulse"></div>
                <span className="hidden sm:inline tracking-wide font-bold">Online</span>
              </div>
            ) : (
              <div className="flex h-10 items-center gap-2 bg-warning-light text-accent-ink px-3 rounded-xl border border-warning/25" role="status" aria-label="Offline cache active">
                <div className="w-2 h-2 rounded-full bg-warning"></div>
                <span className="hidden sm:inline tracking-wide font-bold">Offline</span>
              </div>
            )}
          </div>
        </header>

        {/* Viewport Scroll Container */}
        {!isOnline && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 py-2 flex items-center gap-2 text-xs font-semibold text-amber-900 select-none print:hidden shadow-inner">
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span>
              <span>Offline: the Hub is read-only. Only a prepared Market POS event can record sales offline.</span>
            </div>
          </div>
        )}

        {pendingUpdateTimestamp && !updateDismissed && (
          <div
            role="status"
            className="bg-blue-50 border-b border-blue-200 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-blue-900 print:hidden"
          >
            <span>
              An app update is available. Finish any sale or form you are working on, then reload.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={applyPendingUpdate}
                className="inline-flex min-h-11 items-center rounded-xl bg-blue-700 px-4 text-xs font-black text-white hover:bg-blue-800"
              >
                Reload now
              </button>
              <button
                type="button"
                onClick={() => setUpdateDismissed(true)}
                aria-label="Dismiss update notice"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-blue-700 hover:bg-blue-100"
              >
                <X size={16} />
              </button>
            </div>
          </div>
        )}

        {discardedLegacyActions > 0 && (
          <div className="bg-rose-50 border-b border-rose-200 px-4 py-2 flex items-center justify-between gap-3 text-xs font-semibold text-rose-900 print:hidden">
            <span>
              For safety, {discardedLegacyActions} older unconfirmed offline change{discardedLegacyActions === 1 ? "" : "s"} were removed instead of replayed. Verify the affected records before retrying.
            </span>
            <button
              type="button"
              onClick={() => setDiscardedLegacyActions(0)}
              aria-label="Dismiss offline safety notice"
              className="shrink-0 rounded-lg p-1.5 text-rose-700 hover:bg-rose-100"
            >
              <X size={16} />
            </button>
          </div>
        )}

        <main id="main-content" className="app-safe-main flex-1 overflow-y-auto overflow-x-hidden p-3 md:p-5 print:p-0 print:overflow-visible">
          <div className="max-w-7xl w-full mx-auto print:max-w-none print:w-full">
            {children}
          </div>
        </main>
      </div>

      {isActionCenterOpen && (
        <div className="app-safe-overlay fixed inset-0 z-240 flex items-start justify-center bg-slate-950/35 px-4 pt-20 backdrop-blur-xs" role="presentation" onMouseDown={() => setIsActionCenterOpen(false)}>
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="action-center-title"
            className="w-full max-w-md overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl"
            onMouseDown={event => event.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 p-5">
              <div>
                <h2 id="action-center-title" className="font-heading text-lg font-black text-slate-900">Action Center</h2>
                <p className="mt-1 text-xs font-semibold text-slate-500">Items that need attention across Food Operations.</p>
              </div>
              <button ref={actionCenterCloseRef} type="button" onClick={() => setIsActionCenterOpen(false)} aria-label="Close action center" className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:bg-slate-50"><X size={18} /></button>
            </div>
            <div className="max-h-[60vh] space-y-2 overflow-y-auto p-4">
              {actionCenterLoading ? (
                <div className="flex items-center justify-center gap-2 py-10 text-sm font-bold text-slate-500"><Loader2 className="animate-spin" size={18} /> Loading actions...</div>
              ) : actionCenterError ? (
                <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-bold text-rose-700">{actionCenterError}</div>
              ) : actionCenterItems.length === 0 ? (
                <div className="flex flex-col items-center gap-3 py-10 text-center"><CircleCheck className="text-emerald-700" size={32} /><p className="text-sm font-bold text-slate-700">You are all caught up.</p></div>
              ) : actionCenterItems.map(item => (
                <button
                  key={`${item.path}-${item.label}`}
                  type="button"
                  onClick={() => { setIsActionCenterOpen(false); router.push(item.path); }}
                  className="flex min-h-14 w-full items-center justify-between rounded-2xl border border-slate-200 p-4 text-left hover:border-primary/30 hover:bg-primary-light/30"
                >
                  <span className="text-sm font-bold text-slate-700">{item.label}</span>
                  <span className={`rounded-full px-2.5 py-1 font-mono text-xs font-black ${item.tone === "danger" ? "bg-rose-100 text-rose-700" : item.tone === "warning" ? "bg-amber-100 text-amber-800" : "bg-blue-100 text-blue-700"}`}>{item.count}</span>
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* GLOBAL COMMAND PALETTE (CTRL+K) OVERLAY */}
      {isCmdOpen && (
        <div className="app-safe-overlay fixed inset-0 bg-slate-950/40 backdrop-blur-xs z-250 flex items-start justify-center pt-24 px-4">
          <div
            className="w-full max-w-lg bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden animate-fade-in animate-scale-up"
            onKeyDown={(e) => {
              if (e.key === "Escape") setIsCmdOpen(false);
              if (e.key === "ArrowDown" && filteredCommands.length > 0) {
                e.preventDefault();
                setSelectedCmdIdx(prev => (prev + 1) % filteredCommands.length);
              }
              if (e.key === "ArrowUp" && filteredCommands.length > 0) {
                e.preventDefault();
                setSelectedCmdIdx(prev => (prev - 1 + filteredCommands.length) % filteredCommands.length);
              }
              if (e.key === "Enter") {
                e.preventDefault();
                const selected = filteredCommands[selectedCmdIdx];
                if (selected) {
                  router.push(selected.path);
                  setIsCmdOpen(false);
                }
              }
            }}
          >
            {/* Input box */}
            <div className="p-4 border-b border-slate-100 flex items-center gap-3">
              <span className="text-slate-500">
                <Menu size={16} />
              </span>
              <input
                type="text"
                aria-label="Search pages"
                placeholder="Type a page name to navigate..."
                value={cmdSearch}
                onChange={(e) => {
                  setCmdSearch(e.target.value);
                  setSelectedCmdIdx(0);
                }}
                className="w-full border-0 focus:ring-0 text-slate-800 text-xs font-semibold placeholder:text-slate-500 bg-transparent h-6 focus:outline-hidden"
                autoFocus
              />
              <span className="text-[11px] text-slate-500 font-bold bg-slate-100 border border-slate-200 rounded-md px-1.5 py-0.5 select-none">ESC</span>
            </div>

            {/* List */}
            <div className="max-h-64 overflow-y-auto p-2 space-y-0.5">
              {filteredCommands.length === 0 ? (
                <div className="py-8 text-center text-slate-500 text-xs font-semibold italic">
                  No matching pages found.
                </div>
              ) : (
                filteredCommands.map((cmd, idx) => {
                  const CmdIcon = cmd.icon;
                  const isSelected = idx === selectedCmdIdx;
                  return (
                    <button
                      type="button"
                      key={cmd.name}
                      onClick={() => {
                        router.push(cmd.path);
                        setIsCmdOpen(false);
                      }}
                      className={`flex w-full items-center justify-between px-3 py-2.5 rounded-xl cursor-pointer transition-colors text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${
                        isSelected
                          ? "bg-primary-light text-primary font-bold"
                          : "text-muted-ink hover:bg-slate-50 hover:text-slate-800"
                      }`}
                    >
                      <div className="flex items-center gap-3 text-xs">
                        <CmdIcon size={14} className={isSelected ? "text-primary animate-pulse" : "text-slate-500"} />
                        <span>{cmd.name}</span>
                      </div>
                      {isSelected && (
                        <span className="text-[11px] text-primary/70 font-semibold font-mono flex items-center gap-0.5">Navigate ↵</span>
                      )}
                    </button>
                  );
                })
              )}
            </div>

            {/* Help footer */}
            <div className="p-3 bg-slate-50 border-t border-slate-100 flex justify-between items-center text-[11px] text-slate-500 font-bold tracking-wide select-none">
              <div className="flex gap-3">
                <span>↑↓ to select</span>
                <span>↵ to navigate</span>
              </div>
              <span>Food Operations Cmd Palette (Ctrl+K)</span>
            </div>
          </div>
        </div>
      )}
      {/* EDIT PROFILE MODAL */}
      {isEditProfileOpen && (
        <Modal
          isOpen={isEditProfileOpen}
          onClose={() => setIsEditProfileOpen(false)}
          title="Edit Staff / User Profile Display Name"
        >
          <form onSubmit={handleSaveProfile} className="space-y-4">
            <div>
              <label htmlFor="authenticatedlayout-username-account-id" className="block text-xs font-bold uppercase text-stone-600 mb-1">Username / Account ID</label>
              <input id="authenticatedlayout-username-account-id"
                type="text"
                disabled
                value={userName || ""}
                className="w-full h-11 px-3 border border-stone-200 bg-stone-100 rounded-xl text-sm font-mono text-stone-500"
              />
              <p className="text-[11px] text-stone-600 mt-1">Role & security credentials cannot be changed here.</p>
            </div>
            <div>
              <label htmlFor="authenticatedlayout-display-name-staff-owner-name" className="block text-xs font-bold uppercase text-stone-600 mb-1">Display Name (Staff / Owner Name)</label>
              <input id="authenticatedlayout-display-name-staff-owner-name"
                type="text"
                required
                value={profileDisplayNameInput}
                onChange={(e) => setProfileDisplayNameInput(e.target.value)}
                placeholder="e.g. Sample Owner, Kitchen lead"
                className="w-full h-11 px-3 border border-stone-300 rounded-xl text-sm font-bold text-stone-900"
              />
              <p className="text-[11px] text-stone-500 mt-1">This display name will appear in top navigation, sidebar, and audit history.</p>
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <Button type="button" variant="secondary" onClick={() => setIsEditProfileOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" isLoading={savingProfile} className="bg-amber-800 hover:bg-amber-900 text-white font-bold">
                Save Display Name
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
