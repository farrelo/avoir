# avoir

Personal bookkeeping. A Google Sheet is the database and a Telegram bot adds entries. Phase 2 adds a scheduled Claude routine that reads the Sheet and sends insights.

```
Telegram ──webhook──> Cloudflare Worker (worker.mjs) ──Sheets API──> Google Sheet
                              uses parser.js                      built once by setup.js (Apps Script)
```

- `parser.js`: turns message text into entries. Pure functions.
- `worker.mjs`: the webhook. It checks Telegram's secret header, accepts only your chat, appends rows and replies.
- `setup.js`: run once from Apps Script to build the tabs, dropdowns and dashboard. Safe to re-run.
  The `monthly` tab is one live formula (`MONTHLY_FORMULA`): summary rows, then spending, income and invest by category, with an average of the last 3 full months and one column per month, newest first. Don't type in that tab; edit `transactions` or `categories` instead.
- `insights.mjs`: computes weekly and monthly metrics, served at `GET /api/insights`. The Claude routines in `routine-prompt.md` turn the metrics into a report and post it to `POST /api/report`.
- Run `npm test` to test the parser, the metrics and the Worker handler (with fetch stubbed).

## Logging

```
35k makan qris nasi padang     Expense, Food & Drink, QRIS, note "makan nasi padang"
+8jt gaji                       Income, Salary
inv 2jt saham BBCA              Invest (buy), Stocks
inv -1.5jt reksadana            Invest (sell), Mutual funds
@kemarin 20k kopi               backdated to yesterday (or @25/11)
```

- Send one entry per line. A message can hold several lines. Words can come in any order: `gaji 16jt` and `16jt gaji` both work. Numbers under 100 stay in the note, so `makan 2 orang 50k` logs 50k.
- Amounts: `25k`, `25rb`, `1.5jt`, `25000`, `25.000`.
- Methods: `qris`, `tf`, `cash`. Default is QRIS for expenses and transfer for income and investments.
- The category comes from the aliases column of the `categories` tab. The type is inferred from the category, so `8jt gaji` is logged as income.
- The note keeps everything you typed except the amount, the method and `@date`. A generic category word is also dropped when other words remain: `food mcd` gets the note `mcd`. Generic means a word from the category name, or the first alias in the category's row. Specific aliases stay (`gofood mcd`, `kopi kenangan`), and so does a lone word (`krl 3000` gets `krl`).
- A line with no alias match is saved as `Uncategorized`.

Edit or delete rows directly in the sheet.

Commands: `/today`, `/month`, `/cat` (lists categories; `/cat makan` shows details), `/last [n]`, `/help`. After changing `COMMANDS` in `commands.mjs`, deploy, then call `POST /api/commands` to refresh the "/" menu.

| type | meaning |
|---|---|
| Expense | consumption |
| Income | salary, bonus, dividends, coupons, interest |
| Invest | money moved into assets: a buy is positive, a sell is negative. Not counted as spending. |

## Deploy

Use your personal Google and Cloudflare accounts.

**1. Sheet**

```sh
npx clasp login
npx clasp create --type sheets --title avoir --rootDir .
git checkout appsscript.json && rm -f Code.js   # clasp create overwrites the manifest
npx clasp push
npx clasp open-script                                 # run `setup` once, accept permissions
```

**2. Google service account**

1. In Google Cloud Console, create a project and enable the Google Sheets API.
2. Create a service account and add a JSON key. Keep the downloaded file outside this repo.
3. Share the Sheet with the service account's `client_email` as Editor.

**3. Worker**

```sh
npx wrangler login
npx wrangler deploy                                         # prints https://avoir-bot.<you>.workers.dev
npx wrangler secret put TELEGRAM_TOKEN                      # from BotFather
npx wrangler secret put WEBHOOK_SECRET                      # any random string, e.g. `openssl rand -hex 32`
npx wrangler secret put SHEET_ID                            # from the Sheet URL: /d/<SHEET_ID>/edit
npx wrangler secret put GOOGLE_SA_KEY < path/to/key.json
```

**4. Webhook**

```sh
read -s TOKEN; read -s SECRET
curl -s "https://api.telegram.org/bot$TOKEN/setWebhook" \
  -d url=https://avoir-bot.<you>.workers.dev -d secret_token=$SECRET -d 'allowed_updates=["message"]'
```

**5. Lock the bot to you**

1. Send `/start` to the bot. It replies with your chat id.
2. Run `npx wrangler secret put CHAT_ID` with that id.
