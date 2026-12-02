# easy.perp prototype

Direction B (retro editorial), with dark and light modes. Everything is simulated demo data.

## Files
- `tokens.css`: design tokens (color for light and dark, type, spacing, radii, borders, motion).
- `model.js`: shared, deterministic trade math (sizing, costs, funding, forced close, practice outcomes, receipts). Desktop, phone and practice all read the same numbers from here.
- `app.css`: components. The layout switches on the app's own width (container queries), so the phone layout also works inside the in-app phone preview.
- `app.js`: screens and interactions.
- `capture.ps1`: regenerates `screenshots/` using headless Edge. It needs a local server: `python -m http.server 8737 --directory prototype`.
- `_dev.html`: local wrapper with a doctype, used only for testing. Not published.

Add `#shot=` states to the URL to open a screen directly, for example `#shot=drawn`, `#shot=pos`, `#shot=receipt`, `#shot=pracdone`, `#shot=onb2`, `#shot=phone,drawn,sheet` or `#shot=light,drawn`.

## Tested (scripted in the browser)
- Drawing as a guest builds a trade. The dip conflict shows on the chart with two fixes, and choosing a fix recalculates the trade.
- Undo, Clear and switching markets (SOL, ETH, BTC).
- Quick pick (Up / Down + confidence), then "Draw instead" to go back.
- Onboarding: sign in, wallet, $500 demo funds, $25 budget, then on to confirm.
- Confirm: a double click debits the balance once. The order moves through funds, submit, fill, open.
- A forced failure refunds the full collateral, and Retry then opens the trade.
- The live position ticks and funding settles. Closing shows Exit submitted, then the receipt.
- Receipt: price result − fees − funding equals the net result exactly. Collateral + net goes back to the trading balance.
- Practice replay A: as drawn −$47 (the tight exit hits during the dip), wider exit +$84, wait for the dip +$136. The streak only counts in practice.
- Dark and light toggle (saved per browser). Layouts checked at 1440, 390 and 360.

## Limitations
- Move mode only turns drawing off. Panning and zooming the chart aren't built yet.
- Prices, funding, fills and analysis are simulated. Venue and settlement chain are placeholders in Account.
- Wallet export, real withdrawals and Google sign-in are simulated.
- The ETH practice scenario's lesson text is generic.
