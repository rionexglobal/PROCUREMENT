// Purchase rules. Pure functions, no database. `null` always means "No data" - it is never treated as zero.
export type N = number | null;

/** Whole-number weekly split (largest remainder; ties go to the earlier week). Always adds up to the month. */
export function splitWeeks(month: N, pct: number[] = [50, 10, 10, 30]): N[] {
  if (month === null) return [null, null, null, null];
  const total = Math.round(month);
  const exact = pct.map(p => (total * p) / 100);
  const out = exact.map(x => Math.floor(x + 1e-9));
  const left = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => ({ i, f: +(x - out[i]).toFixed(6) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (let k = 0; k < left; k++) out[order[k % 4].i]++;
  return out;
}
/** 0-based week: days 1-7, 8-14, 15-21, 22-end */
export const weekIndex = (day: number) => (day <= 7 ? 0 : day <= 14 ? 1 : day <= 21 ? 2 : 3);

const all = (...v: N[]): boolean => v.every(x => x !== null);
export const forecast3 = (a: N, b: N, c: N): N => (all(a, b, c) ? a! + b! + c! : null);
export const netStockIn = (opening: N, purchased: N, corporate: N, excluded: N): N =>
  all(opening, purchased, corporate, excluded) ? opening! + purchased! - corporate! - excluded! : null;
export const balanceToBuy = (f3: N, additional: N, net: N, openPo: N): N =>
  all(f3, additional, net, openPo) ? Math.max(0, f3! + additional! - net! - openPo!) : null;
export const totalValue = (balance: N, cost: N): N => (all(balance, cost) ? Math.round(balance! * cost! * 100) / 100 : null);
export const planStatus = (balance: N) => (balance === null ? 'No data' : balance > 0 ? 'To buy' : 'Covered');
export const isUrgent = (stock: N, week: N) => (all(stock, week) ? stock! < week! : null);

export function addMonths(ym: string, n: number) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
export function addDays(iso: string, n: number) {
  return new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
}
/** Today in Asia/Qatar (UTC+3, no daylight saving). */
export const today = () => process.env.TEST_TODAY || new Date(Date.now() + 3 * 36e5).toISOString().slice(0, 10);
export const nowIso = () => new Date().toISOString();
