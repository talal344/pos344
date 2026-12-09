import { roundPositiveQuotient } from './stock.js';
import { amountFromMinor } from './workspace.js';

export type DailyRevenue = { date: string; revenueMinor: string; salesCount: number };
export const forecastHistoryDays = 28;
const minimumSalesDays = 7;

function calendarDate(day: string) {
  return new Date(`${day}T00:00:00Z`);
}

export function forecastSales(daily: readonly DailyRevenue[], horizon: number, hasFullWindow: boolean) {
  const salesDays = daily.filter(({ salesCount }) => salesCount > 0).length;
  const history = daily.map(({ date, revenueMinor, salesCount }) => ({ date, revenue: amountFromMinor(revenueMinor), salesCount }));
  const basis = { horizon, hasFullWindow, minimumSalesDays, salesDays, history };
  const lastDay = daily.at(-1)?.date;
  if (!lastDay || daily.length !== forecastHistoryDays || !hasFullWindow || salesDays < minimumSalesDays) {
    return { ...basis, status: 'insufficient_history' as const, estimates: [], estimatedTotal: null };
  }

  const weekdayTotals = Array<bigint>(7).fill(0n);
  for (const { date, revenueMinor } of daily) {
    const weekday = calendarDate(date).getUTCDay();
    weekdayTotals[weekday] = (weekdayTotals[weekday] ?? 0n) + BigInt(revenueMinor);
  }
  const next = calendarDate(lastDay);
  let total = 0n;
  const estimates = Array.from({ length: horizon }, () => {
    next.setUTCDate(next.getUTCDate() + 1);
    const weekdayTotal = weekdayTotals[next.getUTCDay()] ?? 0n;
    const amount = weekdayTotal < 0n ? -roundPositiveQuotient(-weekdayTotal, 4n) : roundPositiveQuotient(weekdayTotal, 4n);
    total += amount;
    return { date: next.toISOString().slice(0, 10), revenue: amountFromMinor(amount) };
  });
  return { ...basis, status: 'estimate' as const, estimates, estimatedTotal: amountFromMinor(total) };
}
