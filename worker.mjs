// Cloudflare Worker: Telegram webhook -> parse -> append to the Google Sheet -> reply.
// Secrets (wrangler secret put): TELEGRAM_TOKEN, WEBHOOK_SECRET, GOOGLE_SA_KEY (service account JSON), SHEET_ID, CHAT_ID.
import parser from './parser.js';

const { parseMessage, buildAliasMap, formatResult } = parser;
const JAKARTA_OFFSET_MS = 7 * 3600 * 1000; // WIB is UTC+7 with no DST
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const HELP = [
  'One entry per line:',
  '35k makan qris nasi padang',
  '+8jt gaji            (income)',
  'inv 2jt saham BBCA   (investment buy)',
  'inv -1.5jt rd        (investment sell)',
  '@kemarin 20k kopi    (backdate; or @25/11)',
  '',
  'Amounts: 25k, 25rb, 1.5jt, 25000, 25.000',
  'Methods: qris, tf, cash (default: qris for expenses, tf for income/invest)',
  'Category aliases live in the categories tab. Edit or delete rows in the sheet.',
].join('\n');

// ponytail: per-isolate cache, so a cold start re-signs the JWT (a few ms CPU). Move it to KV if the 10ms CPU limit ever bites.
let cachedToken = null;

export default {
  async fetch(request, env) {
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

async function reply(msg, env) {
  if (!msg || !msg.text) return null;
  const from = String(msg.chat.id);
  if (!env.CHAT_ID) {
    return msg.text.startsWith('/start') ? `Your chat id is ${from}. Save it with: npx wrangler secret put CHAT_ID` : null;
  }
  if (from !== env.CHAT_ID) return null; // only the owner can write
  if (msg.text.startsWith('/')) return HELP;

  // Workers run in UTC. Shifting by +7h makes the parser's local-time date math land on the Jakarta calendar day.
  const now = new Date(msg.date * 1000 + JAKARTA_OFFSET_MS);
  try {
    const token = await googleToken(env);
    const categories = (await sheets(env, token, 'GET', 'values/categories!A2:E')).values || [];
    const results = parseMessage(msg.text, buildAliasMap(categories), now);
    const ok = results.filter((r) => !r.error);
    if (ok.length) {
      const loggedAt = toSerial(Date.now() + JAKARTA_OFFSET_MS);
      const values = ok.map((r) => [toSerial(r.date.getTime()), r.type, r.amount, r.category, r.method, r.note, 'telegram', loggedAt]);
      // RAW, not USER_ENTERED: a note starting with "=" stays text instead of becoming a formula.
      await sheets(env, token, 'POST', 'values/transactions!A:H:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', { values });
    }
    return results.map((r) => formatResult(r, now)).join('\n');
  } catch (err) {
    console.error(err);
    return `⚠️ Not saved (${err.message}). Please resend.`;
  }
}

/** Epoch ms -> Sheets serial date (days since 1899-12-30); the column's number format renders it. */
function toSerial(ms) {
  return ms / 86400000 + 25569;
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
