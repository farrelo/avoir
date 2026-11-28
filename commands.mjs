// Telegram read commands: /today, /month, /cat, /last, /help. Pure: transactions + categories in, reply text out.
// Dates are "YYYY-MM-DD" strings on the Jakarta calendar.
import parser from './parser.js';

const { formatIdr, buildAliasMap } = parser;

/** Single source for the "/" menu (setMyCommands) and /help. */
export const COMMANDS = [
  { command: 'today', description: 'Entries logged today and their total' },
  { command: 'month', description: 'This month so far: spent, income, saved, pace' },
  { command: 'cat', description: 'Categories with spending; /cat makan for details' },
  { command: 'last', description: 'Last 5 entries (/last 10 for more) to spot typos' },
  { command: 'help', description: 'How to log entries' },
];

export const HELP = [
  'Log one entry per line:',
  '35k makan qris nasi padang',
  'gaji 8jt             (income)',
  'inv 2jt saham BBCA   (investment buy)',
  'inv -1.5jt rd        (investment sell)',
  '@kemarin 20k kopi    (backdate; or @25/11)',
  '',
  'Amounts: 25k, 25rb, 1.5jt, 25000, 25.000',
  'Methods: qris, tf, cash (default: qris for expenses, tf for income/invest)',
  'Edit or delete rows in the sheet.',
  '',
  ...COMMANDS.map((c) => `/${c.command}  ${c.description}`),
].join('\n');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const rp = (n) => `Rp ${formatIdr(n)}`;
const sum = (list) => list.reduce((s, t) => s + t.amount, 0);
const day = (iso) => Number(iso.slice(8, 10));
const fmtDay = (iso) => `${day(iso)} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
const monthName = (iso) => MONTHS[Number(iso.slice(5, 7)) - 1];
const monthStart = (iso) => `${iso.slice(0, 8)}01`;
const daysInMonth = (iso) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).getUTCDate();
const prevMonth = (iso) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 2, 1)).toISOString().slice(0, 10);
const between = (txs, start, end) => txs.filter((t) => t.date >= start && t.date <= end);
const pct = (cur, prev) => (prev ? `${cur >= prev ? '+' : ''}${Math.round(((cur - prev) / prev) * 100)}%` : '');
const typeTag = (t) => (t.type === 'Expense' ? '' : `${t.type} `);

/**
 * text: the command message, today: "YYYY-MM-DD", load: async () => ({transactions, categories}).
 * categories are rows of the categories tab: [category, type, group, monthly_budget, aliases].
 */
export async function handleCommand(text, today, load) {
  const [head, ...args] = text.trim().split(/\s+/);
  const name = head.slice(1).split('@')[0].toLowerCase(); // "/cat@avoir_bot" in group chats
  if (name.startsWith('cat_')) return catDetail(name.slice(4), today, await load());
  switch (name) {
    case 'today':
      return todayText(today, await load());
    case 'month':
      return monthText(today, await load());
    case 'cat':
      return args.length ? catDetail(args.join(' '), today, await load()) : catList(today, await load());
    case 'last':
      return lastText(args[0], await load());
    default:
      return HELP; // /help, /start, and anything unknown
  }
}

function todayText(today, { transactions }) {
  const list = transactions.filter((t) => t.date === today);
  if (!list.length) return `Nothing logged today (${fmtDay(today)}).`;
  const spent = sum(list.filter((t) => t.type === 'Expense'));
  return [
    `🗓 Today · ${fmtDay(today)} · spent ${rp(spent)} (${list.length} ${list.length === 1 ? 'entry' : 'entries'})`,
    ...list.map((t) => `• ${typeTag(t)}${rp(t.amount)} · ${t.category}${t.note ? ` · ${t.note}` : ''}`),
  ].join('\n');
}

function monthText(today, { transactions }) {
  const list = between(transactions, monthStart(today), today);
  const of = (type) => sum(list.filter((t) => t.type === type));
  const income = of('Income');
  const spending = of('Expense');
  const invested = of('Invest');
  const dim = daysInMonth(today);
  const pace = Math.round((spending / day(today)) * dim);
  const last = prevMonth(today);
  const lastSpending = sum(between(transactions, last, `${last.slice(0, 8)}31`).filter((t) => t.type === 'Expense'));

  const byCat = {};
  for (const t of list.filter((x) => x.type === 'Expense')) byCat[t.category] = (byCat[t.category] || 0) + t.amount;
  const top = Object.entries(byCat).sort((a, b) => b[1] - a[1]).slice(0, 3);

  return [
    `📅 ${monthName(today)} 1–${day(today)}`,
    `Spent ${rp(spending)} · Income ${rp(income)} · Invested ${rp(invested)}`,
    income ? `Saved ${Math.round(((income - spending) / income) * 100)}% of income` : 'No income logged yet this month',
    `Pace: ~${rp(pace)} by ${dim} ${monthName(today)}${lastSpending ? ` (${monthName(last)}: ${rp(lastSpending)})` : ''}`,
    top.length ? `Top: ${top.map(([c, v]) => `${c} ${rp(v)}`).join(' · ')}` : 'No expenses yet this month',
    'Details: /cat',
  ].join('\n');
}

const firstAlias = (row) => String(row[4] || '').split(',')[0].trim().toLowerCase();
const link = (row) => (/^[a-z0-9_]+$/.test(firstAlias(row)) ? `/cat_${firstAlias(row)}` : '');

function catList(today, { transactions, categories }) {
  const list = between(transactions, monthStart(today), today);
  const spentBy = (category) => sum(list.filter((t) => t.category === category));
  const ofType = (type) => categories.filter((r) => r[0] && r[1] === type);

  const expense = ofType('Expense').map((r) => ({ r, spent: spentBy(r[0]) }));
  const used = expense.filter((e) => e.spent).sort((a, b) => b.spent - a.spent);
  const unused = expense.filter((e) => !e.spent);
  const links = (rows) => rows.map((r) => `${link(r)} ${r[0]}`.trim()).join(' · ');
  const uncategorized = spentBy('Uncategorized');

  return [
    `📂 Categories · ${monthName(today)} so far (tap one for details)`,
    '',
    ...(used.length ? used.map((e) => `${link(e.r)} ${e.r[0]} · ${rp(e.spent)}`.trim()) : ['No expenses yet this month']),
    ...(unused.length ? ['', `No spend yet: ${links(unused.map((e) => e.r))}`] : []),
    '',
    `Income: ${links(ofType('Income'))}`,
    `Invest: ${links(ofType('Invest'))}`,
    ...(uncategorized ? ['', `⚠️ Uncategorized: ${rp(uncategorized)} (fix in the sheet)`] : []),
    '',
    'Examples: /cat makan · /cat gojek',
  ].join('\n');
}

function catDetail(query, today, { transactions, categories }) {
  const key = query.trim().toLowerCase();
  const byName = categories.find((r) => String(r[0]).toLowerCase() === key);
  const category = byName ? byName[0] : buildAliasMap(categories)[key]?.category;
  if (!category) return `Unknown category "${query}". Send /cat to see the list.`;

  const mine = transactions.filter((t) => t.category === category);
  const now = between(mine, monthStart(today), today);
  const last = prevMonth(today);
  const lastSamePoint = sum(between(mine, last, `${last.slice(0, 8)}${String(day(today)).padStart(2, '0')}`));
  const total = sum(now);

  const notes = {};
  for (const t of now.filter((x) => x.note)) {
    const n = (notes[t.note.toLowerCase()] ||= { count: 0, amount: 0 });
    n.count++;
    n.amount += t.amount;
  }
  const topNotes = Object.entries(notes).sort((a, b) => b[1].amount - a[1].amount).slice(0, 3);

  return [
    `📂 ${category} · ${monthName(today)} 1–${day(today)}`,
    now.length ? `${rp(total)} · ${now.length}× · avg ${rp(Math.round(total / now.length))}` : 'Nothing this month yet',
    ...(lastSamePoint ? [`Same point in ${monthName(last)}: ${rp(lastSamePoint)} (${pct(total, lastSamePoint)})`] : []),
    ...(topNotes.length ? [`Top notes: ${topNotes.map(([n, v]) => `${n} ${v.count}× ${rp(v.amount)}`).join(' · ')}`] : []),
    ...(mine.length ? ['', 'Recent:', ...mine.slice(-3).reverse().map((t) => `${fmtDay(t.date)} · ${rp(t.amount)}${t.note ? ` · ${t.note}` : ''}`)] : []),
  ].join('\n');
}

function lastText(arg, { transactions }) {
  const n = Math.min(Math.max(parseInt(arg, 10) || 5, 1), 20);
  const list = transactions.slice(-n).reverse(); // sheet order = logging order
  if (!list.length) return 'No entries yet.';
  return [
    `🧾 Last ${list.length} ${list.length === 1 ? 'entry' : 'entries'} (newest first)`,
    ...list.map((t) => `${fmtDay(t.date)} · ${typeTag(t)}${rp(t.amount)} · ${t.category} · ${t.method}${t.note ? ` · ${t.note}` : ''}`),
  ].join('\n');
}
