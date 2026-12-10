# easy.perp: Long Tail demo (3 minutes)

Track: Trading & Financial Markets. Judges score usefulness, CoinGecko data at work, execution, Solana integration,
and design and demo, through this track's question: **are the numbers right, and is the risk handled?** Every scene
below answers that question.

Record the live app, not slides. Screen at 1600×900, dark mode, tour already dismissed. Speak at a calm pace; each
part has a target length and the total is about 2:50, leaving 10 seconds of slack.

Before recording:
- CoinGecko key set (`COINGECKO_API_KEY`) and the app deployed with it, so the chart credit and the funding check show.
- Signed in on the test network with test USDC, venue set to Jupiter (Phoenix is not on the test network).
- Check that `/api/candles/SOL` answers `"source":"coingecko"` and `/api/funding/SOL` lists at least three exchanges.

---

## 1 · The problem (0:00–0:15)

**Screen:** the Trade screen, empty chart, the "Draw where SOL goes next" panel.

> Perpetual futures are crypto’s biggest market, and the hardest to read. Leverage, collateral, stop-loss, forced
> close, funding: eight decisions before one trade. easy.perp replaces all of that with one line.

## 2 · Draw a trade (0:15–0:50)

**Screen:** draw a line from Now: a small dip, then up to a target. Let the panel fill in.

> I think SOL dips a little, then climbs. So I draw exactly that.
>
> The end of my line is the target and the time. The dip I drew becomes an entry at that low, and the exit goes
> below it. The position is sized from what I’m willing to lose: $13 at the exit. Leverage only changes how much
> collateral I put up. It never changes that number.

**Point at:** Win at target / Lose at exit, the forced-close line on the chart, "about $0.38 in fees and borrow".

## 3 · The data behind the chart (0:50–1:15)

**Screen:** zoom on the "Data by CoinGecko" credit under the chart, then switch candle size 15m → 1h → 4h.

> The chart isn’t a centralized exchange feed. It’s CoinGecko’s onchain data for the deepest Solana pool of this
> market: Orca’s SOL/USDC pool, at every candle size from one minute to a day. The same candles drive the AI read,
> the indicators, and the scoring of our daily chart contest.

## 4 · Funding check (1:15–1:55)

**Screen:** open "Leverage and risk". Hold on the funding check.

> Here’s a cost most apps hide: funding. Holding a perp costs or pays a little every hour, and every exchange settles
> on its own schedule: every hour on Hyperliquid, every eight hours on Binance, Bybit and OKX.
>
> We pull their live rates from CoinGecko’s derivatives data, convert all of them to per hour, and say it in dollars:
> a thousand-dollar long held for a day pays this much here, and this much at the middle of the big exchanges. If
> holding here costs more, you see it before you trade, not after.

**Point at:** the sentence, the Jupiter Perps row, the "Exchange funding data by CoinGecko" credit.

## 5 · Claude explains, but can’t invent a number (1:55–2:20)

**Screen:** open "Analysis". Let the AI lines appear.

> Claude writes these explanations, but it never produces a number. Our code computes every fact first. Claude only
> words them, and we check every line it writes: any number that doesn’t trace back to a fact, and any internal field
> name, and the line is dropped. If too little survives, rule-based signals take over. The user always sees
> something correct.

## 6 · Sign on Solana (2:20–2:45)

**Screen:** tap "Open trade", the wallet signs, the order goes to Jupiter; cut to Positions with the live position.

> I sign with my Solana wallet, made when I signed in with Google. The server built this transaction, simulated it,
> and will only relay it if the signed message matches exactly what it built. This one goes to Jupiter Perps; on
> mainnet the app can also route to Phoenix Perps. And here’s my position: target, entry, exit and the forced-close price on one bar.

## 7 · Close (2:45–2:55)

**Screen:** back to the Trade screen.

> Sizing you can trust, the forced close always in view, funding compared across exchanges with CoinGecko data, and
> AI that can’t make numbers up. That’s easy.perp. Try it on our test network with test money.

---

## Shot list

| # | What to capture | Notes |
|---|---|---|
| 1 | Empty Trade screen | Tour dismissed |
| 2 | Drawing the line, then the filled panel | Draw slowly; one take |
| 3 | Chart credit close-up, candle-size switch | Crop or zoom in editing |
| 4 | Leverage and risk → funding check | Hold 3 seconds on the sentence |
| 5 | Analysis with AI lines | Wait for the AI badge |
| 6 | Sign and fill, then Positions | Test network; cut the wait for the fill |
| 7 | Back to Trade | |

Upload as unlisted YouTube or Loom, viewable by anyone with the link, and put the link in the README and the form.
