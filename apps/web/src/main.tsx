import "@easyperp/tokens/tokens.css";
import "./styles/app.css";
import "./styles/crowd.css";
import "./styles/tactile.css";
import "./styles/theme-glass.css";
import "./styles/theme-styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AuthRoot } from "./auth/AuthRoot";
import { initMarketData } from "./lib/market";
import { loadNetwork } from "./lib/network";
import { applyShot } from "./store";

// The default look is Tactile (styles/tactile.css). Other looks can be previewed, opt-in:
// ?theme=glass | swiss | brutal | terminal | midnight | editorial | desk | flare
const previewTheme = new URLSearchParams(location.search).get("theme");
if (previewTheme && previewTheme !== "tactile" && /^[a-z]+$/.test(previewTheme))
  document.documentElement.classList.add(`theme-${previewTheme}`);

const shot = location.hash.match(/shot=([\w,-]+)/);
if (shot) applyShot(shot[1]!.split(","));
// Live prices and history; screenshots (#shot=) keep the deterministic demo data unless they ask for live.
if (!shot || shot[1]!.split(",").includes("live")) initMarketData();
if (!shot) loadNetwork();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AuthRoot>
      <App />
    </AuthRoot>
  </StrictMode>,
);
