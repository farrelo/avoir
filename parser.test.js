const test = require('node:test');
const assert = require('node:assert/strict');
const { METHODS, TYPE_PREFIXES, parseAmount, parseMessage, parseLine, buildAliasMap, formatIdr, formatResult } = require('./parser.js');
const { TYPES, METHOD_NAMES, SEED_CATEGORIES } = require('./setup.js');

const aliases = buildAliasMap(SEED_CATEGORIES);
const now = new Date(2026, 10, 27, 10, 0); // 27 Nov 2026, local time
const day = (y, m, d) => new Date(y, m - 1, d);

test('amounts', () => {
  const ok = { '25k': 25000, '25K': 25000, '25rb': 25000, '1.5jt': 1500000, '1,5jt': 1500000, '0.5jt': 500000,
    '2juta': 2000000, '25000': 25000, '25.000': 25000, '25,000': 25000, '1.250.000': 1250000, '-1.5jt': -1500000 };
  for (const [token, want] of Object.entries(ok)) assert.equal(parseAmount(token), want, token);
  for (const bad of ['1.5', '25.00', '1.2.3jt', '0', '0k', 'abc', 'k', '', '25kk']) assert.equal(parseAmount(bad), null, bad);
});

test('expense with category, method and note', () => {
  assert.deepEqual(parseLine('35k makan qris nasi padang', aliases, now), {
    date: day(2026, 11, 27), type: 'Expense', amount: 35000, category: 'Food & Drink', method: 'QRIS', note: 'nasi padang',
  });
});

test('words after the amount can come in any order', () => {
  const r = parseLine('35k QRIS nasi padang MAKAN', aliases, now);
  assert.equal(r.category, 'Food & Drink');
  assert.equal(r.method, 'QRIS');
  assert.equal(r.note, 'nasi padang');
});

test('income: explicit prefix or inferred from the category', () => {
  for (const line of ['+8jt gaji', '+ 8jt gaji', 'in 8jt gaji', '8jt gaji']) {
    const r = parseLine(line, aliases, now);
    assert.equal(r.type, 'Income', line);
    assert.equal(r.amount, 8000000, line);
    assert.equal(r.category, 'Salary', line);
    assert.equal(r.method, 'Bank transfer', line);
  }
});

test('investment buy and sell', () => {
  assert.deepEqual(parseLine('inv 2jt saham BBCA', aliases, now), {
    date: day(2026, 11, 27), type: 'Invest', amount: 2000000, category: 'Stocks', method: 'Bank transfer', note: 'BBCA',
  });
  const sell = parseLine('inv -1.5jt reksadana', aliases, now);
  assert.equal(sell.amount, -1500000);
  assert.equal(sell.category, 'Mutual funds');
});

test('unknown category is kept as Uncategorized, never dropped', () => {
  const r = parseLine('35k nasi padang', aliases, now);
  assert.equal(r.type, 'Expense');
  assert.equal(r.category, 'Uncategorized');
  assert.equal(r.method, 'QRIS');
  assert.equal(r.note, 'nasi padang');
  assert.match(formatResult({ line: '35k nasi padang', ...r }, now), /no category matched/);
});

test('errors', () => {
  assert.match(parseLine('makan enak', aliases, now).error, /amount/);
  assert.match(parseLine('makan 2 orang', aliases, now).error, /amount/);
  assert.match(parseLine('+', aliases, now).error, /amount/);
  assert.match(parseLine('-50k makan', aliases, now).error, /negative/);
  assert.match(parseLine('+8jt makan', aliases, now).error, /Expense category, not Income/);
  assert.match(parseLine('@31/02 20k kopi', aliases, now).error, /bad date/);
  assert.match(parseLine('@1/12/2026 20k kopi', aliases, now).error, /future/);
});

test('backdating', () => {
  assert.deepEqual(parseLine('@kemarin 20k kopi', aliases, now).date, day(2026, 11, 26));
  assert.deepEqual(parseLine('20k kopi @25/11', aliases, now).date, day(2026, 11, 25));
  assert.deepEqual(parseLine('@25-11-26 20k kopi', aliases, now).date, day(2026, 11, 25));
  assert.deepEqual(parseLine('@28/12 20k kopi', aliases, now).date, day(2025, 12, 28)); // no year + future = last year
  assert.deepEqual(parseLine('@kemarin 20k kopi', aliases, day(2026, 3, 1)).date, day(2026, 2, 28));
});

test('multi-line message, blank lines skipped, each result tagged', () => {
  const rs = parseMessage('35k makan\n\n  +8jt gaji  \nbad', aliases, now);
  assert.equal(rs.length, 3);
  assert.equal(rs[1].line, '+8jt gaji');
  assert.equal(rs[1].type, 'Income');
  assert.ok(rs[2].error);
  assert.match(formatResult(rs[0], now), /^✅ Expense · 35\.000 · Food & Drink · QRIS · makan$/);
  assert.match(formatResult(parseMessage('@kemarin 20k kopi', aliases, now)[0], now), /📅 2026-11-26/);
});

test('formatIdr', () => {
  assert.equal(formatIdr(1500000), '1.500.000');
  assert.equal(formatIdr(-35000), '-35.000');
  assert.equal(formatIdr(500), '500');
});

test('seed categories: valid types, aliases unique and not shadowed by methods or prefixes', () => {
  const seen = new Set();
  for (const [category, type, , , list] of SEED_CATEGORIES) {
    if (category !== 'Uncategorized') assert.ok(TYPES.includes(type), category);
    for (const a of list.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
      assert.ok(!seen.has(a), `duplicate alias ${a}`);
      assert.ok(!METHODS[a] && !TYPE_PREFIXES[a], `alias ${a} collides with a method or prefix`);
      seen.add(a);
    }
  }
});

test('sheet method dropdown matches parser methods', () => {
  assert.deepEqual([...new Set(Object.values(METHODS))].sort(), [...METHOD_NAMES].sort());
});

test('amount can come after the category; small numbers stay in the note', () => {
  const salary = parseLine('gaji 16406000', aliases, now);
  assert.equal(salary.type, 'Income');
  assert.equal(salary.amount, 16406000);
  assert.equal(salary.category, 'Salary');
  const meal = parseLine('makan 2 orang 50k', aliases, now);
  assert.equal(meal.amount, 50000);
  assert.equal(meal.note, '2 orang');
  assert.equal(salary.note, 'gaji');
  assert.equal(parseLine('krl 3000', aliases, now).note, 'krl');
  assert.equal(parseLine('inv saham BBCA 2jt', aliases, now).amount, 2000000);
  assert.equal(parseLine('kopi 25.000 tunai', aliases, now).method, 'Cash');
});

test('generic category words leave the note; specific aliases and lone words stay', () => {
  const note = (line) => parseLine(line, aliases, now).note;
  assert.equal(note('food mcd 100k'), 'mcd'); // word of the category name
  assert.equal(note('makan mcd 100k'), 'mcd'); // first alias of the row
  assert.equal(note('gofood mcd 100k'), 'gofood mcd');
  assert.equal(note('kopi kenangan 25k'), 'kopi kenangan');
  assert.equal(note('transport gojek 20k'), 'gojek');
  assert.equal(note('krl 3000'), 'krl');
  assert.equal(note('makan 35k'), 'makan');
  assert.equal(note('gaji 16jt'), 'gaji');
  assert.equal(note('35k qris makan'), 'makan'); // the method word is not a note word
});
