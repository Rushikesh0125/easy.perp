import "@easyperp/tokens/tokens.css";
import "./styles/app.css";
import "./styles/crowd.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AuthRoot } from "./auth/AuthRoot";
import { initMarketData } from "./lib/market";
import { loadNetwork } from "./lib/network";
import { applyShot } from "./store";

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
