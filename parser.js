// Pure parsing for Telegram entries. No Apps Script APIs here, so `node --test` can run it.
//
// Line grammar:  [@date] [+|in|inv] then amount, category alias, method and note in any order
//   35k makan qris nasi padang   -> Expense · 35.000 · Food & Drink · QRIS · nasi padang
//   +8jt gaji                    -> Income  · 8.000.000 · Salary
//   inv -1.5jt reksadana         -> Invest  · -1.500.000 · Mutual funds (a sell)
//   @kemarin 20k kopi            -> dated yesterday

const METHODS = {
  qris: 'QRIS',
  tf: 'Bank transfer', trf: 'Bank transfer', transfer: 'Bank transfer', bank: 'Bank transfer',
  cash: 'Cash', tunai: 'Cash',
};
const DEFAULT_METHOD = { Expense: 'QRIS', Income: 'Bank transfer', Invest: 'Bank transfer' };
const TYPE_PREFIXES = { in: 'Income', inv: 'Invest' };
const MULTIPLIERS = { k: 1e3, rb: 1e3, ribu: 1e3, jt: 1e6, juta: 1e6 };
const YESTERDAY = ['kemarin', 'kmrn', 'yesterday', 'yday'];

/** "25k" | "1.5jt" | "25.000" | "-2jt" -> integer rupiah, or null when not an amount. */
function parseAmount(token) {
  const m = /^(-)?(\d+(?:[.,]\d+)*)(k|rb|ribu|jt|juta)?$/i.exec(token);
  if (!m) return null;
  const [, minus, num, unit] = m;
  let value;
  if (unit) {
    if (!/^\d+(?:[.,]\d+)?$/.test(num)) return null; // with a unit, "." or "," is a decimal point: 1.5jt
    value = Math.round(Number(num.replace(',', '.')) * MULTIPLIERS[unit.toLowerCase()]);
  } else {
    if (!/^(?:\d+|\d{1,3}(?:[.,]\d{3})+)$/.test(num)) return null; // without one, only thousands grouping: 25.000
    value = Number(num.replace(/[.,]/g, ''));
  }
  if (!value) return null;
  return minus ? -value : value;
}

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function makeDate(year, month, day) {
  const date = new Date(year, month, day);
  return date.getMonth() === month && date.getDate() === day ? date : null; // rejects 31/02
}

/** "kemarin" | "25/11" | "25/11/2026" -> Date at local midnight, or null. */
function parseDate(word, today) {
  const w = word.toLowerCase();
  if (YESTERDAY.includes(w)) return new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const m = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}|\d{2}))?$/.exec(w);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]) - 1;
  let year = m[3] ? Number(m[3]) : today.getFullYear();
  if (year < 100) year += 2000;
  let date = makeDate(year, month, day);
  // "@28/12" sent in January means last December.
  if (date && !m[3] && date > today) date = makeDate(year - 1, month, day);
  return date;
}

/** One line -> {date, type, amount, category, method, note} or {error}. */
function parseLine(line, aliases, now) {
  const today = startOfDay(now);
  let date = today;
  const words = [];
  for (const w of line.trim().split(/\s+/)) {
    if (!w.startsWith('@')) {
      words.push(w);
      continue;
    }
    date = parseDate(w.slice(1), today);
    if (!date) return { error: `bad date "${w}" (use @kemarin or @25/11)` };
  }
  if (date > today) return { error: 'date is in the future' };

  let forcedType = null;
  if (words.length && words[0].startsWith('+')) {
    forcedType = 'Income';
    words[0] = words[0].slice(1);
    if (!words[0]) words.shift();
  } else if (words.length && TYPE_PREFIXES[words[0].toLowerCase()]) {
    forcedType = TYPE_PREFIXES[words.shift().toLowerCase()];
  }

  // The amount may sit anywhere ("gaji 16jt", "16jt gaji"). Values under 100 are counts in the note, not rupiah:
  // "makan 2 orang 50k" -> 50k. ponytail: a stray number >= 100 before the amount wins; put the amount first if that happens.
  const at = words.findIndex((w) => Math.abs(parseAmount(w) || 0) >= 100);
  if (at === -1) return { error: 'amount missing or invalid (e.g. 35k, 1.5jt, 25000)' };
  const amount = parseAmount(words.splice(at, 1)[0]);

  let method = null;
  let category = null;
  const note = [];
  let aliasAt = -1;
  for (const w of words) {
    const key = w.toLowerCase();
    if (!method && METHODS[key]) {
      method = METHODS[key];
      continue; // already in the method column
    }
    if (!category && aliases[key]) {
      category = aliases[key];
      aliasAt = note.length;
    }
    note.push(w);
  }
  // A generic category word ("food mcd") adds nothing next to the category column, so drop it when other words remain.
  // Specific aliases ("gofood mcd", "kopi kenangan") and lone words ("krl 3000") stay in the note.
  if (category && category.generic && note.length > 1) note.splice(aliasAt, 1);

  if (category && forcedType && category.type !== forcedType) {
    return { error: `"${category.category}" is an ${category.type} category, not ${forcedType}` };
  }
  const type = category ? category.type : forcedType || 'Expense';
  if (amount < 0 && type !== 'Invest') {
    return { error: 'negative amounts are only for selling investments (inv -1jt ...)' };
  }
  return {
    date,
    type,
    amount,
    category: category ? category.category : 'Uncategorized',
    method: method || DEFAULT_METHOD[type],
    note: note.join(' '),
  };
}

/** Multi-line message -> one result per non-empty line, each tagged with its source line. */
function parseMessage(text, aliases, now) {
  return text
    .split('\n')
    .filter((l) => l.trim())
    .map((line) => Object.assign({ line: line.trim() }, parseLine(line, aliases, now)));
}

/**
 * categories tab rows (no header): [category, type, group, monthly_budget, aliases] -> {alias: {category, type, generic}}.
 * generic: the alias is a word of the category name or the row's first alias ("food", "makan").
 */
function buildAliasMap(rows) {
  const map = {};
  for (const [category, type, , , aliases] of rows) {
    if (!category) continue;
    const list = String(aliases || '').split(',').map((a) => a.trim().toLowerCase()).filter(Boolean);
    const nameWords = String(category).toLowerCase().split(/[^a-z0-9]+/);
    for (const key of list) {
      if (!map[key]) map[key] = { category, type, generic: key === list[0] || nameWords.includes(key) }; // first row wins on a duplicate alias
    }
  }
  return map;
}

function formatIdr(n) {
  return (n < 0 ? '-' : '') + String(Math.abs(n)).replace(/\B(?=(\d{3})+$)/g, '.');
}

function ymd(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatResult(r, now) {
  if (r.error) return `❌ "${r.line}": ${r.error}`;
  const parts = [r.type, formatIdr(r.amount), r.category, r.method];
  if (r.note) parts.push(r.note);
  if (r.date.getTime() !== startOfDay(now).getTime()) parts.push(`📅 ${ymd(r.date)}`);
  const warn = r.category === 'Uncategorized' ? '\n   ⚠️ no category matched: fix it in the sheet or add an alias' : '';
  return `✅ ${parts.join(' · ')}${warn}`;
}

if (typeof module !== 'undefined') {
  module.exports = { METHODS, TYPE_PREFIXES, parseAmount, parseDate, parseLine, parseMessage, buildAliasMap, formatIdr, formatResult };
}
