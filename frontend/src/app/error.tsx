"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, RefreshCw, LogIn, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/Button";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [isReloading, setIsReloading] = useState(false);

  const isChunkError = Boolean(
    error?.name === "ChunkLoadError" ||
    error?.message?.includes("Failed to load chunk") ||
    error?.message?.includes("Loading chunk") ||
    error?.message?.toLowerCase().includes("chunk")
  );

  useEffect(() => {
    console.error("[App Error Boundary Caught]:", error);

    // If a chunk failed to load (usually after a new deployment), automatically attempt
    // one clean reload to pull the new build assets.
    if (isChunkError && typeof window !== "undefined") {
      const reloadKey = "hh_chunk_reload_attempted";
      const lastReload = sessionStorage.getItem(reloadKey);
      const now = Date.now();
      // Allow auto-reload once every 15 seconds to prevent infinite reload loops
      if (!lastReload || now - parseInt(lastReload, 10) > 15000) {
        sessionStorage.setItem(reloadKey, String(now));
        if (typeof caches !== "undefined") {
          caches.keys().then((names) => Promise.all(names.map((n) => caches.delete(n)))).finally(() => {
            window.location.reload();
          });
        } else {
          window.location.reload();
        }
      }
    }
  }, [error, isChunkError]);

  const handleHardReload = async () => {
    setIsReloading(true);
    try {
      if (typeof caches !== "undefined") {
        const names = await caches.keys();
        await Promise.all(names.map((n) => caches.delete(n)));
      }
      if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registrations.map((r) => r.unregister()));
      }
    } catch {}
    window.location.reload();
  };

  const handleGoToLogin = () => {
    try {
      localStorage.removeItem("hh_logged_in");
      localStorage.removeItem("hh_user_name");
      localStorage.removeItem("hh_user_role");
    } catch {}
    window.location.href = "/login";
  };

  return (
    <div className="min-h-[70vh] w-full flex items-center justify-center p-6 font-sans">
      <div className="max-w-md w-full bg-white border-2 border-[#dfd5c6] rounded-3xl p-8 shadow-sm text-center">
        <div className={`w-12 h-12 rounded-2xl flex items-center justify-center mx-auto mb-4 ${
          isChunkError ? "bg-amber-100 text-amber-800" : "bg-rose-100 text-rose-700"
        }`}>
          {isChunkError ? <Sparkles size={24} /> : <AlertTriangle size={24} />}
        </div>
        <h2 className="text-xl font-heading font-black text-[#2d1f0e]">
          {isChunkError ? "New Update Ready" : "Something went wrong"}
        </h2>
        <p className="text-xs text-muted-ink mt-2 mb-6">
          {isChunkError
            ? "A new version of Food Operations was deployed. Reloading will fetch the latest assets and updates."
            : error?.message && !error.message.includes("digest")
            ? error.message
            : "An unexpected error occurred while loading this view."}
        </p>
        <div className="flex items-center justify-center gap-3">
          <Button
            variant="outline"
            size="sm"
            onClick={isChunkError ? handleHardReload : () => reset()}
            disabled={isReloading}
            leftIcon={<RefreshCw size={14} className={isReloading ? "animate-spin" : ""} />}
          >
            {isReloading ? "Updating..." : isChunkError ? "Reload Now" : "Try Again"}
          </Button>
          {!isChunkError && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleHardReload}
              disabled={isReloading}
              leftIcon={<RefreshCw size={14} className={isReloading ? "animate-spin" : ""} />}
            >
              Hard Reload
            </Button>
          )}
          <Button
            size="sm"
            onClick={handleGoToLogin}
            leftIcon={<LogIn size={14} />}
          >
            Sign In Again
          </Button>
        </div>
      </div>
    </div>
  );
}
