// Runs the Worker's fetch handler against a stubbed fetch. TZ=UTC mirrors the Workers runtime.
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import setup from './setup.js';

const keys = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true,
  ['sign', 'verify']
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64');
const env = {
  WEBHOOK_SECRET: 's3cret',
  REPORT_TOKEN: 'rep0rt',
  TELEGRAM_TOKEN: 'tg',
  CHAT_ID: '42',
  SHEET_ID: 'sheet-id',
  GOOGLE_SA_KEY: JSON.stringify({ client_email: 'bot@p.iam.gserviceaccount.com', private_key: `-----BEGIN PRIVATE KEY-----\n${pkcs8}\n-----END PRIVATE KEY-----\n` }),
};

let calls = [];
let failSheets = false;
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), init });
  if (String(url).startsWith('https://oauth2.googleapis.com')) return Response.json({ access_token: 'tok', expires_in: 3600 });
  if (failSheets) return new Response('boom', { status: 500 });
  if (String(url).startsWith('https://api.telegram.org')) return Response.json({ ok: true });
  if (String(url).includes('values:batchGet')) {
    return Response.json({
      valueRanges: [
        { values: [[46353, 'Expense', 22000, 'Food & Drink', 'QRIS', 'gofood'], [46353, 'Income', 16000000, 'Salary', 'Bank transfer', 'gaji'], ['', 'Expense']] },
        { values: setup.SEED_CATEGORIES },
        { values: [['2026-11-23 08:00:00', 'weekly', '2026-11-16..2026-11-22', 'old tldr', 'old report'], ['2026-11-01 08:00:00', 'monthly', 'Oct', 'm', 'r']] },
      ],
    });
  }
  if (init.method === 'GET') return Response.json({ values: setup.SEED_CATEGORIES });
  return Response.json({});
};

const WIB_10AM_27_NOV = Date.UTC(2026, 10, 27, 3, 0) / 1000;
const send = (text, { chatId = 42, date = WIB_10AM_27_NOV, secret = 's3cret' } = {}) =>
  worker.fetch(
    new Request('https://bot.example/', {
      method: 'POST',
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: JSON.stringify({ update_id: 1, message: { chat: { id: chatId }, date, text } }),
    }),
    env
  );
const appended = () => JSON.parse(calls.find((c) => c.url.includes(':append')).init.body).values;

test('rejects requests without the webhook secret', async () => {
  calls = [];
  assert.equal((await send('35k makan', { secret: 'wrong' })).status, 404);
  assert.equal(calls.length, 0);
});

test('ignores other chats', async () => {
  calls = [];
  const res = await send('35k makan', { chatId: 999 });
  assert.equal(await res.text(), 'ok');
  assert.equal(calls.length, 0);
});

test('owner message: signs a valid JWT, appends rows with real dates, replies', async () => {
  calls = [];
  const res = await send('35k makan qris nasi padang\n+8jt gaji\nbad');
  const body = await res.json();
  assert.equal(body.method, 'sendMessage');
  assert.equal(body.chat_id, 42);
  assert.match(body.text, /^✅ Expense · 35\.000 · Food & Drink · QRIS · makan nasi padang\n✅ Income · 8\.000\.000 · Salary · Bank transfer · gaji\n❌ "bad"/);

  const assertion = new URLSearchParams(calls[0].init.body.toString()).get('assertion');
  const [h, p, s] = assertion.split('.');
  const fromB64url = (x) => Buffer.from(x.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  assert.ok(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', keys.publicKey, fromB64url(s), new TextEncoder().encode(`${h}.${p}`)));
  assert.equal(JSON.parse(fromB64url(p)).iss, 'bot@p.iam.gserviceaccount.com');

  const append = calls.find((c) => c.url.includes(':append'));
  assert.match(append.url, /sheet-id\/values\/transactions!A:H:append\?valueInputOption=USER_ENTERED$/);
  assert.equal(append.init.headers.authorization, 'Bearer tok');
  const rows = appended();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].slice(0, 7), ['2026-11-27', 'Expense', 35000, 'Food & Drink', 'QRIS', "'makan nasi padang", 'telegram']);
  assert.match(rows[0][7], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
});

test('date follows Jakarta, not UTC: 18:30 UTC on 27 Nov is 28 Nov WIB', async () => {
  calls = [];
  await send('20k kopi', { date: Date.UTC(2026, 10, 27, 18, 30) / 1000 });
  assert.equal(appended()[0][0], '2026-11-28');
  assert.equal(calls.filter((c) => c.url.startsWith('https://oauth2')).length, 0); // token cached from previous test
});

test('a note that looks like a formula is stored as text', async () => {
  calls = [];
  await send('35k =IMPORTXML("http://x") makan');
  assert.equal(appended()[0][5], `'=IMPORTXML("http://x") makan`);
});

test('Sheets failure tells the user it was not saved', async () => {
  calls = [];
  failSheets = true;
  const body = await (await send('35k makan')).json();
  failSheets = false;
  assert.match(body.text, /Not saved \(Sheets 500/);
});

test('before CHAT_ID is set, /start reveals the chat id and nothing is written', async () => {
  calls = [];
  const res = await worker.fetch(
    new Request('https://bot.example/', {
      method: 'POST',
      headers: { 'X-Telegram-Bot-Api-Secret-Token': 's3cret' },
      body: JSON.stringify({ message: { chat: { id: 7 }, date: WIB_10AM_27_NOV, text: '/start' } }),
    }),
    { ...env, CHAT_ID: undefined }
  );
  assert.match((await res.json()).text, /Your chat id is 7/);
  assert.equal(calls.length, 0);
});

const apiCall = (path, { method = 'GET', token = 'rep0rt', body } = {}) =>
  worker.fetch(new Request(`https://bot.example${path}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body) }), env);

test('api rejects a missing or wrong bearer token', async () => {
  calls = [];
  assert.equal((await apiCall('/api/insights?kind=weekly', { token: null })).status, 404);
  assert.equal((await apiCall('/api/insights?kind=weekly', { token: 'rep0rT' })).status, 404);
  assert.equal(calls.length, 0);
});

test('GET /api/insights returns metrics for the last full period plus previous reports of that kind', async () => {
  calls = [];
  const res = await apiCall('/api/insights?kind=weekly&today=2026-11-30');
  assert.equal(res.status, 200);
  const { metrics, previousReports } = await res.json();
  assert.deepEqual(metrics.period, { start: '2026-11-23', end: '2026-11-29', days: 7 });
  assert.equal(metrics.totals.spending, 22000);
  assert.equal(metrics.totals.income, 16000000);
  assert.equal(metrics.byCategory[0].group, 'Wants');
  assert.deepEqual(previousReports.map((r) => r.tldr), ['old tldr']);
  assert.match(calls.at(-1).url, /valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER/);
});

test('GET /api/insights validates kind', async () => {
  assert.equal((await apiCall('/api/insights?kind=daily')).status, 400);
});

test('POST /api/report writes the report tab, logs it, and sends the TLDR', async () => {
  calls = [];
  const body = { kind: 'weekly', period: '2026-11-23..2026-11-29', tldr: 'Week 48: spent 22k', report: '# Weekly\n- = not a formula' };
  const res = await apiCall('/api/report', { method: 'POST', body });
  assert.deepEqual(await res.json(), { ok: true, telegram: true });
  const put = calls.find((c) => c.init.method === 'PUT');
  assert.match(put.url, /values\/report!A1\?valueInputOption=RAW$/);
  assert.deepEqual(JSON.parse(put.init.body).values, [['# Weekly'], ['- = not a formula']]);
  const log = calls.find((c) => c.url.includes('reports_log!A:E:append'));
  assert.deepEqual(JSON.parse(log.init.body).values[0].slice(1), ['weekly', '2026-11-23..2026-11-29', 'Week 48: spent 22k', body.report]);
  const tg = calls.find((c) => c.url.startsWith('https://api.telegram.org/bottg/sendMessage'));
  assert.equal(JSON.parse(tg.init.body).chat_id, '42');
  assert.match(JSON.parse(tg.init.body).text, /^Week 48: spent 22k\n\nFull report: https:\/\/docs.google.com\/spreadsheets\/d\/sheet-id/);
});

test('POST /api/report rejects bad input before touching the sheet', async () => {
  calls = [];
  assert.equal((await apiCall('/api/report', { method: 'POST', body: { kind: 'weekly', period: 'x', tldr: '', report: 'r' } })).status, 400);
  assert.equal(calls.length, 0);
});

test('owner commands read the sheet once and reply with the command output', async () => {
  calls = [];
  const body = await (await send('/cat')).json();
  assert.match(body.text, /^📂 Categories · Nov so far/);
  assert.match(body.text, /\/cat_makan Food & Drink · Rp 22\.000/);
  assert.equal(calls.filter((c) => c.url.includes('values:batchGet')).length, 1);
  assert.equal(calls.filter((c) => c.url.includes(':append')).length, 0);
});

test('POST /api/commands pushes the command menu to Telegram', async () => {
  calls = [];
  const res = await apiCall('/api/commands', { method: 'POST' });
  assert.equal(res.status, 200);
  const tg = calls.find((c) => c.url === 'https://api.telegram.org/bottg/setMyCommands');
  assert.deepEqual(JSON.parse(tg.init.body).commands.map((c) => c.command), ['today', 'month', 'cat', 'last', 'help']);
});
