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
  assert.match(body.text, /^✅ Expense · 35\.000 · Food & Drink · QRIS · nasi padang\n✅ Income · 8\.000\.000 · Salary · Bank transfer\n❌ "bad"/);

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
  assert.deepEqual(rows[0].slice(0, 7), ['2026-11-27', 'Expense', 35000, 'Food & Drink', 'QRIS', "'nasi padang", 'telegram']);
  assert.equal(rows[1][5], ''); // no note -> empty cell, not a lone apostrophe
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
  await send('35k makan =IMPORTXML("http://x")');
  assert.equal(appended()[0][5], `'=IMPORTXML("http://x")`);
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
