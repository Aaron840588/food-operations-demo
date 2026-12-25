import type { Metadata, Viewport } from "next";
import "./globals.css";
import LayoutClient from "@/components/LayoutClient";
import { ToastProvider } from "@/components/ui/Toast";

export const metadata: Metadata = {
  title: "Food Operations",
  description: "Food Operations — Operations management platform for a fictional food business. Recipe costing, kitchen planning, B2B consignment tracking, and inventory control.",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    title: "Food Operations",
    statusBarStyle: "default",
  },
  formatDetection: {
    telephone: false,
  },
  icons: {
    icon: "/icon.png",
    apple: "/apple-icon.png",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // Android Chrome: shrink the layout when the on-screen keyboard opens so
  // fixed dialogs (closeout, event forms) keep the focused input visible.
  interactiveWidget: "resizes-content",
  themeColor: "#faf8f5",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="h-full bg-[#faf8f5] text-[#2d1f0e] font-sans">
        <ToastProvider>
          <LayoutClient>{children}</LayoutClient>
        </ToastProvider>
      </body>
    </html>
  );
}
