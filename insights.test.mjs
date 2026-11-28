import test from 'node:test';
import assert from 'node:assert/strict';
import { computeInsights, periodBefore, serialToIso } from './insights.mjs';

const categories = [
  { category: 'Food & Drink', group: 'Wants' },
  { category: 'Transport', group: 'Needs' },
  { category: 'Salary', group: '' },
  { category: 'Stocks', group: 'Savings' },
];
const tx = (date, type, amount, category, note = '', method = 'QRIS') => ({ date, type, amount, category, method, note });

test('periods: last completed week (Mon-Sun) and calendar month', () => {
  assert.deepEqual(periodBefore('weekly', '2026-11-30'), { start: '2026-11-23', end: '2026-11-29' }); // run on a Monday
  assert.deepEqual(periodBefore('weekly', '2026-11-28'), { start: '2026-11-16', end: '2026-11-22' }); // Saturday: last full week
  assert.deepEqual(periodBefore('weekly', '2026-11-30', 1), { start: '2026-11-16', end: '2026-11-22' });
  assert.deepEqual(periodBefore('monthly', '2026-12-01'), { start: '2026-11-01', end: '2026-11-30' });
  assert.deepEqual(periodBefore('monthly', '2026-03-01'), { start: '2026-02-01', end: '2026-02-28' });
  assert.deepEqual(periodBefore('monthly', '2026-01-01', 1), { start: '2025-11-01', end: '2025-11-30' });
});

test('serial dates', () => {
  assert.equal(serialToIso(46353), '2026-11-27');
  assert.equal(serialToIso(46353.89), '2026-11-27'); // time of day is dropped
});

test('monthly metrics with baselines from earlier full months only', () => {
  const rows = [
    // September (first month logged), October: baseline months
    tx('2026-09-01', 'Expense', 100000, 'Food & Drink', 'gofood'),
    tx('2026-10-01', 'Expense', 300000, 'Food & Drink', 'gofood'),
    // November: the reported month
    tx('2026-11-02', 'Income', 10000000, 'Salary', 'gaji', 'Bank transfer'),
    tx('2026-11-03', 'Expense', 200000, 'Food & Drink', 'gofood'),
    tx('2026-11-07', 'Expense', 200000, 'Food & Drink', 'GoFood '), // Saturday
    tx('2026-11-04', 'Expense', 30000, 'Transport', 'krl', 'Cash'),
    tx('2026-11-05', 'Invest', 2000000, 'Stocks', 'saham BBCA', 'Bank transfer'),
    tx('2026-11-06', 'Invest', -500000, 'Stocks', 'jual', 'Bank transfer'),
    tx('2026-11-06', 'Expense', 10000, 'Uncategorized', 'sesuatu'),
    tx('2026-12-01', 'Expense', 999999, 'Food & Drink'), // after the period: ignored
  ];
  const m = computeInsights('monthly', '2026-12-01', rows, categories);

  assert.deepEqual(m.period, { start: '2026-11-01', end: '2026-11-30', days: 30 });
  assert.equal(m.partial, false);
  assert.equal(m.baselinePeriods, 2); // Oct + Sep; August is before logging began
  assert.deepEqual(m.totals, {
    income: 10000000, spending: 440000, netInvested: 1500000, savings: 9560000, idleCash: 8060000, savingsRate: 0.956, investmentRate: 0.15,
  });
  assert.deepEqual(m.baselineTotals, { income: 0, spending: 200000 });

  const food = m.byCategory[0];
  assert.equal(food.category, 'Food & Drink');
  assert.equal(food.spent, 400000);
  assert.equal(food.count, 2);
  assert.equal(food.baselineAvg, 200000);
  assert.equal(food.deltaPct, 100);
  assert.equal(food.group, 'Wants');

  assert.equal(m.byGroup.wants, 400000);
  assert.equal(m.byGroup.needs, 30000);
  assert.deepEqual(m.byMethod.map((x) => x.method), ['QRIS', 'Cash']);
  assert.deepEqual(m.frequentNotes, [{ note: 'gofood', count: 2, spent: 400000 }]);
  assert.deepEqual(m.smallSpends, { threshold: 50000, count: 2, spent: 40000 });
  assert.equal(m.weekendShare, round3(200000 / 440000));
  assert.deepEqual(m.logging, { days: 30, daysWithEntries: 6, daysWithoutEntries: 24 });
  assert.deepEqual(m.uncategorized, { count: 1, amount: 10000 });
  assert.deepEqual(m.investments, [{ category: 'Stocks', net: 1500000 }]);
  assert.equal(m.topExpenses[0].amount, 200000);
});

test('first period: partial flag, no baselines, no division by zero', () => {
  const m = computeInsights('weekly', '2026-11-30', [tx('2026-11-27', 'Expense', 3000, 'Transport', 'krl')], categories);
  assert.equal(m.partial, true);
  assert.equal(m.baselinePeriods, 0);
  assert.equal(m.baselineTotals, null);
  assert.equal(m.byCategory[0].deltaPct, null);
  assert.equal(m.totals.savingsRate, null);
});

test('empty period', () => {
  const m = computeInsights('weekly', '2026-11-30', [], categories);
  assert.equal(m.totals.spending, 0);
  assert.deepEqual(m.byCategory, []);
  assert.equal(m.weekendShare, null);
});

function round3(x) {
  return Math.round(x * 1000) / 1000;
}
