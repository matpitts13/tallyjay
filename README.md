<img src="build/brand/pigeonslip-icon.svg" alt="Flockton pigeon logo" width="96" height="96">

# Tallyjay

**Website:** https://tallyjay.ravenburst.com · **Download:** [Tallyjay-Portable.exe](https://github.com/matpitts13/tallyjay/releases/latest/download/Tallyjay-Portable.exe) (or the [installer](https://github.com/matpitts13/tallyjay/releases/latest/download/Tallyjay-Setup.exe))

A free Windows expense tracker for small online sellers. It sorts what you spend into the lines of IRS Schedule C and gets it ready for tax time. Part of [Flockton](https://flock-ton.ravenburst.com), free tools for small online sellers.

## Use it

- **Add an expense:** date, amount, who you paid, and a category. Attach the receipt (a PDF or a photo) with **Attach…** or by dropping it on the form. Common seller vendors (USPS, Pirate Ship, Uline, Etsy, Adobe, and so on) are sorted for you as you type.
- **Import a statement:** under **Import a bank or card statement**, choose the CSV you downloaded from your bank or card website. Tallyjay finds the date, description and amount columns (or separate money-out and money-in columns), works out whether spending shows as negative (most banks) or positive (most cards), and adds only money going out. Deposits, card payments and anything already in your list are skipped, so importing the same statement twice is safe.
- **Sort them:** change a category right in the list. Tallyjay sorts the other uncategorized expenses from the same shop too, and remembers the choice for next time. **Need a category** shows what's left.
- **Edit:** click any expense to change it. Press Esc to cancel; Ctrl+N starts a new one.
- **At tax time:** **Export for taxes** makes a folder named *Tallyjay 2026 expenses* with `expenses-2026.csv` (every expense with its category and Schedule C line), `summary-2026.csv` (totals by line) and a `receipts` folder. **Save report PDF** (Ctrl+S) makes a printable summary with every expense.

Categories cover the Schedule C lines most sellers use: Part III cost of goods sold (inventory, materials) and Part II expenses (fees, postage, supplies, advertising, office and software, phone and internet, equipment, car, travel, meals and more). "Personal" keeps a purchase in the list without counting it. Tallyjay helps you keep records; it isn't tax advice.

## Your data

Expenses are saved in `%APPDATA%\Tallyjay\tallyjay-data.json`, receipts in the `receipts` folder beside it, and a dated copy of the list is kept each day in `backups` (the last 30). **Open the data folder** at the bottom of the side panel goes there. To move to a new computer, copy that folder. Nothing is sent anywhere; Tallyjay never connects to your bank.

## Run from source

Needs Node.js 22 or newer.

```
npm install
npm start          # run the app
npm test           # unit tests
npm run smoke      # add, import (test/fixtures), sort, export a report, reload; writes .smoke/
npm run dist       # build the Windows installer and portable .exe into dist/
```

## License

MIT. Font: IBM Plex Sans (SIL Open Font License). Not affiliated with the IRS, Etsy, eBay or TikTok.
