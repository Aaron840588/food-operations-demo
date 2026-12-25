"use client";

import React, { useEffect, useState } from "react";

export default function GlobalError({
  error,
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
    console.error("[Global Error Boundary Caught]:", error);
    if (isChunkError && typeof window !== "undefined") {
      const reloadKey = "hh_global_chunk_reload";
      const lastReload = sessionStorage.getItem(reloadKey);
      const now = Date.now();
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
    <html lang="en">
      <body className="min-h-screen bg-[#faf8f5] text-[#2d1f0e] font-sans flex items-center justify-center p-6 m-0">
        <div className="max-w-md w-full bg-white border-2 border-[#dfd5c6] rounded-3xl p-8 shadow-sm text-center">
          <div className="w-12 h-12 rounded-2xl bg-amber-100 text-amber-800 flex items-center justify-center mx-auto mb-4 font-bold text-xl">
            !
          </div>
          <h2 className="text-xl font-heading font-black text-[#2d1f0e]">
            {isChunkError ? "Update Ready" : "Unable to load application"}
          </h2>
          <p className="text-xs text-muted-ink mt-2 mb-6">
            {isChunkError
              ? "A newer version of the application is available. Reloading will refresh all assets."
              : "A critical error occurred while initializing the session."}
          </p>
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={handleHardReload}
              disabled={isReloading}
              className="px-4 py-2 bg-[#885625] text-white text-xs font-bold rounded-xl hover:bg-[#70461e] cursor-pointer disabled:opacity-50"
            >
              {isReloading ? "Reloading..." : isChunkError ? "Reload Now" : "Reload App"}
            </button>
            <button
              type="button"
              onClick={handleGoToLogin}
              className="px-4 py-2 border border-[#dfd5c6] bg-white text-[#2d1f0e] text-xs font-bold rounded-xl hover:bg-[#f5ede4] cursor-pointer"
            >
              Go to Sign In
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
