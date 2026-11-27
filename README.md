# avoir

Personal bookkeeping: a Google Sheet as the database, with a Telegram bot for adding entries. A scheduled Claude routine for insights comes in phase 2.

- `parser.js`: turns Telegram text into rows. Pure functions, tested with `node --test`.
- `bot.js`: polls Telegram every minute and appends rows to `transactions`.
- `setup.js`: builds the tabs, dropdowns, dashboard and trigger. Safe to re-run.

## Logging (Telegram)

```
35k makan qris nasi padang     Expense, Food & Drink, QRIS, note "nasi padang"
+8jt gaji                       Income, Salary
inv 2jt saham BBCA              Invest (buy), Stocks
inv -1.5jt reksadana            Invest (sell), Mutual funds
@kemarin 20k kopi               backdated to yesterday (or @25/11)
```

- Send one entry per line. A message can hold several lines.
- Amounts: `25k`, `25rb`, `1.5jt`, `25000`, `25.000`.
- Methods: `qris`, `tf`, `cash`. Default is QRIS for expenses and transfer for income and investments.
- The category comes from the aliases column of the `categories` tab. The type is inferred from the category, so `8jt gaji` is logged as income.
- A line with no alias match is saved as `Uncategorized`.

Edit or delete rows directly in the sheet.

## Types

| type | meaning |
|---|---|
| Expense | consumption |
| Income | salary, bonus, dividends, coupons, interest |
| Invest | money moved into assets: a buy is positive, a sell is negative. Not counted as spending. |

## Deploy

```sh
npx @google/clasp@3.4.1 login                                    # once, personal Google account
npx @google/clasp@3.4.1 create --type sheets --title avoir --rootDir .   # once, creates Sheet + bound script
npx @google/clasp@3.4.1 push                                     # after every code change
```

Then, in the script editor (`npx @google/clasp@3.4.1 open-script`):

1. Go to Project Settings, then Script properties. Add `TELEGRAM_TOKEN` (from BotFather).
2. Run `setup` and accept the permissions.
3. Send `/start` to the bot. It replies with your chat id. Add it as the `CHAT_ID` script property.
