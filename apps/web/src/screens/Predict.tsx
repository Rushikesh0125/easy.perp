/* Predict: draw-the-line markets as a trade screen. Draw the next hour or four; lines closer than the middle one
   share the pot. Play money for now. */
import { PREDICT, px } from "@easyperp/core";
import { useEffect } from "react";
import { Skeleton } from "../components/Bits";
import { LineMarket } from "../components/predict/LineMarket";
import { History, TopUp } from "../components/predict/shared";
import { loadPredict, loadPrices, predict, usePredict } from "../lib/predict";

export function Predict() {
  const { data, offline, focus, prices } = usePredict();
  const now = usePredict((s) => s.tick + s.skew);
  useEffect(() => {
    loadPredict();
    loadPrices();
    const a = setInterval(loadPredict, 5_000);
    const p = setInterval(loadPrices, 4_000);
    const t = setInterval(() => usePredict.setState({ tick: Date.now() }), 1_000);
    return () => {
      clearInterval(a);
      clearInterval(p);
      clearInterval(t);
    };
  }, []);

  return (
    <div className="page predict">
      <div className="pd-top">
        <div className="pd-coins" role="group" aria-label="Coin">
          {PREDICT.syms.map((s) => (
            <button
              type="button"
              key={s}
              className={s === focus.sym ? "on" : ""}
              aria-pressed={s === focus.sym}
              onClick={() => predict.focus({ sym: s })}
            >
              <b>{s}</b>
              <small className="mono">{prices[s] ? px(prices[s]!, prices[s]! > 1000 ? 0 : 2) : ""}</small>
            </button>
          ))}
        </div>
        <span className="sp" />
        <TopUp now={now} />
      </div>

      {offline && !data ? (
        <div className="blank">
          <b>Predict needs the server</b>
          <span className="muted">It can't be reached right now. Try again in a moment.</span>
        </div>
      ) : !data ? (
        <Skeleton rows={3} size="l" label="Loading markets" />
      ) : (
        <LineMarket len={data.lineLen} sym={data.sym} />
      )}

      {data && <History />}
      <p className="fine m0">Play money. {PREDICT.feeBps / 100}% fee from the pot, never more than the losers put in.</p>
    </div>
  );
}
