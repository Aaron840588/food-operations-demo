/**
 * Maps database product attributes to human-friendly business categories.
 */
const CURRENT_LINEUP_SOURCE_CATEGORIES = new Set([
  "sweet",
  "savory",
  "spreads & sauces",
  "spreads",
  "sauces",
  "savory spreads",
  "sweet spreads",
  "sandwiches & salads",
  "sandwiches",
  "sandwiches/salads",
  "salads",
  "salad",
  "sandwich",
  "pasta tub",
  "pasta",
  "pasta tubs",
]);

export type ProductIdentity = {
  sku?: string;
  product_name?: string;
  name?: string;
  category?: string;
  size?: string | null;
};

export function isCurrentLineupProduct(p: { category?: string; sku?: string; name?: string; product_name?: string }): boolean {
  if (!p) return false;
  const cat = (p.category || "").trim().toLowerCase();
  if (CURRENT_LINEUP_SOURCE_CATEGORIES.has(cat)) return true;
  const businessCat = getProductBusinessCategory(p);
  return businessCat === "Spreads & Sauces" || businessCat === "Sandwiches & Salads" || businessCat === "Pasta";
}

/**
 * Categories sold and counted at the booth and in the kitchen in addition to
 * the customer-facing sales lineup. They are allowed in the Market POS and
 * Inventory, but stay out of the public pre-order catalog, reseller and
 * consignment lists.
 */
export const OPERATIONAL_EXTRA_CATEGORIES = [
  "Ice Candy",
  "Candy Turon",
  "Add-ons & Packaging",
] as const;

/** Products that may appear in the Market POS, event allocations, and Inventory. */
export function isOperationalProduct(p: { category?: string; sku?: string; name?: string; product_name?: string }): boolean {
  if (!p) return false;
  if (isCurrentLineupProduct(p)) return true;
  const businessCat = getProductBusinessCategory(p);
  return (OPERATIONAL_EXTRA_CATEGORIES as readonly string[]).includes(businessCat);
}

export function getProductBusinessCategory(p: ProductIdentity): string {
  const sku = (p.sku || "").toUpperCase();
  const name = (p.product_name || p.name || "").toLowerCase();
  const cat = (p.category || "").toLowerCase();

  // Gift Sets & Packages
  if (
    sku.startsWith("GS-") ||
    sku.startsWith("SET-") ||
    sku.startsWith("GIFT-") ||
    sku.startsWith("BND-") ||
    cat.includes("gift") ||
    cat.includes("package") ||
    cat.includes("bundle") ||
    name.includes("gift set") ||
    name.includes("package") ||
    name.includes("bundle set")
  ) {
    return "Gift Sets & Packages";
  }

  // Add-ons & Packaging
  if (
    sku.startsWith("ADD-") ||
    sku.startsWith("PKG-") ||
    sku.startsWith("BAG-") ||
    sku.startsWith("BOX-") ||
    sku.startsWith("ACC-") ||
    cat.includes("addon") ||
    cat.includes("add-on") ||
    cat.includes("packaging") ||
    name.includes("add-on") ||
    name.includes("addon") ||
    name.includes("packaging") ||
    name.includes("eco bag") ||
    name.includes("gift box") ||
    name.includes("bag")
  ) {
    return "Add-ons & Packaging";
  }

  // Pasta
  if (
    sku.includes("-PASTA") ||
    sku.startsWith("P01-") ||
    sku.startsWith("P02-") ||
    sku.startsWith("P03-") ||
    sku.startsWith("P04-") ||
    name.includes("pasta") ||
    name.includes("rigatoni") ||
    name.includes("mac & cheese") ||
    cat.includes("pasta")
  ) {
    return "Pasta";
  }

  // Ice Candy
  if (
    sku.startsWith("IC-") ||
    name.includes("ice candy") ||
    cat.includes("ice candy")
  ) {
    return "Ice Candy";
  }

  // Candy Turon
  if (
    sku.startsWith("CT-") ||
    sku.startsWith("TURON-") ||
    name.includes("turon") ||
    name.includes("candy turon") ||
    cat.includes("turon")
  ) {
    return "Candy Turon";
  }

  // Sandwiches & Salads / RTE
  if (
    sku.includes("-SW-") ||
    sku.includes("-SL-") ||
    sku.startsWith("RTE-") ||
    sku.startsWith("D01-") ||
    sku.startsWith("D02-") ||
    name.includes("sandwich") ||
    name.includes("salad") ||
    name.includes("brazo") ||
    name.includes("cold brew") ||
    cat.includes("sandwich") ||
    cat.includes("salad") ||
    cat.includes("ready to eat") ||
    cat.includes("rte") ||
    cat.includes("dessert") ||
    cat.includes("drink")
  ) {
    return "Sandwiches & Salads";
  }

  // Spreads & Sauces. This intentionally runs after explicit
  // identifiers because imported sandwich rows can still carry a generic
  // "Sweet" or "Savory" source category.
  if (
    sku.startsWith("S01-") ||
    sku.startsWith("S02-") ||
    sku.startsWith("S03-") ||
    sku.startsWith("S04-") ||
    sku.startsWith("S05-") ||
    sku.startsWith("S06-") ||
    sku.startsWith("S07-") ||
    name.includes("spread") ||
    name.includes("sauce") ||
    name.includes("oil") ||
    cat.includes("spread") ||
    cat.includes("sauce") ||
    cat.includes("sweet") ||
    cat.includes("savory")
  ) {
    return "Spreads & Sauces";
  }

  return UNCATEGORIZED_BUSINESS_CATEGORY;
}

/**
 * Returns a sorted list of business categories for rendering consistency.
 */
export const BUSINESS_CATEGORIES = [
  "Spreads & Sauces",
  "Sandwiches & Salads",
  "Pasta",
  "Ice Candy",
  "Candy Turon",
  "Add-ons & Packaging",
  "Gift Sets & Packages",
] as const;

export const UNCATEGORIZED_BUSINESS_CATEGORY = "Uncategorized";

export type ProductSizeGroup = {
  key: string;
  label: string;
  order: number;
};

const OTHER_SIZE_GROUP: ProductSizeGroup = {
  key: "other-sizes",
  label: "Other Sizes",
  order: 99,
};

/**
 * Returns the shared subgroup used by hierarchical product tables.
 * The canonical size label already combines commercial format and physical
 * weight, so group headings must not repeat the format name.
 */
export function getProductSizeGroup(product: ProductIdentity): ProductSizeGroup {
  const businessCategory = getProductBusinessCategory(product);
  const sku = (product.sku || "").toUpperCase();
  const name = (product.product_name || product.name || "").toLowerCase();
  const sourceCategory = (product.category || "").toLowerCase();
  const size = (product.size || "").toLowerCase().trim();

  if (businessCategory === "Spreads & Sauces") {
    const isSweet = sourceCategory.includes("sweet") || sku.includes("SWT");
    const flavorLabel = isSweet ? "Sweet Spreads" : "Savory Spreads";
    const flavorOrder = isSweet ? 0 : 10;
    const isIndulge =
      size === "large" ||
      size === "ind" ||
      ["200g", "220g", "240g", "250g", "200", "220", "240", "250"].includes(size) ||
      sku.includes("-IND-");
    const isSampler =
      size === "mini" ||
      size === "sam" ||
      ["100g", "110g", "100", "110"].includes(size) ||
      sku.includes("-SAM-");

    if (isIndulge) {
      return {
        key: `${isSweet ? "sweet" : "savory"}-large`,
        label: `${flavorLabel} (${getSizeLabel("Large", sku)})`,
        order: flavorOrder,
      };
    }

    if (isSampler) {
      return {
        key: `${isSweet ? "sweet" : "savory"}-mini`,
        label: `${flavorLabel} (${getSizeLabel("Mini", sku)})`,
        order: flavorOrder + 1,
      };
    }

    return {
      key: `${isSweet ? "sweet" : "savory"}-other`,
      label: `${flavorLabel} (Other Sizes)`,
      order: flavorOrder + 2,
    };
  }

  if (businessCategory === "Sandwiches & Salads" || businessCategory === "Pasta") {
    const candidates = `${size} ${sku} ${name}`;
    if (/\b(full|whole|fl)\b|\-FL\-/.test(candidates)) {
      return { key: "full", label: "Full", order: 20 };
    }
    if (/\b(solo|sl)\b|\-SL\-/.test(candidates)) {
      return { key: "solo", label: "Solo", order: 21 };
    }
    if (/\b(half|hf)\b|\-HF\-/.test(candidates)) {
      return { key: "half", label: "Half", order: 22 };
    }
    return { key: "standard", label: "Standard", order: 23 };
  }

  return OTHER_SIZE_GROUP;
}

/**
 * Returns Tailwind CSS class strings for a colored size badge.
 * Use this everywhere a size badge/chip is displayed so all sizes are
 * visually consistent across the whole app.
 *
 * Sizes detected (case-insensitive):
 *   SOLO / SL   → violet  (single portion)
 *   HALF / HF   → amber   (snack portion)
 *   FULL / FL / WHOLE → teal / emerald (double portion)
 *   MINI / SAM → rose  (mini jars)
 *   LARGE / IND → orange (large jars)
 *   SAVORY      → sky blue
 *   SWEET       → fuchsia/pink
 *   Other       → slate grey (default)
 */
export function getSizeBadgeStyle(size: string): string {
  const s = (size || "").toLowerCase().trim();
  if (/\b(solo|sl)\b/.test(s))
    return "border-violet-300 bg-violet-100 text-violet-800";
  if (/\b(half|hf)\b/.test(s))
    return "border-amber-300 bg-amber-100 text-amber-800";
  if (/\b(full|whole|fl)\b/.test(s))
    return "border-emerald-300 bg-emerald-100 text-emerald-800";
  if (/\b(mini|sam)\b/.test(s))
    return "border-rose-300 bg-rose-100 text-rose-800";
  if (/\b(large|ind)\b/.test(s))
    return "border-orange-300 bg-orange-100 text-orange-800";
  if (s === "1s" || s.startsWith("1s"))
    return "border-stone-300 bg-stone-100 text-stone-700";
  if (s === "2s" || s.startsWith("2s"))
    return "border-teal-300 bg-teal-100 text-teal-800";
  if (s === "4s" || s.startsWith("4s"))
    return "border-indigo-300 bg-indigo-100 text-indigo-800";
  if (s === "5s" || s.startsWith("5s"))
    return "border-purple-300 bg-purple-100 text-purple-800";
  if (s === "standard")
    return "border-slate-300 bg-slate-100 text-slate-800";
  if (s.includes("savory") || s.includes("svr"))
    return "border-sky-300 bg-sky-100 text-sky-800";
  if (s.includes("sweet") || s.includes("swt"))
    return "border-fuchsia-300 bg-fuchsia-100 text-fuchsia-800";
  return "border-stone-300 bg-stone-100 text-stone-700";
}

/**
 * Returns a short uppercase label for a size string (mapping to exact physical values).
 */
export function getSizeLabel(size: string, sku?: string): string {
  const s = (size || "").toLowerCase().trim();
  const k = (sku || "").toUpperCase().trim();

  if (s === "large" || s === "ind") {
    if (k.includes("SVR") || k.startsWith("PP") || k.startsWith("CGO") || k.startsWith("CLS")) {
      return "Large (200g)";
    }
    return "Large (240g)";
  }
  if (s === "mini" || s === "sam") {
    return "Mini (100g)";
  }
  if (s === "solo" || s === "sl") {
    return "Solo Portion";
  }
  if (s === "half" || s === "hf") {
    return "Half Portion";
  }
  if (s === "full" || s === "fl" || s === "whole") {
    return "Full Portion";
  }
  return (size || "").toUpperCase();
}

export function getFlavorTag(p: ProductIdentity): { label: string; style: string } | null {
  const businessCat = getProductBusinessCategory(p);
  if (businessCat !== "Spreads & Sauces") return null;

  const k = (p.sku || "").toUpperCase();
  const cat = (p.category || "").toLowerCase();
  const isSweet = cat.includes("sweet") || k.includes("SWT") || k.startsWith("YP") || k.startsWith("ST") || k.startsWith("CM") || k.startsWith("WM");

  if (isSweet) {
    return { label: "Sweet", style: "border-fuchsia-300 bg-fuchsia-50 text-fuchsia-700" };
  }
  return { label: "Savory", style: "border-sky-300 bg-sky-50 text-sky-700" };
}

export function formatJars(count: number | string): string {
  const c = Number(count);
  return `${c} ${c === 1 ? "jar" : "jars"}`;
}

export function formatUnits(count: number | string): string {
  const c = Number(count);
  return `${c} ${c === 1 ? "unit" : "units"}`;
}

export function formatProductQuantity(product: ProductIdentity, count: number | string): string {
  return getProductBusinessCategory(product) === "Spreads & Sauces"
    ? formatJars(count)
    : formatUnits(count);
}

export function formatCurrency(value: number | string | null | undefined): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

function toValidDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;

  let str = String(value).trim();
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(str) && !str.endsWith("Z") && !/[+-]\d{2}:?\d{2}$/.test(str)) {
    str = str.replace(" ", "T") + "Z";
  }

  const date = new Date(str);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(value: string | Date | null | undefined): string {
  const date = toValidDate(value);
  if (!date) return "—";
  return new Intl.DateTimeFormat("en-PH", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "Asia/Manila",
  }).format(date);
}

export function formatDateTime(value: string | Date | null | undefined): string {
  const date = toValidDate(value);
  if (!date) return "—";
  return new Intl.DateTimeFormat("en-PH", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Manila",
  }).format(date);
}

export function toProductTitleCase(name: string): string {
  if (!name) return "";

  const lowercaseWords = ["and", "with", "or", "but", "in", "on", "for", "the", "a", "an", "at", "to", "by", "of", "from"];
  const uppercaseWords = ["SKU", "BOM", "DR", "GCash", "Maya", "PWA", "POS", "VAT", "COGS", "AR", "BLT", "PCLB", "PCS", "CMS", "WM", "YP", "CGO", "PP", "ST", "CLS", "WMS", "W23-HF-SW-SWT", "W08-HF-SW-SVR", "W21-HF-SW-SVR"];

  return name
    .split(/\s+/)
    .map((word, index, arr) => {
      const cleanWord = word.replace(/[^a-zA-Z0-9']/g, "");
      const upperWord = cleanWord.toUpperCase();

      if (uppercaseWords.includes(upperWord)) {
        return word.toUpperCase();
      }

      if (lowercaseWords.includes(cleanWord.toLowerCase()) && index > 0 && index < arr.length - 1) {
        return word.toLowerCase();
      }
      if (word.length > 0) {
        return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
      }
      return word;
    })
    .join(" ");
}

export function getManilaToday(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(
    parts
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
  return `${values.year}-${values.month}-${values.day}`;
}

export function getManilaCurrentMonth(): string {
  return getManilaToday().slice(0, 7);
}

