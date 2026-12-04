"use client";

import { useState } from "react";
import { analysisRanges, type analysisPeriod } from "@/domain/analysis-period";

export function PeriodPicker({ period, date }: { period: ReturnType<typeof analysisPeriod>; date: string }) {
  const [range, setRange] = useState(period.range);
  return <form className="filter period-picker" action="/overview">
    <select name="range" aria-label="统计周期" value={range} onChange={(event) => setRange(event.currentTarget.value as typeof range)}>
      {Object.entries(analysisRanges).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
    {range === "month" && <input aria-label="统计月份" type="month" name="month" min="1900-01" max={date.slice(0, 7)} defaultValue={period.month} required />}
    {(range === "year" || range === "quarter") && <input className="numeric-input" aria-label="年份" type="number" name="year" min={1900} max={date.slice(0, 4)} defaultValue={period.year} required />}
    {range === "quarter" && <select name="quarter" aria-label="季度" defaultValue={period.quarter}>
      {[1, 2, 3, 4].map((q) => <option key={q} value={q}>第 {q} 季度</option>)}
    </select>}
    {range === "custom" && <>
      <input aria-label="开始日" type="date" name="start" min="1900-01-01" max={date} defaultValue={period.start} required />
      <input aria-label="截至日" type="date" name="end" min="1900-01-01" max={date} defaultValue={period.end} required />
    </>}
    <button className="button secondary">查看</button>
  </form>;
}
