export interface SundayOption {
  date: string;
  label: string;
  badge: string;
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseIsoDate(value?: string | null): Date | null {
  const match = value?.match(ISO_DATE_PATTERN);
  if (!match) return null;
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? null : parsed;
}

function toIsoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function getManilaTodayIso(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function getUpcomingSundayOptions(
  eventDate?: string | null,
  todayIso = getManilaTodayIso(),
  count = 4,
): SundayOption[] {
  const today = parseIsoDate(todayIso) ?? parseIsoDate(getManilaTodayIso())!;
  const event = parseIsoDate(eventDate);
  const start = event && event > today ? event : today;
  const daysUntilSunday = (7 - start.getUTCDay()) % 7;
  const firstSunday = new Date(start);
  firstSunday.setUTCDate(firstSunday.getUTCDate() + daysUntilSunday);

  return Array.from({ length: Math.max(count, 0) }, (_, index) => {
    const date = new Date(firstSunday);
    date.setUTCDate(firstSunday.getUTCDate() + index * 7);
    return {
      date: toIsoDate(date),
      label: new Intl.DateTimeFormat("en-US", {
        weekday: "long",
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      }).format(date),
      badge: index === 0 ? "Next Sunday Market" : "Sunday Market",
    };
  });
}

export function isAllowedSundayDate(value: string, options: SundayOption[]): boolean {
  return options.some(option => option.date === value);
}
