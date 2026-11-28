// Cloudflare Worker.
//   POST /               Telegram webhook -> parse -> append to the Google Sheet -> reply.
//   GET  /api/insights   period metrics for the insight routine (Bearer REPORT_TOKEN).
//   POST /api/report     routine's report -> `report` tab + `reports_log` + TLDR to Telegram (Bearer REPORT_TOKEN).
//   POST /api/commands   push COMMANDS to Telegram's "/" menu; run after changing them (Bearer REPORT_TOKEN).
// Secrets (wrangler secret put): TELEGRAM_TOKEN, WEBHOOK_SECRET, GOOGLE_SA_KEY (service account JSON), SHEET_ID, CHAT_ID, REPORT_TOKEN.
import parser from './parser.js';
import { computeInsights, serialToIso } from './insights.mjs';
import { COMMANDS, handleCommand } from './commands.mjs';

const { parseMessage, buildAliasMap, formatResult } = parser;
const JAKARTA_OFFSET_MS = 7 * 3600 * 1000; // WIB is UTC+7 with no DST
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';

// ponytail: per-isolate cache, so a cold start re-signs the JWT (a few ms CPU). Move it to KV if the 10ms CPU limit ever bites.
let cachedToken = null;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return api(request, url, env);
    if (request.method !== 'POST' || request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) {
      return new Response('not found', { status: 404 });
    }
    const msg = (await request.json()).message;
    const text = await reply(msg, env);
    // Replying inside the webhook response saves a second API call. Always 200: a Telegram retry could double-write.
    return text
      ? Response.json({ method: 'sendMessage', chat_id: msg.chat.id, text: text.slice(0, 4096) })
      : new Response('ok');
  },
};

async function api(request, url, env) {
  const auth = request.headers.get('authorization') || '';
  if (!env.REPORT_TOKEN || !constantTimeEqual(auth, `Bearer ${env.REPORT_TOKEN}`)) return new Response('not found', { status: 404 });
  try {
    if (request.method === 'GET' && url.pathname === '/api/insights') return Response.json(await insights(url, env));
    if (request.method === 'POST' && url.pathname === '/api/report') return Response.json(await saveReport(await request.json(), env));
    if (request.method === 'POST' && url.pathname === '/api/commands') return Response.json(await telegram(env, 'setMyCommands', { commands: COMMANDS }));
    return new Response('not found', { status: 404 });
  } catch (err) {
    console.error(err);
    return Response.json({ error: err.message }, { status: err.status || 502 });
  }
}

const KINDS = ['weekly', 'monthly'];
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

async function insights(url, env) {
  const kind = url.searchParams.get('kind');
  if (!KINDS.includes(kind)) throw badRequest('kind must be weekly or monthly');
  const today = url.searchParams.get('today') || new Date(Date.now() + JAKARTA_OFFSET_MS).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw badRequest('today must be YYYY-MM-DD');

  const token = await googleToken(env);
  const ranges = ['transactions!A2:F', 'categories!A2:C', 'reports_log!A2:E'].map((r) => `ranges=${encodeURIComponent(r)}`).join('&');
  const { valueRanges } = await sheets(env, token, 'GET', `values:batchGet?${ranges}&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`);
  const [txRows, catRows, logRows] = valueRanges.map((v) => v.values || []);

  const transactions = toTransactions(txRows);
  const categories = catRows.map(([category, , group]) => ({ category, group }));
  const previousReports = logRows
    .filter((r) => r[1] === kind)
    .slice(-3)
    .map(([createdAt, , period, tldr, report]) => ({ createdAt, period, tldr, report }));
  return { metrics: computeInsights(kind, today, transactions, categories), previousReports };
}

/** Raw transaction rows (UNFORMATTED_VALUE, SERIAL_NUMBER dates) -> objects; half-typed rows are skipped. */
function toTransactions(rows) {
  return rows
    .filter((r) => typeof r[0] === 'number' && typeof r[2] === 'number')
    .map(([date, type, amount, category, method, note]) => ({ date: serialToIso(date), type, amount, category, method: method || '', note: String(note || '') }));
}

async function loadData(env) {
  const token = await googleToken(env);
  const ranges = ['transactions!A2:F', 'categories!A2:E'].map((r) => `ranges=${encodeURIComponent(r)}`).join('&');
  const { valueRanges } = await sheets(env, token, 'GET', `values:batchGet?${ranges}&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`);
  const [txRows, catRows] = valueRanges.map((v) => v.values || []);
  return { transactions: toTransactions(txRows), categories: catRows };
}

async function telegram(env, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await res.json();
  if (!body.ok) throw new Error(`Telegram ${method}: ${body.description}`);
  return body;
}

async function saveReport(body, env) {
  const { kind, period, tldr, report } = body || {};
  if (!KINDS.includes(kind)) throw badRequest('kind must be weekly or monthly');
  for (const [name, value, max] of [['period', period, 100], ['tldr', tldr, 3500], ['report', report, 45000]]) {
    if (typeof value !== 'string' || !value.trim() || value.length > max) throw badRequest(`${name} must be a non-empty string up to ${max} chars`);
  }

  const token = await googleToken(env);
  const createdAt = new Date(Date.now() + JAKARTA_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ');
  // RAW everywhere: markdown lines starting with "-" or "=" must stay text.
  await sheets(env, token, 'POST', 'values/report!A:A:clear', {});
  await sheets(env, token, 'PUT', 'values/report!A1?valueInputOption=RAW', { values: report.split('\n').map((line) => [line]) });
  await sheets(env, token, 'POST', 'values/reports_log!A:E:append?valueInputOption=RAW', { values: [[createdAt, kind, period, tldr, report]] });

  let telegram = true;
  try {
    const text = `${tldr}\n\nFull report: https://docs.google.com/spreadsheets/d/${env.SHEET_ID}/edit (report tab)`;
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.CHAT_ID, text: text.slice(0, 4096) }),
    });
    telegram = res.ok;
  } catch (err) {
    console.error(err);
    telegram = false;
  }
  return { ok: true, telegram };
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function reply(msg, env) {
  if (!msg || !msg.text) return null;
  const from = String(msg.chat.id);
  if (!env.CHAT_ID) {
    return msg.text.startsWith('/start') ? `Your chat id is ${from}. Save it with: npx wrangler secret put CHAT_ID` : null;
  }
  if (from !== env.CHAT_ID) return null; // only the owner can write
  // Workers run in UTC. Shifting by +7h makes the parser's local-time date math land on the Jakarta calendar day.
  const now = new Date(msg.date * 1000 + JAKARTA_OFFSET_MS);
  if (msg.text.startsWith('/')) {
    try {
      return await handleCommand(msg.text, isoLocal(now).slice(0, 10), () => loadData(env));
    } catch (err) {
      console.error(err);
      return `⚠️ Couldn't read the sheet (${err.message}). Try again in a minute.`;
    }
  }
  try {
    const token = await googleToken(env);
    const categories = (await sheets(env, token, 'GET', 'values/categories!A2:E')).values || [];
    const results = parseMessage(msg.text, buildAliasMap(categories), now);
    const ok = results.filter((r) => !r.error);
    if (ok.length) {
      const loggedAt = isoLocal(new Date(Date.now() + JAKARTA_OFFSET_MS)); // "2026-11-27 21:24:00"
      // USER_ENTERED so Sheets stores real dates in its own date format. The leading "'" forces the note to plain text,
      // so a note starting with "=" can never become a formula. Default OVERWRITE fills the pre-formatted empty rows.
      const values = ok.map((r) => [isoLocal(r.date).slice(0, 10), r.type, r.amount, r.category, r.method, r.note && `'${r.note}`, 'telegram', loggedAt]);
      await sheets(env, token, 'POST', 'values/transactions!A:H:append?valueInputOption=USER_ENTERED', { values });
    }
    return results.map((r) => formatResult(r, now)).join('\n');
  } catch (err) {
    console.error(err);
    return `⚠️ Not saved (${err.message}). Please resend.`;
  }
}

/** Date whose UTC fields hold Jakarta wall time -> "YYYY-MM-DD HH:MM:SS". */
function isoLocal(d) {
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

async function sheets(env, token, method, path, body) {
  const res = await fetch(`${SHEETS}/${env.SHEET_ID}/${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Sheets ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

/** Service-account OAuth: sign a JWT with WebCrypto and swap it for a 1h access token. */
async function googleToken(env) {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60000) return cachedToken.value;
  const sa = JSON.parse(env.GOOGLE_SA_KEY);
  const iat = Math.floor(Date.now() / 1000);
  const claims = { iss: sa.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600 };
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify(claims))}`;
  const der = Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${b64url(sig)}` }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`Google auth ${res.status}: ${body.error_description || body.error}`);
  cachedToken = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
  return cachedToken.value;
}

function b64url(input) {
  const bin = typeof input === 'string' ? input : String.fromCharCode(...input); // strings here are ASCII JSON
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
