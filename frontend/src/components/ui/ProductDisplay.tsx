import React from "react";
import Image from "next/image";
import {
  Sparkles,
  Flame,
  Leaf,
  Coffee,
  Utensils,
  Cookie,
  HelpCircle,
  AlertCircle,
  EyeOff,
} from "lucide-react";
import { getFlavorTag, getProductBusinessCategory, toProductTitleCase } from "@/lib/utils";
import { ProductSizeBadge } from "./ProductSizeBadge";

// Optional product photos by SKU. The public demo ships none.
export const PRODUCT_IMAGE_MAP: Record<string, string> = {};


export interface ProductDisplayProps {
  sku: string;
  productName: string;
  category: string;
  size?: string | null;
  isActive?: boolean;
  className?: string;
  showCategory?: boolean;
  showIcon?: boolean;
  showMissingSize?: boolean;
  variant?: "default" | "compact" | "selector";
}

// Stable, deterministic mapping of Lucide icons based on SKU and product name
export function getProductIcon(sku: string, name: string, category: string) {
  const s = (sku || "").toUpperCase();
  const n = (name || "").toLowerCase();
  const c = (category || "").toLowerCase();

  // Spreads & Sauces
  if (s.startsWith("S01-") || n.includes("caramel")) return Sparkles;
  if (s.startsWith("S02-") || n.includes("cocoa")) return Flame; // cocoa/warm cocoa
  if (s.startsWith("S03-") || n.includes("green tea")) return Leaf;
  if (s.startsWith("S04-") || n.includes("mocha") || n.includes("almond")) return Coffee;
  if (s.startsWith("S05-") || n.includes("pesto") || n.includes("basil")) return Leaf;
  if (s.startsWith("S06-") || n.includes("chili garlic") || n.includes("garlic oil")) return Flame;
  if (s.startsWith("S07-") || n.includes("liver")) return Utensils; // Chicken liver spread

  // Pastries / Crinkles
  if (c.includes("pastr") || c.includes("bakery") || n.includes("crinkle") || n.includes("brazo") || n.includes("cookie") || n.includes("pastil")) {
    return Cookie;
  }

  // Drinks / Coffee / Cold Brew
  if (c.includes("drink") || c.includes("beverage") || n.includes("brew") || n.includes("cold brew") || n.includes("tsokolate") || n.includes("latte")) {
    return Coffee;
  }

  // Sandwiches / Pasta
  if (c.includes("sandwich") || n.includes("sandwich") || c.includes("pasta") || n.includes("pasta") || n.includes("rigatoni") || n.includes("mac and cheese")) {
    return Utensils;
  }

  return HelpCircle;
}

export function ProductDisplay({
  sku,
  productName,
  category,
  size,
  isActive = true,
  className = "",
  showCategory = false,
  showIcon = true,
  showMissingSize = true,
  variant = "default",
}: ProductDisplayProps) {
  const Icon = getProductIcon(sku, productName, category);
  const businessCategory = getProductBusinessCategory({ sku, product_name: productName, category });
  const hasSize = size && size.trim() !== "" && size.trim() !== "0" && size.trim() !== "0g";
  const isSandwich = businessCategory === "Sandwiches & Salads";
  const normalizedCategory = (category || "").toLowerCase();
  const isCompact = variant !== "default";

  // Clean name if it contains redundant size info
  const displayName = toProductTitleCase(productName);

  const flavorTag = getFlavorTag({ sku, product_name: productName, category });

  return (
    <div className={`flex min-w-0 items-center ${isCompact ? "gap-2" : "gap-3"} select-none ${className} ${!isActive ? "opacity-60" : ""}`}>
      {/* Deterministic Icon or Product Photo container */}
      {showIcon && (
        PRODUCT_IMAGE_MAP[sku.toUpperCase()] ? (
          <div className={`relative shrink-0 overflow-hidden rounded-lg border border-stone-200 bg-stone-50 shadow-3xs print:hidden ${isCompact ? "h-10 w-10" : "h-14 w-14"}`}>
            <Image
              src={PRODUCT_IMAGE_MAP[sku.toUpperCase()]}
              alt={productName}
              fill
              sizes="(max-width: 768px) 56px, 56px"
              className="object-cover"
            />
          </div>
        ) : (
          <div
            className={`flex shrink-0 items-center justify-center rounded-lg shadow-xs transition-colors print:hidden ${isCompact ? "h-10 w-10" : "h-14 w-14"}
              ${!isActive
                ? "bg-stone-100 text-stone-600"
                : isSandwich
                  ? "bg-orange-50 text-orange-700"
                  : normalizedCategory.includes("pastr")
                    ? "bg-amber-50 text-amber-800"
                    : normalizedCategory.includes("drink")
                      ? "bg-rose-50 text-rose-700"
                      : "bg-emerald-50 text-emerald-700"
              }`}
          >
            {React.createElement(Icon, { size: isCompact ? 18 : 24, strokeWidth: 2.5 })}
          </div>
        )
      )}

      {/* Details column */}
      <div className="flex flex-col min-w-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span
            className={`font-sans font-bold leading-tight text-stone-900 tracking-tight ${variant === "selector" ? "truncate text-xs" : "line-clamp-2 text-sm"}`}
            title={displayName}
          >
            {displayName}
          </span>
          {!isActive && (
            <span className="inline-flex items-center gap-0.5 rounded-full border border-stone-200 bg-stone-100 px-1.5 py-0.5 text-[11px] font-bold text-stone-600">
              <EyeOff size={8} /> Inactive
            </span>
          )}
        </div>

        <div className={`flex items-center gap-1.5 text-stone-500 flex-wrap ${isCompact ? "mt-0 text-[11px]" : "mt-0.5 text-[11px]"}`}>
          <span className="font-mono font-bold tracking-wide uppercase bg-stone-100 text-stone-700 px-1 rounded-sm border border-stone-200/60">
            {sku}
          </span>

          {showCategory && category && (
            <span className="text-stone-600">
              {businessCategory}
            </span>
          )}

          {flavorTag && (
            <span className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 font-sans text-[11px] font-black uppercase tracking-wide ${flavorTag.style}`}>
              {flavorTag.label}
            </span>
          )}

          {hasSize ? (
            <ProductSizeBadge size={size} sku={sku} />
          ) : showMissingSize ? (
            <span className="inline-flex items-center gap-0.5 rounded-md border border-red-200 bg-red-50 px-1.5 py-0.5 font-mono text-[11px] font-black uppercase text-red-700">
              <AlertCircle size={9} /> Missing Size
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
