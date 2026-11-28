// Deterministic period metrics for the insight routine. Pure: rows in, numbers out.
// All dates are "YYYY-MM-DD" strings on the Jakarta calendar; day math runs in UTC to avoid DST/offset drift.

const DAY = 86400000;
const SMALL_SPEND = 50000;

const toDay = (iso) => Date.parse(`${iso}T00:00:00Z`);
const toIso = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (iso, n) => toIso(toDay(iso) + n * DAY);
const round = (x, digits = 3) => (x === null || !isFinite(x) ? null : Math.round(x * 10 ** digits) / 10 ** digits);
const ratio = (a, b) => (b ? round(a / b) : null);

/** Sheets serial date (days since 1899-12-30) -> "YYYY-MM-DD". */
export function serialToIso(serial) {
  return toIso(Math.round((serial - 25569) * DAY));
}

/** The last completed period before `today`: Mon-Sun week, or calendar month. `back` steps further into the past. */
export function periodBefore(kind, today, back = 0) {
  if (kind === 'weekly') {
    const mondayOffset = (new Date(toDay(today)).getUTCDay() + 6) % 7;
    const start = addDays(today, -mondayOffset - 7 * (back + 1));
    return { start, end: addDays(start, 6) };
  }
  const d = new Date(toDay(today));
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1 - back, 1);
  const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 0);
  return { start: toIso(start), end: toIso(end) };
}

const inPeriod = (tx, p) => tx.date >= p.start && tx.date <= p.end;
const sumBy = (txs, type) => txs.filter((t) => t.type === type).reduce((s, t) => s + t.amount, 0);

/**
 * transactions: [{date, type, amount, category, method, note}], categories: [{category, group}].
 * Returns the metrics for the period that ended most recently before `today`, plus baselines from earlier periods.
 */
export function computeInsights(kind, today, transactions, categories) {
  const groupOf = Object.fromEntries(categories.map((c) => [c.category, c.group || '']));
  const period = periodBefore(kind, today);
  const txs = transactions.filter((t) => inPeriod(t, period));
  const expenses = txs.filter((t) => t.type === 'Expense');
  const firstDate = transactions.reduce((min, t) => (t.date < min ? t.date : min), '9999-12-31');

  // Baselines use only earlier periods that started after logging began, so empty pre-history doesn't drag averages to 0.
  const maxBaseline = kind === 'weekly' ? 4 : 3;
  const baselines = [];
  for (let back = 1; back <= maxBaseline; back++) {
    const p = periodBefore(kind, today, back);
    if (p.start >= firstDate) baselines.push(p);
  }
  const baselineAvg = (filter) =>
    baselines.length
      ? round(baselines.reduce((s, p) => s + transactions.filter((t) => inPeriod(t, p) && filter(t)).reduce((a, t) => a + t.amount, 0), 0) / baselines.length, 0)
      : null;

  const income = sumBy(txs, 'Income');
  const spending = sumBy(txs, 'Expense');
  const netInvested = sumBy(txs, 'Invest');
  const savings = income - spending;

  const byCategory = Object.entries(group(expenses, (t) => t.category))
    .map(([category, list]) => {
      const spent = list.reduce((s, t) => s + t.amount, 0);
      const base = baselineAvg((t) => t.type === 'Expense' && t.category === category);
      return {
        category,
        group: groupOf[category] || '',
        spent,
        count: list.length,
        avgTicket: Math.round(spent / list.length),
        share: ratio(spent, spending),
        baselineAvg: base,
        deltaPct: base ? round(((spent - base) / base) * 100, 1) : null,
      };
    })
    .sort((a, b) => b.spent - a.spent);

  const groupSpend = (g) => expenses.filter((t) => groupOf[t.category] === g).reduce((s, t) => s + t.amount, 0);
  const needs = groupSpend('Needs');
  const wants = groupSpend('Wants');

  const days = (toDay(period.end) - toDay(period.start)) / DAY + 1;
  const loggedDays = new Set(txs.map((t) => t.date)).size;
  const weekend = expenses.filter((t) => [0, 6].includes(new Date(toDay(t.date)).getUTCDay())).reduce((s, t) => s + t.amount, 0);
  const small = expenses.filter((t) => t.amount < SMALL_SPEND);
  const uncategorized = txs.filter((t) => t.category === 'Uncategorized');

  return {
    kind,
    period: { ...period, days },
    partial: firstDate > period.start, // logging began mid-period
    baselinePeriods: baselines.length,
    totals: {
      income,
      spending,
      netInvested,
      savings,
      idleCash: savings - netInvested,
      savingsRate: ratio(savings, income),
      investmentRate: ratio(netInvested, income),
    },
    baselineTotals: baselines.length
      ? { income: baselineAvg((t) => t.type === 'Income'), spending: baselineAvg((t) => t.type === 'Expense') }
      : null,
    byCategory,
    byGroup: { needs, wants, needsShareOfIncome: ratio(needs, income), wantsShareOfIncome: ratio(wants, income), savingsShareOfIncome: ratio(savings, income) },
    byMethod: Object.entries(group(expenses, (t) => t.method))
      .map(([method, list]) => ({ method, spent: list.reduce((s, t) => s + t.amount, 0) }))
      .map((m) => ({ ...m, share: ratio(m.spent, spending) }))
      .sort((a, b) => b.spent - a.spent),
    topExpenses: [...expenses].sort((a, b) => b.amount - a.amount).slice(0, 5).map(({ date, amount, category, note }) => ({ date, amount, category, note })),
    frequentNotes: Object.entries(group(expenses.filter((t) => t.note), (t) => t.note.trim().toLowerCase()))
      .filter(([, list]) => list.length >= 2)
      .map(([note, list]) => ({ note, count: list.length, spent: list.reduce((s, t) => s + t.amount, 0) }))
      .sort((a, b) => b.spent - a.spent)
      .slice(0, 5),
    smallSpends: { threshold: SMALL_SPEND, count: small.length, spent: small.reduce((s, t) => s + t.amount, 0) },
    weekendShare: ratio(weekend, spending),
    logging: { days, daysWithEntries: loggedDays, daysWithoutEntries: days - loggedDays },
    uncategorized: { count: uncategorized.length, amount: uncategorized.reduce((s, t) => s + Math.abs(t.amount), 0) },
    investments: Object.entries(group(txs.filter((t) => t.type === 'Invest'), (t) => t.category)).map(([category, list]) => ({
      category,
      net: list.reduce((s, t) => s + t.amount, 0),
    })),
  };
}

function group(list, key) {
  const out = {};
  for (const item of list) (out[key(item)] ||= []).push(item);
  return out;
}
