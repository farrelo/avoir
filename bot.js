// Telegram bot: polls for new messages every minute, appends parsed entries to `transactions`.
// Script properties: TELEGRAM_TOKEN (from BotFather), CHAT_ID (your chat; the bot tells you on /start), OFFSET (managed).
// ponytail: polling via a 1-minute trigger means replies lag up to ~60s; switch to a webhook if that ever matters.

const HELP = [
  'One entry per line:',
  '35k makan qris nasi padang',
  '+8jt gaji            (income)',
  'inv 2jt saham BBCA   (investment buy)',
  'inv -1.5jt rd        (investment sell)',
  '@kemarin 20k kopi    (backdate; or @25/11)',
  '',
  'Amounts: 25k, 25rb, 1.5jt, 25000, 25.000',
  'Methods: qris, tf, cash (default: cash for expenses, tf for income/invest)',
  'Category aliases live in the categories tab. Edit or delete rows in the sheet.',
].join('\n');

function poll() {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty('TELEGRAM_TOKEN');
  if (!token) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const chatId = props.getProperty('CHAT_ID');
    const offset = Number(props.getProperty('OFFSET') || 0);
    const updates = tg_(token, 'getUpdates', { offset, timeout: 0, allowed_updates: ['message'] });
    for (const update of updates) {
      let reply;
      try {
        reply = handleMessage_(chatId, update.message);
      } catch (err) {
        console.error(err);
        reply = `⚠️ Not saved (${err.message}). Please resend.`;
      }
      // Acknowledge only after the rows are written; a crash in between re-delivers rather than loses.
      props.setProperty('OFFSET', String(update.update_id + 1));
      if (reply) {
        try {
          tg_(token, 'sendMessage', { chat_id: update.message.chat.id, text: reply.slice(0, 4096) });
        } catch (err) {
          console.error(err);
        }
      }
    }
  } finally {
    lock.releaseLock();
  }
}

function handleMessage_(chatId, msg) {
  if (!msg || !msg.text) return null;
  const from = String(msg.chat.id);
  if (!chatId) {
    return msg.text.startsWith('/start') ? `Your chat id is ${from}. Save it as CHAT_ID in Script properties.` : null;
  }
  if (from !== chatId) return null; // only the owner can write
  if (msg.text.startsWith('/')) return HELP;

  const now = new Date(msg.date * 1000); // sent time, not poll time: 23:59 stays on the right day
  const results = parseMessage(msg.text, loadAliases_(), now);
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('transactions');
  const loggedAt = new Date();
  for (const r of results) {
    if (!r.error) sheet.appendRow([r.date, r.type, r.amount, r.category, r.method, r.note, 'telegram', loggedAt]);
  }
  return results.map((r) => formatResult(r, now)).join('\n');
}

function loadAliases_() {
  const rows = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('categories').getDataRange().getValues();
  return buildAliasMap(rows.slice(1));
}

function tg_(token, method, payload) {
  const res = UrlFetchApp.fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  const body = JSON.parse(res.getContentText());
  if (!body.ok) throw new Error(`Telegram ${method} failed: ${body.description}`);
  return body.result;
}
