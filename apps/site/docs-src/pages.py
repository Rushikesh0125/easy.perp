"""Content for the easy.perp user docs. Plain words, no protocol jargon, nothing for developers.

Each group is (name, [(slug, title, summary, html)]). html=None makes a "Coming soon" page: title only.
Only describe what the live app does. Check the app before adding a claim.
"""

APP = "https://easyperp-mainnet.jadhav-rushikesh-ggl.workers.dev"
SITE = "https://easyperp-site.jadhav-rushikesh-ggl.workers.dev"


def tip(t):
    return f'<div class="call tip"><b>Tip</b><p>{t}</p></div>'


def note(t):
    return f'<div class="call note"><b>Good to know</b><p>{t}</p></div>'


def risk(t):
    return f'<div class="call risk"><b>Risk</b><p>{t}</p></div>'


def steps(*xs):
    return '<ol class="steps">' + "".join(f"<li>{x}</li>" for x in xs) + "</ol>"


def dl(*pairs):
    return '<dl class="terms">' + "".join(f"<dt>{a}</dt><dd>{b}</dd>" for a, b in pairs) + "</dl>"


def snap(name, alt, cap=None, wide=False):
    """A cropped screenshot from the app. Image size comes from img/sizes.json at build time."""
    c = f"<figcaption>{cap}</figcaption>" if cap else ""
    w = " wide" if wide else ""
    return f'<figure class="snap{w}"><img data-snap="{name}" alt="{alt}" loading="lazy" decoding="async" />{c}</figure>'


def cards(*xs):
    return '<div class="cards">' + "".join(
        f'<a class="card" href="{u}"><b>{t}</b><span>{d}</span></a>' for u, t, d in xs) + "</div>"


WELCOME = f"""
<p>You sketch where you think the price of SOL, ETH or BTC goes next. easy.perp turns that line into a real trade on
Jupiter Perps, on Solana, and only opens it when you say so.</p>
{snap("index", "The easy.perp Trade screen: a line drawn on the SOL chart, with the trade card on the right", "The Trade screen. Your line on the left, the whole trade on the right.", True)}
<h2>How it works</h2>
{steps("<b>Draw.</b> Start at the Now line on the chart and sketch the path you expect.",
       "<b>Analyse.</b> Get a second opinion: AI reads of indicators, a list of signals for and against, and setup ideas.",
       "<b>Trade.</b> Read the win, the loss and every cost in dollars. Confirm, and the trade opens on Jupiter Perps, on Solana.")}
<h2>Where to start</h2>
{cards(("quick-start.html", "Quick start", "Your first trade in five steps."),
       ("perps-explained.html", "Perps in plain words", "Long, short, leverage and the forced close."),
       ("practice.html", "Practice", "Play money on past days. Nothing at risk."),
       ("draw.html", "Draw a trade", "How a line becomes a target, an exit and a size."),
       ("fees.html", "Fees", "One small easy.perp fee, and the market's own costs."),
       ("faq.html", "Help", "Answers to common questions."))}
{risk("Trading with leverage can lose everything you put into a trade. Only trade money you can afford to lose. Nothing in these docs is financial advice.")}
"""

QUICK = f"""
{steps(f'<b>Open the app</b> at <a href="{APP}/">easy.perp</a>. You can look around, draw and preview trades without signing in.',
       '<b>Practice first (optional).</b> Open <a href="practice.html">Practice</a> and play a few past days with play money.',
       '<b>Sign in</b> with Google, your email, or a Solana wallet app. See <a href="sign-in.html">Sign in and your wallet</a>.',
       '<b>Add USDC</b> to your wallet on Solana, then switch to Live in Account. See <a href="add-money.html">Add money</a> and <a href="demo-and-live.html">Demo and live</a>.',
       '<b>Draw and confirm.</b> On Trade, drag from the Now line to where you think the price goes. Read the trade card, then confirm.')}
{tip("Not sure where the price goes? Skip drawing and pick Goes up or Goes down. easy.perp draws a sensible line for you.")}
<h2>What you'll see before you confirm</h2>
{dl(("Win at target", "What you make if the price reaches your target."),
    ("Lose at exit", "What you lose if the price reaches your exit. This is sized to the amount you chose."),
    ("Put in", "The money that goes into the trade."),
    ("Costs, all in", "Fees to open and close, in dollars."),
    ("Forced close at", "The price where the market would close your trade for you. Keep it far away."))}
<p>Nothing opens until you confirm. Read more in <a href="read-the-trade.html">Read the trade</a>.</p>
{snap("quick-start", "The easy.perp app: a line drawn on the SOL chart, with target, entry and exit lines", "Step 5: your line on the chart becomes a trade.")}
"""

PERPS = f"""
<p>A perp (short for perpetual future) is a trade on a price, not a purchase of the coin. You never own SOL, ETH or BTC.
You gain or lose with the price, and the trade stays open until it hits your target, your exit, or you close it.</p>
<h2>Long and short</h2>
{dl(("Long", "You expect the price to go up. You gain if it rises."),
    ("Short", "You expect the price to go down. You gain if it falls."))}
<p>On easy.perp you don't pick long or short from a menu. Draw a line that goes up and the trade is long. Draw one that goes down and it's short.</p>
<h2>Leverage</h2>
<p>Leverage lets you open a bigger trade than the money you put in. At 5×, $100 opens a $500 trade. easy.perp offers 3× to 10×.</p>
{snap("perps-explained", "The trade size box: $100 put in controls $500 of SOL at 5×, with the win and loss below", "$100 put in controls a $500 trade at 5×.")}
<p>On easy.perp, your loss is set by your exit, not by leverage. More leverage means you put in less money for the same
trade, but it moves the forced close closer to today's price.</p>
<h2>The forced close</h2>
<p>If the price moves far against you, the market closes the trade for you and keeps what you put in. easy.perp shows this
price before you confirm, and warns you if your exit sits past it.</p>
{risk("A forced close loses everything you put into that trade. Lower leverage moves it further away.")}
<h2>Holding costs</h2>
<p>Keeping a perp open costs a small fee every hour, called a borrow fee on Jupiter. It's shown in dollars on the trade card. See <a href="fees.html">Fees</a>.</p>
"""

SIGNIN = f"""
<h2>Ways to sign in</h2>
{dl(("Google", "One tap. A Solana wallet is created for you."),
    ("Email", "We email you a code. No password. A Solana wallet is created for you."),
    ("Your wallet app", "Sign in with Phantom, Solflare, Backpack or another Solana wallet app. You approve each trade in that app."))}
<p>You don't need to sign in to look around, draw or preview a trade. You need to sign in to open trades, post to Crowd,
enter the Daily Chart or keep your progress across devices.</p>
{snap("sign-in", "The sign-in window with Continue with Google and an email code option", "Sign in with Google or an email code. No password.")}
<h2>The wallet created for you</h2>
<p>With Google or email, easy.perp creates a Solana wallet at sign-in. You own it, and only you can sign with it. easy.perp never holds the key.</p>
<ul>
<li>Find its address in <b>Account</b>, with a copy button and a QR code.</li>
<li>To get back in, sign in again with the same Google account or email.</li>
<li>You can export the key to Phantom or another wallet app. See <a href="keys.html">Your keys and safety</a>.</li>
</ul>
<h2>Signing in from inside another app</h2>
<p>Google sign-in is blocked inside in-app browsers (for example, a link opened inside X or Telegram). Use your email instead, or tap
<b>Copy link for your browser</b> and open it in Safari or Chrome.</p>
"""

ADD = f"""
<p>Live trades use USDC on Solana from your wallet. Each trade also needs a little SOL for Solana's network fees.</p>
<h2>Deposit</h2>
{steps("Open <b>Account</b>.", "Under your Solana wallet, open <b>Deposit</b> to see your address and its QR code.",
       "Send <b>USDC on Solana</b> to that address from an exchange or another wallet. Add a little SOL too.",
       "Your balance updates in Account. Tap refresh if it hasn't yet.")}
{risk("Send only on the Solana network. Funds sent from another network (Ethereum, Base and so on) to this address can be lost.")}
<h2>How much</h2>
<p>You choose how much goes into each trade. In live trading, one trade can use up to $1,000. Start small while you learn.</p>
{tip("Signed in with a wallet app like Phantom? Your trades use the USDC in that wallet, so there's nothing to deposit into easy.perp.")}
"""

MODES = f"""
<p>easy.perp has three ways to trade. Only Live uses real money.</p>
{dl(("Practice", "Draw on a past day with the future hidden, then see what really happened. Play money. See <a href='practice.html'>Practice</a>."),
    ("Demo", "Trades follow the real price but use pretend money. Demo time runs fast so you can watch a trade play out: 1 second is about 3 minutes."),
    ("Live (real funds)", "Trades open on Jupiter Perps with real USDC from your wallet."))}
<h2>Switch between demo and live</h2>
{steps("Sign in.", "Open <b>Account</b>.", "Under <b>Mode</b>, pick <b>Live (real funds)</b> or <b>Demo</b>.")}
<p>A message confirms the switch: “Live trading on: trades use real USDC from your wallet”. Your choice is remembered on this device.</p>
{note("Live needs you to be signed in. Until then, the Live option shows “sign in first”.")}
"""

DRAW = f"""
<p>The chart shows what the price did up to now. Left of the <b>Now</b> line is the past. The shaded area to the right is the future. You draw in the future.</p>
<h2>Draw your line</h2>
{steps("Pick a market at the top of the chart: SOL, ETH or BTC.",
       "Press on the dot at the Now line and drag into the shaded area, to where you think the price goes and by when.",
       "Let go. Your line becomes a trade, and the trade card opens.")}
<p>Draw again any time to replace it.</p>
{snap("draw", "The SOL chart with a drawn line that dips, then rises to a target, with the entry, exit and forced-close lines marked", "A line that dips first: the dip becomes the entry, the exit sits below it.", True)}
<h2>What your line sets</h2>
{dl(("Target", "Where your line ends. If the price reaches it, the trade closes in profit."),
    ("Time", "When your line ends. You choose whether the trade also closes then. See <a href='open-and-close.html'>Open, watch and close</a>."),
    ("Entry", "Normally the price now. If your line dips first, that dip can become your entry instead, so the trade waits for a better price."),
    ("Exit", "Where the trade closes if you're wrong. easy.perp places it for you, below a dip you drew or at a sensible distance. You can move it."),
    ("Size", "Worked out so that hitting your exit loses about the amount you chose."))}
<h2>Not sure? Pick a direction</h2>
<p>Under <b>Quick pick</b>, choose <b>Goes up</b> or <b>Goes down</b> and how long. easy.perp draws a sensible line and you get the same trade card.</p>
{snap("draw-quickpick", "The trade panel before drawing, with Goes up and Goes down buttons", "Before you draw: pick a direction instead, if you like.")}
<h2>Reading the chart</h2>
<ul>
<li>Switch between a line chart and candles. With candles, pick the candle size.</li>
<li>The chart shows how far the price usually moves in 4 hours. A target well past that needs an unusual move.</li>
<li>Price history comes from Solana trading pools, via the CoinGecko API.</li>
</ul>
{tip("Draw a clear move. A line that barely moves gives a trade that can't cover its own costs, and the app will ask for a clearer move.")}
"""

READ = f"""
<p>After you draw, the trade card shows the whole trade in dollars. Nothing opens until you confirm.</p>
{snap("read-the-trade", "The trade card: put in $100, win at target +$12, lose at exit −$13, with Setup ideas, Analysis and Leverage and risk below", "The trade card for a $100 long on SOL at 5×.")}
<h2>The numbers</h2>
{dl(("Put in", "The money that goes into this trade (its collateral)."),
    ("Win at target", "Your gain if the price reaches your target, after costs."),
    ("Lose at exit", "Your loss if the price reaches your exit, after costs."),
    ("Reward to risk", "Win at target divided by lose at exit. Above 1 means you stand to win more than you risk."),
    ("Costs, all in", "The easy.perp fee and the market's fees to open and close, in dollars."),
    ("Forced close at", "The price where the market would close the trade for you. See <a href='perps-explained.html'>Perps in plain words</a>."))}
<h2>Choose the amount</h2>
<p>Use the quick amounts or <b>Max</b>, or step the amount up and down. The trade is sized so that hitting your exit loses about that much.</p>
<p>The <b>how sure are you</b> control scales how much of your maximum loss the trade uses.</p>
<h2>Leverage</h2>
<p>Pick 3× to 10×. Higher leverage puts in less money for the same trade, but brings the forced close closer. Your win and loss stay the same.</p>
{risk("If your exit sits past the forced close, the card warns you: the forced close would happen first. Move the exit closer or lower the leverage.")}
<h2>Your total exposure</h2>
<p><b>Exposure</b> shows what you'd lose if every planned exit triggered: your open trades plus this one. Fast moves can fill worse than planned.</p>
"""

INDICATORS = f"""
<p>Indicators are standard chart tools. easy.perp applies them with sensible settings for the candle size you're viewing, then the AI explains what each one says about <i>your</i> line.</p>
<h2>Add an indicator</h2>
{steps("On the chart, open <b>Indicators</b>.", "Pick one. It's drawn on the chart and a card opens.", "Remove it any time from its card.")}
<h2>Indicators you can add</h2>
{dl(("RSI", "Momentum: how stretched the move is."),
    ("EMA", "Trend: which way the averages point."),
    ("Bollinger Bands", "Volatility: the normal range around the average."),
    ("MACD", "Momentum: whether the move is speeding up."))}
{snap("ai-indicators", "An RSI card under the chart: trend, weight, your long disagrees, and a plain-words read with a common mistake", "RSI, read against your line.", True)}
<h2>Reading the card</h2>
{dl(("Trend", "Uptrend, downtrend or sideways, right now."),
    ("Weight", "Low, medium or high: how much this indicator counts in the current market."),
    ("Your trade agrees / disagrees", "Whether this indicator supports your line, with a strength from 1 to 5."),
    ("In plain words", "A short explanation, a common mistake to avoid, and what it means for your trade."))}
{note("The AI only words the numbers easy.perp's own code calculates. Every number in its text is checked against them. It's a second opinion, not advice.")}
"""

ANALYSIS = f"""
<p>Once you've drawn, <b>Analysis</b> lists signals that support your trade and signals that challenge it, so you see both sides in one place.</p>
<h2>Signals</h2>
<p>Each signal is a check or a cross. A check supports your trade. A cross challenges it. The summary counts them, for example “2 of 5 signals agree”, and labels the mix.</p>
<p>Tap any signal to read why, with its strength from 1 to 5. Signals cover things like nearby support, whether the gain beats the planned loss, how close your exit sits compared with the usual move, momentum, and what the indicators say.</p>
{snap("ai-analysis", "Analysis: five signals as checks and crosses, 2 of 5 agree, with one opened to explain why", "Two signals agree, three don't. Tap one to see why.")}
<h2>How to use it</h2>
<ul>
<li>Mostly crosses? Consider a <a href="setup-ideas.html">setup idea</a>, a smaller amount, or practice first.</li>
<li>Mostly checks? It still isn't a promise. Markets can do anything.</li>
</ul>
{note("Signals are worded by AI from the numbers above them. Every number is checked.")}
"""

SETUPS = f"""
<p>The trade coach shows your trade set up a few other ways, side by side on the same numbers. Use one with one tap, or keep yours.</p>
<h2>The setups</h2>
{dl(("Your setup", "Your line, as drawn."),
    ("Wait for the dip", "Enter at a lower price with a tighter exit. Better odds if the dip comes, but it may never fill."),
    ("Exit below the dip", "Move the exit under the dip, giving the trade more room."),
    ("More room", "A wider exit so normal noise is less likely to close the trade."),
    ("Lower leverage", "Less leverage, so the forced close sits further away."),
    ("Take half early", "Close half at a nearer target and let the rest run."))}
{snap("setup-ideas", "Setup ideas: the coach suggests waiting for the dip, with fine-tune controls for target and time", "The coach, with fine-tune controls below.")}
<p>Each idea changes one thing and shows its win, loss and reward to risk. Other setups often trade some gain for more room or less money put in.</p>
{tip("Learn what each change does by replaying it on past days: Practice lets you change one decision and replay.")}
"""

OPEN = f"""
<h2>Open a trade</h2>
{steps("Draw your line and check the trade card.",
       "Tap to confirm. With Google or email, it signs right away. With a wallet app, approve it there.",
       "Wait a few seconds. The trade opens on Jupiter Perps, and shows under <b>Positions</b>.")}
<h2>Buy now or wait for the dip</h2>
{dl(("Buy now", "Opens at the market price."),
    ("Wait for the dip", "Places an order at your dip price. It opens only if the price gets there, and may not fill. Cancel it any time from Positions."))}
<h2>Close when my line ends</h2>
<p><b>Off:</b> the trade stays open until it reaches your target or exit, or you close it. <b>On:</b> it also closes when your line ends.</p>
<h2>More than one target</h2>
<p>Add a target between your entry and your last target. The trade then closes in equal parts at each target.</p>
<h2>Watch it</h2>
<p><b>Positions</b> shows your open trades against the live price, with your drawn path dashed next to what actually happened, and an estimate of what you'd get if you closed now.</p><h2>Close it</h2>
<p>Trades close by themselves at your target or your exit. To close early, open the trade in Positions and tap <b>Close position</b>.</p>
<h2>Receipts</h2>
<p>Closed trades show a receipt: entry and exit price, the net result from Jupiter, and the fees paid.</p>
<h2>Share your line</h2>
<p>Post a trade's line to <a href="crowd.html">Crowd</a> so others can take it, starting from today's price. Only the shape is shared, never your size.</p>
"""

FEES = f"""
<p>Every cost is shown in dollars on the trade card before you confirm.</p>
<h2>Fees on a trade</h2>
<table><thead><tr><th>Fee</th><th>Rate</th><th>When</th></tr></thead><tbody>
<tr><td>easy.perp fee</td><td>0.05% of trade size</td><td>Once, when the trade opens</td></tr>
<tr><td>Jupiter, to open</td><td>0.06% of trade size</td><td>When the trade opens</td></tr>
<tr><td>Jupiter, to close</td><td>0.06% of trade size</td><td>When the trade closes</td></tr>
<tr><td><b>Total, open to close</b></td><td><b>0.17%</b></td><td></td></tr>
</tbody></table>
<p>Example: a $1,000 trade (for instance $200 put in at 5×) costs about $1.70 to open and close, plus holding costs.</p>
<h2>Holding cost</h2>
<p>Jupiter charges a borrow fee every hour a trade is open. It changes with demand. The trade card shows it live, and Positions counts it as you go.</p>
<p>easy.perp also compares the current holding cost with Binance, Bybit, OKX and Hyperliquid, so you can see how it stacks up. All rates are shown per hour.</p>
{snap("fees", "The funding check comparing the hourly holding cost with Binance, OKX, Bybit and Hyperliquid", "Holding cost, compared across exchanges.")}
<h2>Price impact</h2>
<p>Big trades can move the price slightly when they open. Any price impact is included in the estimate before you sign.</p>
<h2>Solana network fees</h2>
<p>Solana charges a tiny fee in SOL for each transaction. Keep a little SOL in your wallet.</p>
{note("Practice and demo trades are free.")}
"""

RISKS = f"""
{risk("You can lose everything you put into a trade. Only trade money you can afford to lose. easy.perp doesn't give financial advice.")}
<h2>Leverage and the forced close</h2>
<p>The market closes a trade for you if the price reaches the forced-close price, and you lose what you put in. Lower leverage moves it further away.</p>
{snap("risks", "Leverage and risk: the leverage picker, the forced-close price, the amount at risk and the costs", "Leverage and risk, under the trade card.")}
<h2>Fast moves</h2>
<p>In a sharp move, a trade can close at a worse price than your exit.</p>
<h2>Orders that don't fill</h2>
<p>A “wait for the dip” order only opens if the price gets there. It may never fill.</p>
<h2>AI reads</h2>
<p>AI reads, signals and setup ideas explain numbers. They don't predict the future.</p>
<h2>Software</h2>
<p>Trades run on Jupiter Perps on Solana. Like any software, these systems can have problems or outages.</p>
<h2>Limits</h2>
<p>In live trading, one trade can use up to $1,000.</p>
"""

PRACTICE = f"""
<p>Practice is easy.perp's free training mode. You draw on a real past day with the future hidden, then see what really happened. Play money only. Scores stay in Practice and never touch your balance.</p>
<h2>Play a round</h2>
{steps("Open <b>Practice</b> and pick a day.", "Draw your call to the right of Now.", "Review the trade card, then reveal what happened.")}
<p>The result shows your path, dashed, against the actual price, and how the trade ended: target reached, the exit limited the loss, time ran out, or the price never reached your entry.</p>
{snap("practice", "Practice: a past day on the SOL chart with the future hidden", "A past day, the future hidden.", True)}
<h2>Change one decision and replay</h2>
<p>Replay the same day with one change: <b>As drawn</b>, <b>Wait for dip</b> or <b>Wider exit</b>. It's the quickest way to see what each choice does.</p>
<h2>Your record</h2>
<p><b>Streak</b> counts days in a row you practised or looked at a trade's result. One counts per day. <b>Played</b> and <b>Your calls</b> keep your history.</p>
"""

DAILY = f"""
<p>Once a day, everyone draws the same chart: SOL's next 4 hours, from 12:00 to 16:00 UTC. It's free, with no stake.</p>
<h2>Enter</h2>
{steps("Sign in and open the Daily Chart in <b>Crowd</b>.",
       "Draw SOL's path from 12:00 to 16:00 UTC, measured from the 12:00 price.",
       "Save your entry. Draw again to change it any time before it locks at 12:00 UTC.")}<h2>Results</h2>
<p>From 12:00 the real price plays out against your drawing. When it ends, the closest paths rank highest. Top 3 make the podium.</p>
"""

CROWD = f"""
<p>Crowd is where traders share the lines they draw, and where you can see who's doing well.</p>
<h2>Ideas</h2>
<ul>
<li>Browse ideas by market, and sort by <b>Doing well</b> or <b>Most taken</b>.</li>
<li>Each idea shows how the price has moved since it was posted, in the idea's direction.</li>
<li>Tap <b>Take this trade</b> to load the same line onto your chart, starting from today's price. You still choose your own amount and confirm.</li>
</ul>
{note("Real ideas from people are listed first. Cards marked Simulated come from a demo crowd that keeps the feed busy. They follow real prices but aren't real people.")}
{snap("crowd", "Three idea cards in Crowd, each with a mini chart and a Take this trade button", "Ideas in Crowd.", True)}
<h2>Post an idea</h2>
<p>From a trade, tap share to post its line. Only the shape is shared, never your size. You can delete your idea, and report or hide others.</p>
<h2>Leaderboard</h2>
<p>The live board ranks real trades on Jupiter Perps from closed receipts: trades, win rate and return on risk. Tap a trader to check their wallet and trades on Solscan.</p><h2>Your public name</h2>
<p>Your name on ideas and the leaderboard. Set it at the top of Crowd. You can change it once a day.</p>
<h2>The Daily Chart</h2>
<p>Also in Crowd. See <a href="daily-chart.html">The Daily Chart</a>.</p>
"""

LEVELS = f"""
<p>easy.perp rewards good habits: sticking to your plan, reaching targets, practising, sharing and playing the Daily Chart. Never size, leverage or the number of trades on its own.</p>
<h2>Levels</h2>
<p>Points move you up seven levels: Rookie, Doodler, Chartist, Swing trader, Sharp, Oracle and Legend.</p>
{snap("levels", "Your level and badges in Crowd", "Your level and badges.", True)}
<h2>Badges</h2>
<table><thead><tr><th>Badge</th><th>How to earn it</th></tr></thead><tbody>
<tr><td>First fill</td><td>Open your first trade.</td></tr>
<tr><td>Called it</td><td>Close a trade at its target.</td></tr>
<tr><td>Hat-trick</td><td>Three profitable trades in a row.</td></tr>
<tr><td>Stuck to the plan</td><td>Let a trade close at your planned exit.</td></tr>
<tr><td>Sharp eye</td><td>Win 3 practice rounds in a row.</td></tr>
<tr><td>On the record</td><td>Post an idea to Crowd.</td></tr>
<tr><td>Tailgater</td><td>Take someone's idea.</td></tr>
<tr><td>Followed</td><td>Someone takes your idea.</td></tr>
<tr><td>Daily player</td><td>Enter the Daily Chart.</td></tr>
<tr><td>Podium</td><td>Finish top 3 in a Daily Chart.</td></tr>
</tbody></table>
<h2>Streaks</h2>
<p>Your streak counts days in a row you practised or looked at a trade's result. One counts per day, so trading more doesn't add to it.</p>
"""

ACCOUNT = f"""
<p>Open <b>Account</b> from the person icon in the top bar.</p>
<h2>What's in Account</h2>
{dl(("Solana wallet", "Your address, a copy button, Deposit with a QR code, and Withdraw."),
    ("Balance", "The USDC and SOL in your wallet."),
    ("Export key", "Export the key of the wallet created for you. See <a href='keys.html'>Your keys and safety</a>."),
    ("Mode", "Demo or Live (real funds). See <a href='demo-and-live.html'>Demo and live</a>."),
    ("Trading defaults", "Your usual trade amount and leverage. New trades start from these."))}
<h2>Trading defaults</h2>
<p><b>Trade amount</b> is what each new trade puts in. Its loss follows from the exit you set on the chart. <b>Leverage</b> sets how much less you put in for the same trade, and how close the forced close sits.</p>
{snap("account", "Settings in Account: theme, trade amount and leverage 3×, 5× or 10×", "Settings, in Account.")}
"""

WITHDRAW = f"""
{steps("Open <b>Account</b>.", "Under your Solana wallet, open <b>Withdraw</b>.",
       "Choose what to send: USDC or SOL, and how much.",
       "Paste a <b>Solana address</b> to send to.",
       "Confirm. With a wallet app, approve it there.")}
{risk("Double-check the address. Send only to a Solana address. Sends on Solana can't be reversed.")}
<p>If something goes wrong you'll see “That didn't go through. Nothing was sent.”</p>
{note("Money in an open trade isn't in your wallet. Close the trade first to withdraw it.")}
"""

KEYS = f"""
<h2>Who holds the key</h2>
<p>You do. Whether easy.perp created your wallet or you signed in with your own wallet app, only you can sign. easy.perp never holds the key and can't move your money.</p>
<h2>Get back in</h2>
<p>Sign in again with the same Google account or email. Your wallet comes back with it.</p>
<h2>Export your key</h2>
<p>In Account, tap <b>Export key</b> under the wallet created for you. You can then use it in Phantom or another wallet app.</p>
{risk("Anyone with your key controls your wallet. Never share it, and never type it into a site you don't trust. easy.perp will never ask for it.")}
<h2>Stay safe</h2>
<ul>
<li>Use the address in this docs' <a href="links.html">Links</a> page to open the app.</li>
<li>easy.perp support will never ask for your key, your email code or a payment.</li>
<li>Approve only trades you started.</li>
</ul>
"""

FAQ = f"""
<h2>Do I need to sign in?</h2>
<p>No, to look around, draw and preview. Yes, to open trades, post ideas or enter the Daily Chart.</p>
<h2>Google sign-in won't open</h2>
<p>You're probably in an in-app browser. Use your email, or tap <b>Copy link for your browser</b> and open the app in Safari or Chrome.</p>
<h2>The email code didn't work</h2>
<p>Check the code, or send a new one. Codes expire after a short while.</p>
<h2>My deposit isn't showing</h2>
<p>Make sure you sent USDC on the Solana network to the address in Account. Then refresh your balance.</p>
<h2>My trade didn't open</h2>
<p>If a trade can't open you'll see a message, and your USDC stays in your wallet. Check you have enough USDC and a little SOL, then try again.</p>
<h2>My “wait for the dip” trade never opened</h2>
<p>The price didn't reach your entry. The order waits until it does, or until you cancel it in Positions.</p>
<h2>Why did my trade close before my exit?</h2>
<p>Either the price reached the forced close, or your line ended with “Close when my line ends” turned on. See <a href="open-and-close.html">Open, watch and close</a>.</p>
<h2>Is the AI telling me what to trade?</h2>
<p>No. It explains what the numbers say about your line. The decision is always yours.</p>
<h2>Is practice really free?</h2>
<p>Yes. Practice and demo use play money and never touch your balance.</p>
"""

GLOSSARY = f"""
{dl(("Collateral", "The money you put into a trade."),
    ("Entry", "The price your trade opens at."),
    ("Exit", "Where the trade closes if the price goes against you. Sets your loss."),
    ("Target", "Where the trade closes in profit."),
    ("Leverage", "How many times bigger the trade is than what you put in."),
    ("Forced close", "The price where the market closes the trade for you and keeps your collateral."),
    ("Long / short", "A trade that gains if the price rises / falls."),
    ("Borrow fee", "Jupiter's hourly cost of keeping a trade open."),
    ("Funding", "On other exchanges, the hourly payment between longs and shorts. easy.perp shows it for comparison."),
    ("Reward to risk", "Win at target divided by lose at exit."),
    ("USDC", "A digital dollar. easy.perp trades are paid in USDC."),
    ("SOL", "Solana's coin. Pays the network's small fees."),
    ("Perp", "Perpetual future: a trade on a price with no end date."),
    ("Jupiter Perps", "The exchange on Solana where easy.perp opens your trades."))}
"""

LINKS = f"""
<h2>easy.perp</h2>
{dl((f'<a href="{APP}/">Open the app</a>', "Trade, practice and Crowd."),
    (f'<a href="{APP}/#practice">Practice</a>', "Jump straight into play-money rounds."),
    (f'<a href="{SITE}/">Home</a>', "What easy.perp is, in a few scrolls."))}
<h2>Used by easy.perp</h2>
{dl(('<a href="https://jup.ag/perps" rel="noopener">Jupiter Perps</a>', "Where your trades open and close, on Solana."),
    ('<a href="https://www.coingecko.com/" rel="noopener">CoinGecko</a>', "Price history and market data, via the CoinGecko API."),
    ('<a href="https://solscan.io/" rel="noopener">Solscan</a>', "Look up any wallet or transaction on Solana."),
    ('<a href="https://solana.com/" rel="noopener">Solana</a>', "The network easy.perp runs on."))}
"""

GROUPS = [
    ("Getting started", [
        ("index", "Welcome", "Trade crypto price moves by drawing them, with every number in dollars before you confirm.", WELCOME),
        ("quick-start", "Quick start", "From opening the app to your first trade.", QUICK),
        ("perps-explained", "Perps in plain words", "What a perp is, and the few words you need.", PERPS),
        ("sign-in", "Sign in and your wallet", "Google, email or your own wallet app. No passwords.", SIGNIN),
        ("add-money", "Add money", "Put USDC on Solana into your wallet.", ADD),
        ("demo-and-live", "Demo and live", "Play money, pretend money and real money.", MODES),
    ]),
    ("Trading", [
        ("draw", "Draw a trade", "Your line sets the target, the time, the entry and the exit.", DRAW),
        ("read-the-trade", "Read the trade", "Every number on the trade card, before you confirm.", READ),
        ("ai-indicators", "AI indicator reads", "RSI, EMA, Bollinger Bands and MACD, explained against your line.", INDICATORS),
        ("ai-analysis", "AI analysis", "Signals for and against your trade, and why.", ANALYSIS),
        ("setup-ideas", "Setup ideas", "Your trade set up other ways, side by side.", SETUPS),
        ("open-and-close", "Open, watch and close", "Opening, waiting for the dip, targets, closing and receipts.", OPEN),
        ("fees", "Fees and holding costs", "One small easy.perp fee, and the market's own costs.", FEES),
        ("risks", "Risks", "What can go wrong, in plain words.", RISKS),
    ]),
    ("Practice and Crowd", [
        ("practice", "Practice", "Past days, the future hidden, play money.", PRACTICE),
        ("daily-chart", "The Daily Chart", "Everyone draws SOL's afternoon. Closest path wins.", DAILY),
        ("crowd", "Crowd", "Ideas from other traders, and the leaderboard.", CROWD),
        ("levels", "Levels, badges and streaks", "Points for good habits, not for size.", LEVELS),
    ]),
    ("Account", [
        ("account", "Account and settings", "Your wallet, mode, trading defaults and name.", ACCOUNT),
        ("withdraw", "Withdraw", "Send USDC or SOL to any Solana address.", WITHDRAW),
        ("keys", "Your keys and safety", "You hold the key. How to keep it that way.", KEYS),
    ]),
    ("Coming soon", [
        ("prediction-markets", "Prediction markets", None, None),
        ("chart-markets", "Chart markets", None, None),
        ("indicator-rounds", "Indicator rounds", None, None),
        ("earn", "Earn", None, None),
    ]),
    ("Help", [
        ("faq", "FAQ and troubleshooting", "Quick answers to common questions.", FAQ),
        ("glossary", "Glossary", "The words you'll see in the app.", GLOSSARY),
        ("links", "Links", "Official links for easy.perp and the services it uses.", LINKS),
    ]),
]
