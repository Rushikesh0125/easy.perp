/* easy.perp shared demo model.
   Deterministic math for sizing, costs, outcomes and receipts. Every screen (desktop, mobile,
   practice) calls these functions, so numbers always agree. All data is simulated. */
(function(){
const FEE={taker:.0005,maker:.0002};
const SLIP=.0015, MMR=.006, BASE_MIN=14*60+30;

function seeded(s){return()=>{s=(s*1664525+1013904223)%4294967296;return s/4294967296}}
function cosI(A,t){for(let i=0;i<A.length-1;i++){const[t0,p0]=A[i],[t1,p1]=A[i+1];if(t>=t0&&t<=t1){const u=(t1===t0)?0:(t-t0)/(t1-t0);return p0+(p1-p0)*(1-Math.cos(Math.PI*u))/2}}return t<A[0][0]?A[0][1]:A[A.length-1][1]}
function makeSeries(price,anchors,seed,noise,t0,t1,step=.25){const r=seeded(seed),o=[];const n=Math.round((t1-t0)/step);for(let i=0;i<=n;i++){const t=+(t0+i*step).toFixed(3);let p=price*cosI(anchors,t)+(i&&i<n?(r()-.5)*price*noise:0);o.push({t,p})}return o}

const MARKETS={
  SOL:{sym:'SOL',name:'Solana',price:98.40,dp:2,fund:.0001,vol4h:.031,cap:2000,chg:1.2,
    anchors:[[-12,1.028],[-10.5,1.021],[-9,1.007],[-7,.977],[-5.5,.994],[-4,1.005],[-3,.987],[-1.5,.998],[-.75,1.009],[0,1]]},
  ETH:{sym:'ETH',name:'Ether',price:3250,dp:2,fund:.00008,vol4h:.024,cap:3000,chg:.6,
    anchors:[[-12,.986],[-10,.979],[-8,.991],[-6,.988],[-4,1.004],[-2.5,.995],[-1,1.006],[0,1]]},
  BTC:{sym:'BTC',name:'Bitcoin',price:64200,dp:0,fund:.00006,vol4h:.017,cap:5000,chg:-.4,
    anchors:[[-12,1.011],[-9,1.006],[-7,.997],[-5,1.002],[-3,1.007],[-1,.997],[0,1]]}
};
for(const k in MARKETS){const m=MARKETS[k];m.hist=makeSeries(m.price,m.anchors,k.charCodeAt(0)*7+3,.0042,-12,0);m.hist[m.hist.length-1].p=m.price}

/* Practice scenarios: simulated history with a known future. */
const SCENARIOS=[
  {id:'dip',sym:'SOL',title:'Dip, then rally',date:'Replay A',price:98.40,
   anchors:[[-12,1.02],[-9,1.004],[-7,.982],[-5,.996],[-3,.99],[-1.5,1.006],[0,1]],
   future:[[0,1],[.6,.986],[1.3,.9725],[2,.983],[3,1.03],[4,1.077],[5,1.07],[6,1.082]],
   lesson:'The dip came first. A tight exit closed the trade before the rally.'},
  {id:'fake',sym:'ETH',title:'Fake breakout',date:'Replay B',price:3250,
   anchors:[[-12,.97],[-9,.982],[-6,.978],[-4,.99],[-2,.995],[0,1]],
   future:[[0,1],[.8,1.012],[1.6,1.018],[2.4,1.001],[3.4,.984],[4.5,.976],[6,.98]],
   lesson:'The breakout faded. Waiting for confirmation would have avoided the drop.'}
];
SCENARIOS.forEach((s,i)=>{s.hist=makeSeries(s.price,s.anchors,40+i*9,.004,-12,0);s.hist[s.hist.length-1].p=s.price;s.actual=makeSeries(s.price,s.future,90+i*5,.003,0,6,.125);s.actual[0].p=s.price;s.fund=MARKETS[s.sym].fund;s.vol4h=MARKETS[s.sym].vol4h;s.cap=MARKETS[s.sym].cap;s.dp=MARKETS[s.sym].dp;s.name=MARKETS[s.sym].name});

const r2=v=>Math.round(v*100)/100;

/* Core sizing. inp: {m (market-like with price,fund,vol4h,cap), mode:'draw'|'updown', path, dir, horizon,
   conf, budget, entryMode, exitMode, lev, balance} */
function calc(inp,ov={}){
  const m=inp.m, now=m.price;
  let dir,target,tEnd,dip=null,path;
  if(inp.mode==='draw'){
    if(!inp.path||inp.path.length<2)return null;
    path=inp.path;const end=path[path.length-1];target=end.p;tEnd=end.t;dir=target>=now?'up':'down';
    const g=dir==='up'?1:-1;let ex=path[0];for(const q of path){if(q.t<end.t&&g*(q.p-ex.p)<0)ex=q}
    if(g*(now-ex.p)/now>.006)dip=ex;
    if(Math.abs(target-now)/now<.002)return {tooFlat:true};
  }else{dir=inp.dir;tEnd=inp.horizon;const g=dir==='up'?1:-1;target=now*(1+g*(m.vol4h/2)*Math.sqrt(tEnd)*1.2);path=[{t:0,p:now},{t:tEnd,p:target}]}
  const g=dir==='up'?1:-1;
  const em=ov.entryMode??inp.entryMode, xm=ov.exitMode??inp.exitMode, lev=ov.lev??inp.lev, budget=ov.budget??inp.budget;
  const entryMode=(dip&&em==='dip')?'dip':'now', exitMode=(dip&&xm==='wide'&&entryMode==='now')?'wide':'tight';
  const entry=entryMode==='dip'?dip.p*(1+g*.004):now;
  const feeIn=entryMode==='dip'?FEE.maker:FEE.taker;
  const tightDist=m.vol4h*.8;
  const stop=exitMode==='wide'?dip.p*(1-g*.009):entry*(1-g*tightDist);
  const stopDist=g*(entry-stop)/entry;
  let conflict=null;
  if(dip&&entryMode==='now'){let a=null,b=null;for(const q of path){if(g*(q.p-stop)<=0){if(a===null)a=q.t;b=q.t}}if(a!==null)conflict={a,b}}
  const risk=inp.mode==='updown'?budget*(.5+.5*inp.conf/100):budget;
  const fund=m.fund*g; // +: you pay
  const denom=stopDist+feeIn+FEE.taker+SLIP+Math.max(0,fund)*tEnd;
  let E=risk/denom,cap=null;
  if(E>m.cap){E=m.cap;cap='vol'}
  const bal=inp.balance??Infinity;
  if(E/lev>bal){E=Math.max(0,bal*lev);cap='bal'}
  const coll=E/lev, gross=E*g*(target-entry)/entry, feeOpen=E*feeIn, feeClose=E*FEE.taker, fees=feeOpen+feeClose;
  const funding=E*fund*tEnd, net=gross-fees-funding, loss=E*stopDist+fees+Math.max(0,funding), flat=-(fees+funding);
  const liq=entry*(1-g*(1/lev-MMR));
  return {dir,g,target,tEnd,dip,path,entryMode,exitMode,entry,feeIn,stop,stopDist,conflict,risk,E,cap,lev,coll,gross,feeOpen,feeClose,fees,funding,net,loss,flat,liq,budget};
}

/* Analysis signals (simulated, derived from the same numbers). tone g supports, r challenges; lvl 1–5. */
function signals(c,m){
  const up=c.g>0, typ=m.vol4h*Math.sqrt(c.tEnd/4), inside=c.stopDist<typ, costR=c.gross>0?(c.fees+Math.max(0,c.funding))/c.gross:1;
  return [
    {t:'g',l:c.dip?4:3,h:up?'Support held earlier':'Resistance held',tip:`${m.name||m.sym} bounced near this level earlier today${c.dip?', close to the dip you drew':''}.`},
    {t:'r',l:2,h:up?'Longs crowded':'Squeeze risk',tip:up?'Funding is positive: longs pay shorts, so many traders already hold this view.':'Shorts get paid funding, but a crowded short can squeeze upward fast.'},
    {t:inside?'r':'g',l:inside?4:3,h:inside?'Exit inside normal swings':'Exit clears normal swings',tip:`Typical ${fmtDur(c.tEnd)} move: ±${(typ*100).toFixed(1)}%. Your exit is ${(c.stopDist*100).toFixed(1)}% away.`},
    {t:costR<.05?'g':'r',l:costR<.05?4:3,h:costR<.05?`Costs ${Math.max(1,Math.round(costR*100))}% of gain`:'Costs eat the gain',tip:`Fees and funding take about ${money(c.fees+Math.max(0,c.funding))} of the estimated gain.`},
    {t:'g',l:3,h:'Book fills this size',tip:`About ${money(m.cap,0)} can fill within 0.15% right now (simulated book).`}
  ];
}

/* Live price simulation for an open demo position: follows the drawn path loosely, with noise. */
function makeActual(pos){
  const r=seeded(pos.seed), out=[{t:0,p:pos.entryPrice}];let dev=0;
  const pathAt=t=>{const P=pos.path;if(t>=P[P.length-1].t)return P[P.length-1].p;for(let i=0;i<P.length-1;i++)if(t>=P[i].t&&t<=P[i+1].t){const u=(t-P[i].t)/(P[i+1].t-P[i].t);return P[i].p+(P[i+1].p-P[i].p)*u}return P[0].p};
  for(let t=1/30;t<=8;t+=1/30){dev=dev*.96+(r()-.5)*pos.entryPrice*.0016;const base=pos.entryPrice+(pathAt(t)-pos.path[0].p)*pos.follow;out.push({t:+t.toFixed(4),p:base+dev})}
  return out;
}

/* Receipt reconciliation: price result − fees ± funding = net. */
function settle(pos,exitPrice,reason){
  const g=pos.g, priceResult=pos.E*g*(exitPrice-pos.entryPrice)/pos.entryPrice;
  const feeClose=pos.E*FEE.taker, fees=pos.feeOpen+feeClose;
  const net=priceResult-fees-pos.fundingPaid;
  return {id:pos.id,sym:pos.sym,dir:pos.dir,entry:pos.entryPrice,exit:exitPrice,reason,priceResult,feeOpen:pos.feeOpen,feeClose,fees,funding:pos.fundingPaid,net,coll:pos.coll,returned:Math.max(0,pos.coll+net),E:pos.E,path:pos.path,actual:pos.actual.slice(0,pos.tick+1),openedAt:pos.openedAt,closedAt:pos.tNow,stop:pos.stop,target:pos.target};
}

/* formatting */
function money(v,dp=2){return '$'+Math.abs(v).toLocaleString('en-US',{minimumFractionDigits:dp,maximumFractionDigits:dp})}
function sgn(v,dp=2){return (v>=0?'+':'−')+money(v,dp)}
function px(v,dp=2){return v.toLocaleString('en-US',{minimumFractionDigits:dp,maximumFractionDigits:dp})}
function fmtDur(h){if(h<.95)return Math.max(15,Math.round(h*4)*15)+'m';if(h>=23.5)return '1d';return (Math.round(h*2)/2)+'h'}
function clock(t,base=BASE_MIN){const m=base+Math.round(t*60/5)*5;return String(((Math.floor(m/60)%24)+24)%24).padStart(2,'0')+':'+String(((m%60)+60)%60).padStart(2,'0')}

window.EP={MARKETS,SCENARIOS,calc,signals,makeActual,settle,money,sgn,px,fmtDur,clock,cosI,FEE,r2};
})();
