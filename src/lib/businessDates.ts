// Business-date helpers (IST studio calendar dates).
//
// Why these exist: `date.toISOString().split("T")[0]` converts to UTC first,
// so in IST (UTC+5:30) a local-midnight Date becomes the *previous* calendar
// day. That silently shifted every generated class/PT slot back one day
// (Monday classes landed on Sunday, Saturday's vanished). Business dates
// must be formatted from local components — never via toISOString().

export function formatYmdLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function parseYmdLocal(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function addDaysYmd(ymd: string, days: number): string {
  const d = parseYmdLocal(ymd);
  d.setDate(d.getDate() + days);
  return formatYmdLocal(d);
}

/**
 * Generate recurring session dates.
 * @param startYmd  first possible date ("YYYY-MM-DD", local calendar date)
 * @param weekdays  JS getDay() numbers (0=Sun … 6=Sat) to repeat on
 * @param weeks     consecutive weeks to generate (first occurrence >= start)
 * Returns ascending "YYYY-MM-DD" strings. Pure calendar math — timezone-safe.
 */
export function generateRecurringDates(startYmd: string, weekdays: number[], weeks: number): string[] {
  if (!weekdays.length || weeks <= 0) return [];
  const start = parseYmdLocal(startYmd);
  if (Number.isNaN(start.getTime())) return [];
  const startDow = start.getDay();
  const out: string[] = [];
  for (const dow of [...weekdays].sort((a, b) => a - b)) {
    const daysUntil = (dow - startDow + 7) % 7;
    const first = new Date(start);
    first.setDate(start.getDate() + daysUntil);
    for (let w = 0; w < weeks; w++) {
      const d = new Date(first);
      d.setDate(first.getDate() + w * 7);
      out.push(formatYmdLocal(d));
    }
  }
  return out.sort();
}
