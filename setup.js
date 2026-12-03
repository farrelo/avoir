// One-off Apps Script: builds the spreadsheet's tabs, headers, dropdowns and dashboard formulas.
// Safe to re-run: it never touches existing transactions and seeds categories only when the tab is empty.

const TYPES = ['Expense', 'Income', 'Invest'];
const GROUPS = ['Needs', 'Wants', 'Savings'];
const METHOD_NAMES = ['QRIS', 'Bank transfer', 'Cash']; // must match parser.js METHODS values (tested)
const TX_HEADERS = ['date', 'type', 'amount', 'category', 'method', 'note', 'source', 'logged_at'];
const CATEGORY_HEADERS = ['category', 'type', 'group', 'monthly_budget', 'aliases'];
const REPORTS_LOG_HEADERS = ['created_at', 'kind', 'period', 'tldr', 'report'];

// [category, type, group, monthly_budget (blank until month 3), aliases]
const SEED_CATEGORIES = [
  ['Food & Drink', 'Expense', 'Wants', '', 'makan, food, kopi, coffee, jajan, minum, gofood, grabfood, shopeefood'],
  ['Groceries', 'Expense', 'Needs', '', 'groceries, grocery, sayur, indomaret, alfamart, supermarket'],
  ['Transport', 'Expense', 'Needs', '', 'transport, grab, gojek, ojol, bensin, fuel, tol, toll, parkir, krl, mrt, taxi'],
  ['Bills', 'Expense', 'Needs', '', 'bills, tagihan, listrik, pln, internet, wifi, pulsa, pdam, bpjs'],
  ['Housing', 'Expense', 'Needs', '', 'housing, kos, kost, sewa, rent'],
  ['Health', 'Expense', 'Needs', '', 'health, obat, dokter, klinik, apotek'],
  ['Education', 'Expense', 'Needs', '', 'education, kursus, course, buku, book'],
  ['Admin fees', 'Expense', 'Needs', '', 'admin, fee, biaya'],
  ['Zakat & Donation', 'Expense', 'Needs', '', 'zakat, donasi, donation, sedekah, infaq'],
  ['Shopping', 'Expense', 'Wants', '', 'shopping, belanja, baju, tokped, shopee'],
  ['Entertainment', 'Expense', 'Wants', '', 'hiburan, fun, nonton, movie, game, liburan, travel'],
  ['Subscriptions', 'Expense', 'Wants', '', 'langganan, subs, netflix, spotify, youtube'],
  ['Family & Social', 'Expense', 'Wants', '', 'family, keluarga, ortu, kondangan, kado, gift'],
  ['Other', 'Expense', 'Wants', '', 'other, lain, misc'],
  ['Salary', 'Income', '', '', 'gaji, salary'],
  ['Bonus', 'Income', '', '', 'bonus, thr'],
  ['Side income', 'Income', '', '', 'side, sampingan, freelance'],
  ['Investment income', 'Income', '', '', 'dividen, dividend, kupon, coupon, bunga, interest'],
  ['Other income', 'Income', '', '', 'income, refund'],
  ['Stocks', 'Invest', 'Savings', '', 'saham, stock, stocks'],
  ['Bonds', 'Invest', 'Savings', '', 'obligasi, bond, sbn, ori, sr, sbr, st'],
  ['Mutual funds', 'Invest', 'Savings', '', 'reksadana, rd, rdpu, mf'],
  ['Gold', 'Invest', 'Savings', '', 'emas, gold, antam'],
  ['Time deposit', 'Invest', 'Savings', '', 'deposito, deposit'],
  ['Crypto', 'Invest', 'Savings', '', 'crypto, kripto, btc'],
  ['Other investment', 'Invest', 'Savings', '', 'invest, investasi'],
  ['Uncategorized', '', '', '', ''],
];

// The whole `monthly` tab is this one formula, so it updates live and follows renamed or new categories.
// Layout: label | average of the last 3 full months | months, newest first. Rows 2-8 are fixed (formats below rely on it).
const MONTHLY_FORMULA = `=ARRAYFORMULA(LET(
  tDate, transactions!A2:A, tType, transactions!B2:B, tAmt, transactions!C2:C, tCat, transactions!D2:D,
  catName, categories!A2:A, catType, categories!B2:B,
  tGroup, IFNA(VLOOKUP(tCat, {categories!A2:A, categories!C2:C}, 2, FALSE), ""),
  thisMonth, EOMONTH(TODAY(), -1) + 1,
  monthCount, IF(COUNT(tDate), DATEDIF(EOMONTH(MIN(tDate), -1) + 1, thisMonth, "M") + 1, 1),
  months, EDATE(thisMonth, -SEQUENCE(1, monthCount, 0)),
  avgSpan, MIN(3, monthCount - 1),
  total, LAMBDA(mask, from, upto, SUMPRODUCT(mask * (tDate >= from) * (tDate < upto) * tAmt)),
  line, LAMBDA(mask, HSTACK(
    IF(avgSpan, total(mask, EDATE(thisMonth, -avgSpan), thisMonth) / avgSpan, ""),
    MAP(months, LAMBDA(m, total(mask, m, EDATE(m, 1)))))),
  section, LAMBDA(title, names, REDUCE(title, names, LAMBDA(rows, name, VSTACK(rows, HSTACK(name, line(tCat = name)))))),
  expenseNames, FILTER(catName, catType = "Expense"),
  income, line(tType = "Income"),
  spend, line(tType = "Expense"),
  saved, IFERROR(income - spend, ""),
  IFNA(VSTACK(
    HSTACK("Newest first (this month is partial)", IF(avgSpan, "Avg of last " & avgSpan & " full mo", "Avg (from next month)"), months),
    HSTACK("Income", income),
    HSTACK("Spending", spend),
    HSTACK("   Needs", line((tType = "Expense") * (tGroup = "Needs"))),
    HSTACK("   Wants", line((tType = "Expense") * (tGroup = "Wants"))),
    HSTACK("Invested (net)", line(tType = "Invest")),
    HSTACK("Saved (income - spending)", saved),
    HSTACK("Savings rate", IFERROR(saved / income, "")),
    "",
    section("Spending by category", expenseNames),
    HSTACK("Uncategorized", line((tType = "Expense") * ISNA(MATCH(tCat, expenseNames, 0)))),
    "",
    section("Income by category", FILTER(catName, catType = "Income")),
    "",
    section("Invested by category", FILTER(catName, catType = "Invest"))
  ), "")
))`;

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.setSpreadsheetLocale('en_US'); // formulas below use en_US syntax
  ss.setSpreadsheetTimeZone('Asia/Jakarta');

  const tx = ensureSheet_(ss, 'transactions', TX_HEADERS);
  const cat = ensureSheet_(ss, 'categories', CATEGORY_HEADERS);
  if (cat.getLastRow() < 2) cat.getRange(2, 1, SEED_CATEGORIES.length, CATEGORY_HEADERS.length).setValues(SEED_CATEGORIES);
  const dash = ensureSheet_(ss, 'dashboard', null);
  buildDashboard_(dash);
  const monthly = ensureSheet_(ss, 'monthly', null);
  buildMonthly_(monthly);
  const report = ensureSheet_(ss, 'report', null); // rewritten by the insight routine
  if (report.getLastRow() === 0) report.getRange('A1').setValue('No report yet. The first weekly report arrives Monday 08:00 WIB.');
  report.setColumnWidth(1, 900);
  const log = ensureSheet_(ss, 'reports_log', REPORTS_LOG_HEADERS);
  log.getRange('D:E').setWrap(false);

  const rule = () => SpreadsheetApp.newDataValidation().setAllowInvalid(false);
  tx.getRange('A2:A').setDataValidation(rule().requireDate().build()).setNumberFormat('yyyy-mm-dd');
  tx.getRange('B2:B').setDataValidation(rule().requireValueInList(TYPES).build());
  tx.getRange('C2:C').setDataValidation(rule().requireFormulaSatisfied('=ISNUMBER(C2)').build()).setNumberFormat('#,##0');
  tx.getRange('D2:D').setDataValidation(rule().requireValueInRange(cat.getRange('A2:A')).build());
  tx.getRange('E2:E').setDataValidation(rule().requireValueInList(METHOD_NAMES).build());
  tx.getRange('H2:H').setNumberFormat('yyyy-mm-dd hh:mm');
  cat.getRange('B2:B').setDataValidation(rule().requireValueInList(TYPES).build());
  cat.getRange('C2:C').setDataValidation(rule().requireValueInList(GROUPS).build());
  cat.getRange('D2:D').setNumberFormat('#,##0');

  [dash, monthly, report, tx, cat, log].forEach((sheet, i) => {
    ss.setActiveSheet(sheet);
    ss.moveActiveSheet(i + 1);
  });
  const blank = ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0) ss.deleteSheet(blank);
}

function ensureSheet_(ss, name, headers) {
  const sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  if (headers) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function buildDashboard_(sheet) {
  sheet.clear();
  const sum = (type) =>
    `=SUMIFS(transactions!C:C,transactions!B:B,"${type}",transactions!A:A,">="&B1,transactions!A:A,"<="&B2)`;
  sheet.getRange(1, 1, 10, 2).setValues([
    ['Month (type any date to view another)', '=DATE(YEAR(TODAY()),MONTH(TODAY()),1)'],
    ['Month end', '=EOMONTH(B1,0)'],
    ['', ''],
    ['Income', sum('Income')],
    ['Spending', sum('Expense')],
    ['Net invested', sum('Invest')],
    ['Savings (income - spending)', '=B4-B5'],
    ['Savings rate', '=IF(B4,B7/B4,"")'],
    ['Investment rate', '=IF(B4,B6/B4,"")'],
    ['Idle cash (savings - invested)', '=B7-B6'],
  ]);

  const period = `A >= date '"&TEXT(B1,"yyyy-mm-dd")&"' and A <= date '"&TEXT(B2,"yyyy-mm-dd")&"'`;
  sheet.getRange('D1:H1').setValues([['Spending by category', '', '', '', 'Spending by method']]);
  sheet.getRange('D2').setFormula(
    `=IFERROR(QUERY(transactions!A2:F,"select D, sum(C), count(C) where B = 'Expense' and ${period} group by D order by sum(C) desc label D 'Category', sum(C) 'Spent', count(C) 'Txns'",0),"No expenses yet")`
  );
  sheet.getRange('H2').setFormula(
    `=IFERROR(QUERY(transactions!A2:F,"select E, sum(C) where B = 'Expense' and ${period} group by E order by sum(C) desc label E 'Method', sum(C) 'Spent'",0),"-")`
  );

  sheet.getRange('A1:H1').setFontWeight('bold');
  sheet.getRange('B1').setNumberFormat('mmmm yyyy');
  sheet.getRange('B2').setNumberFormat('d mmm yyyy');
  sheet.getRange('B4:B10').setNumberFormat('#,##0');
  sheet.getRange('B8:B9').setNumberFormat('0.0%');
  sheet.getRange('E:E').setNumberFormat('#,##0');
  sheet.getRange('I:I').setNumberFormat('#,##0');
  sheet.autoResizeColumn(1);
}

function buildMonthly_(sheet) {
  sheet.clear();
  sheet.clearConditionalFormatRules();
  if (sheet.getMaxColumns() < 62) sheet.insertColumnsAfter(sheet.getMaxColumns(), 62 - sheet.getMaxColumns()); // 5 years of months
  sheet.getRange('A1').setFormula(MONTHLY_FORMULA);

  const all = sheet.getRange(1, 1, sheet.getMaxRows(), sheet.getMaxColumns());
  all.setNumberFormat('#,##0;-#,##0;"-"'); // zero shows as "-" so real spending stands out
  sheet.getRange('1:1').setNumberFormat('mmm yyyy').setFontWeight('bold');
  sheet.getRange('8:8').setNumberFormat('0%;-0%;"-"');
  sheet.getRange('B:B').setBackground('#f3f3f3').setFontStyle('italic');
  sheet.setFrozenRows(1);
  sheet.setFrozenColumns(1);
  sheet.setColumnWidth(1, 230);
  // Section titles ("Spending by category", ...) have a label but no numbers.
  sheet.setConditionalFormatRules([
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=AND($A1<>"",$C1="")').setBold(true).setRanges([all]).build(),
  ]);
  sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET).forEach((p) => p.remove());
  sheet.protect().setDescription('Generated by one formula in A1; edit transactions instead').setWarningOnly(true);
}

if (typeof module !== 'undefined') {
  module.exports = { TYPES, METHOD_NAMES, SEED_CATEGORIES, MONTHLY_FORMULA };
}
