import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCommand, HELP, COMMANDS } from './commands.mjs';
import setup from './setup.js';

const tx = (date, type, amount, category, note = '', method = 'QRIS') => ({ date, type, amount, category, method, note });
const data = {
  categories: setup.SEED_CATEGORIES,
  transactions: [
    tx('2026-10-05', 'Expense', 50000, 'Food & Drink', 'gofood'),
    tx('2026-10-20', 'Expense', 400000, 'Food & Drink', 'dinner'), // before the same point (28 Oct): included
    tx('2026-10-30', 'Expense', 999000, 'Food & Drink', 'late oct'), // after the same point: excluded from comparison
    tx('2026-11-01', 'Income', 16000000, 'Salary', 'gaji', 'Bank transfer'),
    tx('2026-11-03', 'Expense', 22000, 'Food & Drink', 'gofood'),
    tx('2026-11-10', 'Expense', 30000, 'Food & Drink', 'GoFood'),
    tx('2026-11-12', 'Invest', 2000000, 'Stocks', 'saham BBCA', 'Bank transfer'),
    tx('2026-11-28', 'Expense', 3000, 'Transport', 'krl'),
    tx('2026-11-28', 'Expense', 9000, 'Transport', 'gojek'),
    tx('2026-11-28', 'Expense', 15000, 'Uncategorized', 'sesuatu'),
  ],
};
const TODAY = '2026-11-28';
let loads = 0;
const run = (text) => handleCommand(text, TODAY, async () => (loads++, data));

test('/help, /start and unknown commands return help without reading the sheet', async () => {
  loads = 0;
  for (const t of ['/help', '/start', '/nope']) assert.equal(await run(t), HELP);
  assert.equal(loads, 0);
  for (const c of COMMANDS) assert.match(HELP, new RegExp(`/${c.command} `));
});

test('/today lists today only', async () => {
  const text = await run('/today');
  assert.match(text, /^🗓 Today · 28 Nov · spent Rp 27\.000 \(3 entries\)/);
  assert.match(text, /• Rp 3\.000 · Transport · krl/);
  assert.doesNotMatch(text, /gofood/);
  assert.equal(await handleCommand('/today', '2026-11-29', async () => data), 'Nothing logged today (29 Nov).');
});

test('/month: totals, saved %, pace, last month, top categories', async () => {
  const text = await run('/month');
  assert.equal(
    text,
    [
      '📅 Nov 1–28',
      'Spent Rp 79.000 · Income Rp 16.000.000 · Invested Rp 2.000.000',
      'Saved 100% of income',
      'Pace: ~Rp 84.643 by 30 Nov (Oct: Rp 1.449.000)', // 79.000 / 28 * 30
      'Top: Food & Drink Rp 52.000 · Uncategorized Rp 15.000 · Transport Rp 12.000',
      'Details: /cat',
    ].join('\n')
  );
});

test('/cat alone lists categories as tap links, spend first, with examples', async () => {
  const text = await run('/cat');
  const lines = text.split('\n');
  assert.equal(lines[2], '/cat_makan Food & Drink · Rp 52.000');
  assert.equal(lines[3], '/cat_transport Transport · Rp 12.000');
  assert.match(text, /No spend yet: \/cat_groceries Groceries · \/cat_bills Bills/);
  assert.match(text, /Income: \/cat_gaji Salary · \/cat_bonus Bonus/);
  assert.match(text, /Invest: \/cat_saham Stocks/);
  assert.match(text, /⚠️ Uncategorized: Rp 15\.000/);
  assert.match(text, /Examples: \/cat makan · \/cat gojek$/);
});

test('/cat <alias>, /cat_<alias> and /cat <full name> all show the same detail', async () => {
  const a = await run('/cat gofood');
  assert.equal(a, await run('/cat_makan'));
  assert.equal(a, await run('/cat food & drink'));
  assert.equal(
    a,
    [
      '📂 Food & Drink · Nov 1–28',
      'Rp 52.000 · 2× · avg Rp 26.000',
      'Same point in Oct: Rp 450.000 (-88%)',
      'Top notes: gofood 2× Rp 52.000',
      '',
      'Recent:',
      '10 Nov · Rp 30.000 · GoFood',
      '3 Nov · Rp 22.000 · gofood',
      '30 Oct · Rp 999.000 · late oct',
    ].join('\n')
  );
  assert.match(await run('/cat xyz'), /Unknown category "xyz"\. Send \/cat to see the list\./);
  assert.match(await run('/cat_gaji'), /^📂 Salary · Nov 1–28\nRp 16\.000\.000 · 1×/);
});

test('/last defaults to 5, accepts n, caps at 20, newest first', async () => {
  const five = (await run('/last')).split('\n');
  assert.equal(five[0], '🧾 Last 5 entries (newest first)');
  assert.equal(five[1], '28 Nov · Rp 15.000 · Uncategorized · QRIS · sesuatu');
  assert.equal(five.length, 6);
  assert.equal((await run('/last 2')).split('\n').length, 3);
  assert.equal((await run('/last 999')).split('\n').length, data.transactions.length + 1);
  assert.match(await run('/last abc'), /^🧾 Last 5/);
  assert.match((await run('/last 10')).split('\n')[4], /12 Nov · Invest Rp 2\.000\.000 · Stocks · Bank transfer · saham BBCA/);
});

test('bot-name suffix in group chats is ignored', async () => {
  assert.equal(await run('/month@avoir_bot'), await run('/month'));
});
