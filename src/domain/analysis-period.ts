import { checkCalendarDate, today } from "./money";

export function dateOr(value: unknown, fallback: string) {
  if (typeof value !== "string") return fallback;
  try {
    checkCalendarDate(value);
    return value <= today() ? value : fallback;
  } catch {
    return fallback;
  }
}

export const analysisRanges = { month: "月份", quarter: "季度", year: "年度", custom: "自定义" } as const;
type Range = keyof typeof analysisRanges;

function monthEnd(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

export function analysisPeriod(params: Record<string, unknown>, now = today()) {
  const range: Range = typeof params.range === "string" && Object.hasOwn(analysisRanges, params.range) ? params.range as Range : "month";
  const month = typeof params.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month)
    && params.month >= "1900-01" && params.month <= now.slice(0, 7) ? params.month : now.slice(0, 7);
  const year = typeof params.year === "string" && /^\d{4}$/.test(params.year)
    && params.year >= "1900" && params.year <= now.slice(0, 4) ? params.year : now.slice(0, 4);
  const currentQuarter = Math.ceil(Number(now.slice(5, 7)) / 3);
  const requestedQuarter = typeof params.quarter === "string" && /^[1-4]$/.test(params.quarter) ? Number(params.quarter) : currentQuarter;
  const quarter = year === now.slice(0, 4) ? Math.min(currentQuarter, requestedQuarter) : requestedQuarter;
  let start = month + "-01";
  let end = monthEnd(Number(month.slice(0, 4)), Number(month.slice(5)));
  if (range === "year") {
    start = year + "-01-01";
    end = year + "-12-31";
  }
  if (range === "quarter") {
    start = `${year}-${String(quarter * 3 - 2).padStart(2, "0")}-01`;
    end = monthEnd(Number(year), quarter * 3);
  }
  if (range === "custom") {
    end = dateOr(params.end, now);
    start = dateOr(params.start, end.slice(0, 7) + "-01");
  }
  end = end < now ? end : now;
  return { range, month, year, quarter, start: start > end ? end : start, end };
}
