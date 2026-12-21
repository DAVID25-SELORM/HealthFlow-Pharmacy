# Import with blank price, expiry or quantity - impact note (2026-12-21)

## What changes
- The Excel stock import accepts a row whose price, expiry date or quantity is blank. The import window warns beforehand ("N row(s) are missing a price, expiry date or quantity"). Previously such rows were refused.
- A new medicine from such a row is stored with price 0, quantity 0 and the placeholder expiry 2099-12-31 (shown as "Not set"). An existing medicine (same name, batch, branch) keeps the value the blank cell left out (INVENTORY-002 extended to these three fields).
- A medicine with no selling price cannot be added at the till (SALES-003). It shows "Price missing" in Inventory.
- Inventory gets "Export incomplete items (N)": a spreadsheet of stock with no price or no expiry date, in the import layout, to fill in and import again. Editing a medicine in Inventory also works.

## What does not change
- Anything typed is still checked: a price or quantity that is not a number, a negative number, or a date not written YYYY-MM-DD is still refused. A missing name is still refused.
- Rows with every value present import exactly as before.
- Expired-medicine blocking (SALES-002), NHIS catalogue pricing and NHIS-only till rules.

## Where it lives
- Server: `tier-access` `bulk_import_drugs` and `_shared/drugInventory.ts` (`NOT_SET_EXPIRY_DATE`, `price`, `expiry_date`, `quantity` treated as optional on update). No database change.
- Website: `drugImportService.js`, `incompleteStock.js`, Inventory and Sales screens.

## Risk and limits
- The till block is on the screen only. The database and the offline server do not refuse a no-price sale yet.
- A placeholder expiry never counts as expired or expiring, so these medicines will not appear in expiry alerts until a real date is entered. They are listed by "Export incomplete items" and show "Not set".
- Blank quantity imports as 0 stock for a new medicine.

## Rollback
Revert the pull request and redeploy `tier-access` from main. Medicines already imported keep their stored values; there is no migration to undo.

## Rule
INVENTORY-003 and SALES-003 in docs/production-business-rules.md.
