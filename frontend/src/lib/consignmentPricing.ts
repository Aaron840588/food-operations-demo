export function calculateConsignmentUnitPrice(retailPrice: number, discountRate: number): number {
  return Math.round(retailPrice * (1 - discountRate));
}

export const CONSIGNMENT_DISCOUNT_OPTIONS = [
  { value: "0", label: "0% Off SRP" },
  { value: "0.05", label: "5% Off SRP" },
  { value: "0.1", label: "10% Off SRP (Standard Plan)" },
  { value: "0.12", label: "12% Off SRP (Premium Plan)" },
  { value: "0.15", label: "15% Off SRP" },
  { value: "0.2", label: "20% Off SRP (Wholesale Key Account)" },
] as const;

export function getConsignmentDiscountOptionValue(discountRate: number | string): string {
  const normalizedRate = Number(discountRate);
  return CONSIGNMENT_DISCOUNT_OPTIONS.find(
    (option) => Math.abs(Number(option.value) - normalizedRate) < 0.000001,
  )?.value ?? String(normalizedRate);
}
