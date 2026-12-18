import { money } from "@easyperp/core";
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Icon, type IconName } from "./components/Icons";
import { TipLayer } from "./components/Tips";
import { refreshBalances } from "./lib/api";
import { checkLiveCloses } from "./lib/live";
import { chainName, useNetwork } from "./lib/network";
import { watchStatus } from "./lib/status";
import { Overlays } from "./Overlays";
import { Account } from "./screens/Account";
import { Crowd } from "./screens/Crowd";
import { Earn } from "./screens/Earn";
import { Positions } from "./screens/Positions";
import { Practice } from "./screens/Practice";
import { Predict } from "./screens/Predict";
import { Trade } from "./screens/Trade";
import { account, actions, type Product, type Tab, useApp, VENUE } from "./store";

/** One set of sections for both products; Account sits behind the person icon in the top bar. */
const NAV: [Tab, string, IconName][] = [
  ["trade", "Trade", "trade"],
  ["positions", "Positions", "pos"],
  ["predict", "Predict", "updown"],
  ["crowd", "Crowd", "crowd"],
  ["practice", "Practice", "prac"],
  ["earn", "Earn", "coins"],
];

/** Badge count on a nav item: open positions. */
function useCounts() {
  const open = useApp((s) => s.positions.length);
  return (k: Tab) => (k === "positions" ? open : 0);
}

/** Phone layout when the app itself is narrower than 720px (also inside the phone preview frame). */
function useIsPhone(ref: React.RefObject<HTMLDivElement | null>) {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setPhone(el.clientWidth < 720));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return phone;
}

function TopBar() {
  const s = useApp();
  const testNet = useNetwork((n) => n.test);
  const count = useCounts();
  return (
    <header className="top">
      <div className="brand" role="img" aria-label="easy.perp">
        easy
        {/* Daybreak: the full stop rises over the baseline. Small cut, from concepts/brand-kit/daybreak. */}
        <svg className="brand-dot" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M1.675 11A7 7 0 1 1 14.325 11Z" fill="var(--brand)" />
          <path d="M2.44 12.253A7 7 0 0 0 13.56 12.253Z" fill="currentColor" />
        </svg>
        perp
      </div>
      <nav className="navtabs" aria-label="Sections">
        {NAV.map(([k, n]) => (
          <button
            type="button"
            key={k}
            className={s.tab === k ? "on" : ""}
            aria-current={s.tab === k ? "page" : undefined}
            onClick={() => actions.setTab(k)}
          >
            {n}
            {count(k) > 0 && <span className="cnt">{count(k)}</span>}
          </button>
        ))}
      </nav>
      <div className="top-r">
        {s.venueMode === "live" ? (
          <span
            className="demo live"
            tabIndex={0}
            data-tip={
              testNet
                ? `Test network: orders go to ${VENUE.label} on a copy of Solana, paid with test money. Nothing here is real.`
                : `Live trading: orders go to ${VENUE.label} on ${chainName(false)} with real USDC.`
            }
          >
            {testNet ? "Test" : "Live"}
          </span>
        ) : (
          <span
            className="demo"
            tabIndex={0}
            data-tip={
              s.priceSource === "live"
                ? `Prices are live. Trades, balances and fills are simulated with ${VENUE.label} fees. No real funds move.`
                : `Prices, balances and fills are simulated with ${VENUE.label} fees. No real funds move.`
            }
          >
            Demo
          </span>
        )}
        {s.user ? (
          <button
            type="button"
            className="balbtn"
            onClick={() => actions.setTab("account")}
            data-tip={
              s.venueMode === "live"
                ? `${testNet ? "Test USDC" : "USDC"} in your wallet. Live trades are paid from it.`
                : "Trading balance: money available for demo trades. Your Solana wallet is separate."
            }
          >
            <small>{s.venueMode === "live" ? "Wallet USDC" : "Trading balance"}</small>
            <b>{s.venueMode === "live" ? (s.walletUsdc == null ? "—" : money(s.walletUsdc)) : money(s.trading)}</b>
          </button>
        ) : (
          <button type="button" className="btn sm" onClick={account.signIn}>
            Sign in
          </button>
        )}
        <button
          type="button"
          className={`ibtn acctbtn ${s.tab === "account" ? "on" : ""}`}
          onClick={() => actions.setTab("account")}
          aria-label="Account"
          aria-current={s.tab === "account" ? "page" : undefined}
          data-tip="Account: wallet, balances and settings"
        >
          <Icon n="acct" />
        </button>
        <button
          type="button"
          className="ibtn"
          onClick={actions.toggleMode}
          aria-label={`Switch to ${s.mode === "dark" ? "light" : "dark"} mode`}
        >
          <Icon n={s.mode === "dark" ? "sun" : "moon"} />
        </button>
      </div>
    </header>
  );
}

function TabBar() {
  const tab = useApp((s) => s.tab);
  const count = useCounts();
  return (
    <nav className="tabbar" aria-label="Sections">
      {NAV.map(([k, n, ic]) => (
        <button
          type="button"
          key={k}
          className={tab === k ? "on" : ""}
          aria-current={tab === k ? "page" : undefined}
          onClick={() => actions.setTab(k)}
        >
          <Icon n={ic} />
          {n}
          {count(k) > 0 && <span className="cnt">{count(k)}</span>}
        </button>
      ))}
    </nav>
  );
}

const TABS: Tab[] = ["trade", "positions", "predict", "crowd", "practice", "account", "earn"];

/** The open tab lives in the URL hash (#crowd, #earn…): links open the right screen and Back goes to the previous one. */
function useHashTab() {
  useEffect(() => {
    const fromHash = () => {
      const h = location.hash.slice(1) as Tab;
      const tab = TABS.includes(h) ? h : "trade";
      const s = useApp.getState();
      if (tab === s.tab) return;
      const product: Product = tab === "earn" ? "earn" : tab === "account" ? s.product : "trade";
      fromUrl = true;
      actions.set({ tab, product, menu: null, sheetOpen: false });
      fromUrl = false;
    };
    let fromUrl = false;
    if (location.hash) fromHash();
    addEventListener("hashchange", fromHash);
    const unsub = useApp.subscribe((s, p) => {
      // Only the app's own tab changes add a history entry; following the URL (Back/Forward) doesn't.
      if (!fromUrl && s.tab !== p.tab && location.hash.slice(1) !== s.tab) location.hash = s.tab;
    });
    return () => {
      removeEventListener("hashchange", fromHash);
      unsub();
    };
  }, []);
}

/** In live mode, notice live trades closing anywhere in the app: they join the record of reads, and a trade
 *  opened with the reminder on announces its result. */
function useLiveCloses() {
  const live = useApp((s) => s.venueMode === "live" && !!s.user);
  const venueId = useApp((s) => s.venueId);
  useEffect(() => {
    if (!live) return;
    const tick = () =>
      void (
        useApp.getState().venueId === "phoenix" ? import("./lib/phoenix").then((m) => m.refreshPhoenix()) : checkLiveCloses()
      ).catch(() => {});
    tick();
    const id = setInterval(tick, 20_000);
    return () => clearInterval(id);
  }, [live, venueId]);
}

/** In live mode the wallet's USDC is the trading balance: keep it fresh (trades spend it, closes pay into it). */
function useLiveBalances() {
  const live = useApp((s) => s.venueMode === "live" && !!s.user);
  useEffect(() => {
    if (!live) return;
    refreshBalances();
    const id = setInterval(refreshBalances, 15_000);
    return () => clearInterval(id);
  }, [live]);
}

/** While live trading on Jupiter, keep the market status fresh (paused, busy, room for a trade). */
function useMarketStatus() {
  const on = useApp((s) => s.venueMode === "live" && s.venueId === "jupiter");
  useEffect(() => {
    watchStatus(on);
    return () => watchStatus(false);
  }, [on]);
}

export function App() {
  useHashTab();
  useLiveBalances();
  useLiveCloses();
  useMarketStatus();
  const appRef = useRef<HTMLDivElement>(null);
  const phone = useIsPhone(appRef);
  const { mode, device, tab, tool } = useApp(useShallow((s) => ({ mode: s.mode, device: s.device, tab: s.tab, tool: s.tool })));
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", mode === "dark" ? "#11100E" : "#E9E1CD");
    // Native scrollbars and form controls follow the theme; the page behind the app matches it too.
    document.documentElement.style.colorScheme = mode;
    document.body.style.background = mode === "dark" ? "#0b0b0a" : "#D9D0BA";
  }, [mode]);
  return (
    <div className="stage" data-device={device}>
      <div className="app" ref={appRef} data-mode={mode} data-tool={tool}>
        <TopBar />
        <main className="main">
          <div className={`screen ${tab === "trade" || tab === "practice" ? "clip" : ""}`}>
            {tab === "trade" && <Trade phone={phone} />}
            {tab === "positions" && <Positions />}
            {tab === "predict" && <Predict />}
            {tab === "crowd" && <Crowd />}
            {tab === "practice" && <Practice phone={phone} />}
            {tab === "account" && <Account />}
            {tab === "earn" && <Earn />}
          </div>
        </main>
        <TabBar />
        <Overlays />
        <TipLayer />
      </div>
    </div>
  );
}
