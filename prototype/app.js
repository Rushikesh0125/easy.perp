/* easy.perp prototype UI. Reads all numbers from model.js (window.EP). Simulated demo only. */
(function(){
const {MARKETS,SCENARIOS,calc,signals,makeActual,settle,money,sgn,px,fmtDur,clock,FEE}=EP;
const $=(s,r=document)=>r.querySelector(s), $$=(s,r=document)=>[...r.querySelectorAll(s)];
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const RM=matchMedia('(prefers-reduced-motion: reduce)').matches;
const store={get(k){try{return localStorage.getItem('ep.'+k)}catch(e){return null}},set(k,v){try{localStorage.setItem('ep.'+k,v)}catch(e){}}};

/* ---------------- state ---------------- */
const S={
  mode:store.get('mode')||'dark', device:'auto', tab:'trade',
  user:null, wallet:{addr:'7xKp9wQe…R2mf3fQa',usdc:0}, trading:0,
  budget:50, lev:5, timed:false, mkt:'SOL', input:'draw', path:[], undo:[],
  entryMode:'now', exitMode:'tight', dir:'up', horizon:4, conf:70, tool:'draw',
  sheetOpen:false, sigOpen:false, quick:false, menu:null,
  positions:[], receipts:[], order:null, receipt:null, onb:null, failNext:false, venue:'sim', chain:'solana',
  prac:{i:0,path:[],undo:[],entryMode:'now',exitMode:'tight',reveal:0,phase:'draw',streak:0,best:0,played:0,result:null},
  lock:null, draft:null, readout:null, toast:null
};
const GUEST_BAL=500;
let posSeq=1;

/* ---------------- icons ---------------- */
const ic=(d,extra='')=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${d}</svg>`;
const I={
  pen:ic('<path d="M3 18c4-1 5-8 9-8s4 5 9 1"/><circle cx="21" cy="11" r="1.8" fill="currentColor"/>'),
  move:ic('<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>'),
  undo:ic('<path d="M8 5L4 9l4 4"/><path d="M4 9h11a5 5 0 010 10h-4"/>'),
  clear:ic('<path d="M6 6l12 12M18 6L6 18"/>'),
  chev:ic('<path d="M6 9l6 6 6-6"/>'),
  warn:ic('<path d="M12 3l9.5 17h-19z"/><path d="M12 10v4M12 17.5v.1"/>'),
  trade:ic('<path d="M3 17l5-5 4 3 8-9"/><path d="M15 6h5v5"/>'),
  pos:ic('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18"/>'),
  prac:ic('<path d="M4 12a8 8 0 108-8"/><path d="M4 4v5h5"/>'),
  acct:ic('<circle cx="12" cy="9" r="4"/><path d="M4 20c1.5-4 4.5-5 8-5s6.5 1 8 5"/>'),
  sun:ic('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  moon:ic('<path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z"/>'),
  phone:ic('<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18.5h2"/>'),
  desk:ic('<rect x="2.5" y="4" width="19" height="12" rx="1.5"/><path d="M8 20h8M12 16v4"/>'),
  x:ic('<path d="M6 6l12 12M18 6L6 18"/>'),
  check:ic('<path d="M5 12l5 5 9-10"/>'),
  copy:ic('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 00-1-1H5a1 1 0 00-1 1v10a1 1 0 001 1h3"/>'),
  arrow:ic('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  eye:ic('<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>')
};
const ti=()=>`<span class="ti" aria-hidden="true">i</span>`;
const esc=s=>String(s).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;');

/* ---------------- trade inputs ---------------- */
const mk=()=>MARKETS[S.mkt];
const bal=()=>S.user?S.trading+(S.order&&S.order.status==='running'?S.order.c.coll:0):GUEST_BAL;
function tradeInput(){return {m:mk(),mode:S.input,path:S.path,dir:S.dir,horizon:S.horizon,conf:S.conf,budget:S.budget,entryMode:S.entryMode,exitMode:S.exitMode,lev:S.lev,balance:bal()}}
const P$=(v,dp)=>'$'+px(v,dp);

function tradeView(c,m){
  const V={ready:!!(c&&!c.tooFlat),flat:!!(c&&c.tooFlat)};
  if(!V.ready)return V;
  const up=c.g>0,dp=m.dp,inp=tradeInput();
  V.dirLabel=(up?'Long ':'Short ')+m.sym;
  V.levBadge=`${c.lev}× · ${money(c.E,0)}`;
  V.tipExpo=`Exposure ${money(c.E,0)} moves with ${m.sym}'s price. You put up ${money(c.coll)} as collateral (${c.lev}×). Gain and loss follow exposure, not collateral.`;
  V.collShort=money(c.coll,0);V.gainShort=sgn(c.net,0);V.lossShort='−'+money(c.loss,0);
  let why=inp.mode==='updown'?`Your confidence (${S.conf}%) puts ${money(c.risk,0)} of your ${money(S.budget,0)} budget at risk. `:'';
  why+=`Sized so closing at your planned exit loses about ${money(c.loss)} of your ${money(c.budget,0)} risk budget, fees included.`;
  if(c.exitMode==='wide')why+=' The wider exit means a smaller position.';
  if(c.cap==='vol')why+=` Capped at ${money(m.cap,0)}: bigger orders would move the price.`;
  if(c.cap==='bal')why+=' Limited by your trading balance.';
  V.tipCommit=`Collateral from your trading balance. ${why}`;
  V.tipTarget=`Estimated gain after fees and funding if ${m.sym} reaches ${P$(c.target,dp)}.`;
  V.tipExit=`Estimated loss if your planned exit at ${P$(c.stop,dp)} triggers. Fast moves can fill at a worse price, so this is not a guaranteed maximum.`;
  const rr=c.loss>0?Math.max(0,c.net)/c.loss:0;
  V.rr=rr.toFixed(1)+'×';V.tipRR=`If right, you gain about ${rr.toFixed(1)}× what you lose if your exit triggers. Estimates after costs.`;
  V.css={'--lp':(c.loss/(c.loss+Math.max(c.net,0))*100)+'%'};
  Object.assign(V.css,mapVars([c.liq,c.stop,c.entry,c.target]));
  V.mapF=px(c.liq,dp);V.mapS=px(c.stop,dp);V.mapE=px(c.entry,dp);V.mapT=px(c.target,dp);
  V.entryKind=c.entryMode==='dip'?'Entry · limit':'Entry · now';
  V.tipMap=`${c.entryMode==='dip'?`Limit order at ${P$(c.entry,dp)}, waits until the price gets there`:`Market order now, about ${P$(c.entry,dp)}`}. Planned exit ${P$(c.stop,dp)}. Takes profit at ${P$(c.target,dp)}. Forced close at ${P$(c.liq,dp)}: the venue would close the trade and keep the collateral.`;
  V.costs=money(c.fees+Math.max(0,c.funding));
  V.tipCosts=`Open and close fees ${money(c.fees)}. Funding over ${fmtDur(c.tEnd)} at the current rate: ${c.funding>=0?'about '+money(c.funding)+' paid':'about '+money(-c.funding)+' received'}. This can change. Next settlement 15:00. If the price stays flat you end at ${sgn(c.flat)}.`;
  if(inp.mode==='draw'){
    V.interpS=c.dip?`<i class="arw ${up?'dn':'up'}">${up?'↘':'↗'}</i>${P$(c.dip.p,dp)}<i class="arw ${up?'up':'dn'}">${up?'↗':'↘'}</i><b>${P$(c.target,dp)}</b><span class="when">${fmtDur(c.tEnd)}</span>`:`<i class="arw ${up?'up':'dn'}">${up?'↗':'↘'}</i><b>${P$(c.target,dp)}</b><span class="when">${fmtDur(c.tEnd)}</span>`;
    V.tipInterp=c.dip?`You expect ${m.sym} to ${up?'dip':'bounce'} to about ${P$(c.dip.p,dp)} first, then ${up?'reach':'fall to'} ${P$(c.target,dp)} in about ${fmtDur(c.tEnd)}.`:`You expect ${m.sym} to ${up?'rise':'fall'} to ${P$(c.target,dp)} in about ${fmtDur(c.tEnd)}.`;
  }else{
    V.interpS=`<i class="arw ${up?'up':'dn'}">${up?'↗':'↘'}</i><b>${up?'Up':'Down'}</b><span class="when">${fmtDur(c.tEnd)}</span>`;
    V.tipInterp=`Quick pick: ${up?'up':'down'} over ${fmtDur(c.tEnd)}. A typical move that long reaches about ${P$(c.target,dp)}.`;
  }
  V.conflict=!!(c.conflict&&inp.mode==='draw');
  V.dip=!!(c.dip&&inp.mode==='draw');
  if(c.dip){
    const cd=calc(inp,{entryMode:'dip'}),cw=calc(inp,{entryMode:'now',exitMode:'wide'}),ck=calc(inp,{entryMode:'now',exitMode:'tight'});
    V.fixDipN=money(cd.E,0);V.fixWideN=money(cw.E,0);V.keepN=money(ck.E,0);
    V.tipConflict=`Your trade could close during the ${up?'dip':'bounce'} you drew, before the move you expect. Planned exit ${P$(ck.stop,dp)} is reached around ${clock(c.conflict?c.conflict.a:0)}.`;
    V.tipFixDip=`Enter at ${P$(cd.entry,dp)} with a limit order. Position ${money(cd.E,0)}. If the price never gets there, nothing opens and nothing is spent.`;
    V.tipFixWide=`Exit at ${P$(cw.stop,dp)}, below your drawn ${up?'dip':'bounce'}. Position shrinks to ${money(cw.E,0)} so the loss at exit stays near ${money(cw.loss,0)}.`;
    V.tipKeep='Keep the trade as drawn. The dip may close it at your planned exit before the move you expect.';
  }
  const sig=signals(c,m),gs=sig.filter(s=>s.t==='g').reduce((a,s)=>a+s.l,0),rs=sig.filter(s=>s.t==='r').reduce((a,s)=>a+s.l,0);
  V.css['--sg']=(gs/(gs+rs)*100)+'%';
  V.sigLbl=gs>rs*1.4?'Mostly supports you':rs>gs*1.4?'Mostly against you':'Mixed signals';
  V.sigTiles=sig.map(s=>`<div class="sig ${s.t} l${s.l}" tabindex="0" data-tip="${esc(s.tip)} Strength ${s.l}/5." aria-label="${esc(s.h)}, ${s.t==='g'?'supports':'challenges'} your prediction, strength ${s.l} of 5"><span class="sh">${s.h}</span><span class="meter" aria-hidden="true">${[1,2,3,4,5].map(i=>`<i class="${i<=s.l?'f':''}"></i>`).join('')}</span></div>`).join('');
  V.target=P$(c.target,dp);V.timeS=fmtDur(c.tEnd);
  V.cta=S.user?`Open demo trade · ${money(c.coll,0)}`:'Sign in to open demo trade';
  V.why=why;
  return V;
}
function mapVars(pts,nowP){const all=nowP!=null?pts.concat([nowP]):pts,lo=Math.min(...all),hi=Math.max(...all),pos=p=>((p-lo)/(hi-lo||1)*100).toFixed(1)+'%';const o={'--xf':pos(pts[0]),'--xs':pos(pts[1]),'--xe':pos(pts[2]),'--xt':pos(pts[3])};if(nowP!=null)o['--xn']=pos(nowP);return o}

/* ---------------- chart ---------------- */
function smoothD(P){if(P.length<2)return'';let d=`M${P[0][0].toFixed(1)},${P[0][1].toFixed(1)}`;for(let i=0;i<P.length-1;i++){const p0=P[i-1]||P[i],p1=P[i],p2=P[i+1],p3=P[i+2]||p2;d+=`C${(p1[0]+(p2[0]-p0[0])/6).toFixed(1)},${(p1[1]+(p2[1]-p0[1])/6).toFixed(1)} ${(p2[0]-(p3[0]-p1[0])/6).toFixed(1)},${(p2[1]-(p3[1]-p1[1])/6).toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`}return d}
const lineD=P=>P.length?'M'+P.map(p=>p[0].toFixed(1)+','+p[1].toFixed(1)).join(' L'):'';
function tag(x,y,txt,cls,anchor='start'){const w=txt.length*6.4+14,h=19;const rx=anchor==='end'?x-w:anchor==='middle'?x-w/2:x;return `<g class="tag ${cls}"><rect x="${rx.toFixed(1)}" y="${(y-h/2).toFixed(1)}" width="${w.toFixed(1)}" height="${h}"/><text x="${(rx+7).toFixed(1)}" y="${(y+3.8).toFixed(1)}">${txt}</text></g>`}
function niceStep(span){const raw=span/5,p=Math.pow(10,Math.floor(Math.log10(raw)));for(const k of[1,2,2.5,5,10])if(raw<=k*p)return k*p;return 10*p}
function chart(svg,o){
  if(!svg)return;
  const W=svg.clientWidth,H=svg.clientHeight;if(!W||!H)return;
  svg.setAttribute('viewBox',`0 0 ${W} ${H}`);
  const small=!!o.small,tMin=o.tMin,tMax=o.tMax??6,m=o.m,P=m.price,dp=m.dp;
  const pl=small?8:12,pr=small?110:104,pb=small?20:28,pt=(small?26:28)+(o.padTop||0);
  const drafting=S.lock&&S.lock.id===svg.id;
  const pred=(drafting&&S.draft)?S.draft:(o.path||[]);
  const c=o.c&&!o.c.tooFlat?o.c:null;
  let lo,hi;
  if(drafting){lo=S.lock.lo;hi=S.lock.hi}else{
    const vals=o.hist.filter(h=>h.t>=tMin).map(h=>h.p).concat(pred.map(q=>q.p));
    if(o.actual)o.actual.forEach(q=>vals.push(q.p));
    if(c&&o.levels)vals.push(c.stop,c.entry,c.target);
    const room=o.room??.06,pad=P*.006;
    lo=Math.min(Math.min(...vals)-pad,P*(1-room));hi=Math.max(Math.max(...vals)+pad,P*(1+room*1.25));
  }
  const x=t=>pl+(t-tMin)/(tMax-tMin)*(W-pl-pr),y=p=>pt+(hi-p)/(hi-lo)*(H-pt-pb);
  const tOf=X=>tMin+(X-pl)/(W-pl-pr)*(tMax-tMin),pOf=Y=>hi-(Y-pt)/(H-pt-pb)*(hi-lo);
  svg._D={W,H,pl,pr,pt,pb,lo,hi,P,tMin,tMax,x,y,tOf,pOf};
  const nx=x(0),x1=W-pr,yb=H-pb;let s='';
  s+=`<defs><pattern id="hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" class="hatch-bg"/><line x1="0" y1="0" x2="0" y2="7" class="hatch-ln"/></pattern></defs>`;
  const invite=o.invite&&!pred.length;
  s+=`<rect class="c-future${invite?' invite':''}" x="${nx}" y="${pt}" width="${x1-nx}" height="${yb-pt}" rx="2"/>`;
  const tagYs=c&&o.levels?[c.target,c.entry,c.stop,c.liq].filter(v=>v>=lo&&v<=hi).map(y):[];
  const step=niceStep(hi-lo),sdp=step<1?(step<.1?2:1):0;
  s+='<g class="c-grid">';
  for(let p=Math.ceil(lo/step)*step;p<=hi;p+=step){const yy=y(p);s+=`<line x1="${pl}" x2="${x1}" y1="${yy}" y2="${yy}"/>`;if(!tagYs.some(ty=>Math.abs(ty-yy)<14)&&yy>pt+6&&yy<yb-4)s+=`<text class="c-axis" x="${x1+8}" y="${yy+3.5}">${px(p,sdp)}</text>`}
  s+='</g>';
  const ts=(tMax-tMin)>12?3:2;
  for(let t=Math.ceil(tMin/ts)*ts;t<=tMax;t+=ts){if(Math.abs(t)<1)continue;const xx=x(t);if(xx<pl+22||xx>x1-4)continue;s+=`<text class="c-axis" x="${xx}" y="${H-8}" text-anchor="middle">${clock(t,o.base)}</text>`}
  const hp=o.hist.filter(h=>h.t>=tMin-.25).map(h=>[x(Math.max(tMin,h.t)),y(h.p)]);
  s+=`<path class="c-histfill" d="${smoothD(hp)} L${nx},${yb} L${hp[0][0]},${yb}Z"/><path class="c-hist" d="${smoothD(hp)}"/>`;
  // fog (practice)
  if(o.fog!=null){const fx=x(Math.max(0,o.fog));if(fx<x1-1){s+=`<rect class="c-fog" x="${fx}" y="${pt}" width="${x1-fx}" height="${yb-pt}"/>`;if(!pred.length&&o.fog<=0)s+=`<text class="c-foglbl" x="${(fx+x1)/2}" y="${pt+18}" text-anchor="middle">FUTURE HIDDEN</text>`}}
  s+=`<line class="c-now" x1="${nx}" x2="${nx}" y1="${pt-4}" y2="${yb}"/>`+tag(nx,pt-14,(o.nowLabel||'Now')+' '+clock(0,o.base),'now','middle');
  if(invite){
    const sx=nx,sy=y(P),ex=x1-28,ey=y(P*1.045);const cx1=sx+(ex-sx)*.25,cx2=sx+(ex-sx)*.55;
    s+=`<path class="c-ghost" d="M${sx},${sy} C${cx1},${sy+60} ${cx2},${sy+40} ${(sx+ex)/2},${(sy+ey)/2+10} S${ex-30},${ey+6} ${ex},${ey}"/>`;
    s+=`<circle class="c-start" cx="${sx}" cy="${sy}" r="9"/><circle class="c-ghostpen" cx="${sx}" cy="${sy}" r="7"/>`;
    const tx=(nx+x1)/2,ty=Math.min(yb-40,y(P)+(yb-y(P))*.55);
    const fs=(x1-nx)<240?15:22;s+=`<text class="c-invite" style="font-size:${fs}px" x="${tx}" y="${ty}" text-anchor="middle">Draw your prediction</text><text class="c-invite2" x="${tx}" y="${ty+20}" text-anchor="middle">drag from Now →</text>`;
  }
  const rtags=[];
  if(c&&o.levels){
    const ex=c.entryMode==='dip'&&c.dip?x(c.dip.t):nx;
    s+=`<line class="c-entry" x1="${ex}" x2="${x1}" y1="${y(c.entry)}" y2="${y(c.entry)}"/><line class="c-stop" x1="${nx}" x2="${x1}" y1="${y(c.stop)}" y2="${y(c.stop)}"/><line class="c-target" x1="${nx}" x2="${x1}" y1="${y(c.target)}" y2="${y(c.target)}"/>`;
    rtags.push([y(c.target),'Target '+px(c.target,dp),'target'],[y(c.entry),'Entry '+px(c.entry,dp),'entry'],[y(c.stop),'Exit '+px(c.stop,dp),'stop']);
    if(c.conflict&&o.mode==='draw'&&!drafting){const xa=x(Math.max(0,c.conflict.a-.12)),xb=x(c.conflict.b+.12),ya=y(c.stop),yd=y(c.dip.p);s+=`<rect class="c-band" x="${xa}" y="${Math.min(ya,yd)-3}" width="${xb-xa}" height="${Math.abs(yd-ya)+6}" rx="3"/>`}
  }
  if(pred.length>1){const PP=pred.map(q=>[x(q.t),y(q.p)]);s+=drafting?`<path class="c-pred" d="${lineD(PP)}"/>`:`<path class="c-pred ${o.mode==='updown'?'implied':''} ${o.faint?'faint':''}" d="${smoothD(PP)}"/>`}
  if(o.actual&&o.actual.length>1){const AP=o.actual.map(q=>[x(q.t),y(q.p)]);s+=`<path class="c-actual" d="${lineD(AP)}"/>`;const L=AP[AP.length-1];s+=`<circle class="c-dot" cx="${L[0]}" cy="${L[1]}" r="5"/>`;rtags.push([L[1],px(o.actual[o.actual.length-1].p,dp),'act'])}
  if(o.marks)o.marks.forEach(mm=>{s+=`<g class="c-cross"><circle cx="${x(mm.t)}" cy="${y(mm.p)}" r="7"/>${mm.kind==='x'?`<path d="M${x(mm.t)-3},${y(mm.p)-3} L${x(mm.t)+3},${y(mm.p)+3} M${x(mm.t)+3},${y(mm.p)-3} L${x(mm.t)-3},${y(mm.p)+3}"/>`:''}</g>`});
  if(c&&o.mode==='draw'&&c.dip&&!drafting&&!small&&!o.actual)s+=`<circle class="c-dip" cx="${x(c.dip.t)}" cy="${y(c.dip.p)}" r="4.5"/><text class="c-diplbl" x="${x(c.dip.t)+12}" y="${y(c.dip.p)+16}">your ${c.g>0?'dip':'bounce'} ${px(c.dip.p,dp)}</text>`;
  if(c&&o.levels&&c.conflict&&o.mode==='draw'&&!drafting){const cx=x(c.conflict.a),cy=y(c.stop);s+=`<g class="c-cross"><circle cx="${cx}" cy="${cy}" r="8"/><path d="M${cx-3.5},${cy-3.5} L${cx+3.5},${cy+3.5} M${cx+3.5},${cy-3.5} L${cx-3.5},${cy+3.5}"/></g>`}
  if(o.handle&&pred.length>1&&!drafting){const e=pred[pred.length-1],hx=x(e.t),hy=y(e.p);s+=`<circle class="c-hring" cx="${hx}" cy="${hy}" r="${small?7:11}"/><circle class="c-hdot" cx="${hx}" cy="${hy}" r="${small?2.5:4}"/>`;if(!small)s+=tag(Math.min(hx,x1-70),hy-26<pt+12?hy+28:hy-26,`${P$(e.p,dp)} · ${clock(e.t,o.base)}`,'hd','middle')}
  rtags.sort((a,b)=>a[0]-b[0]);for(let i=1;i<rtags.length;i++)if(rtags[i][0]-rtags[i-1][0]<21)rtags[i][0]=rtags[i-1][0]+21;
  rtags.forEach(([ty,tx,cl])=>s+=tag(x1+4,ty,tx,cl));
  if(c&&o.levels){const off=c.g>0?c.liq<lo:c.liq>hi;s+=off?(small?"":tag(x1+4,c.g>0?yb-9:pt+9,(c.g>0?'↓ ':'↑ ')+'Forced '+px(c.liq,dp),'liq')):`<line class="c-stop" x1="${nx}" x2="${x1}" y1="${y(c.liq)}" y2="${y(c.liq)}" style="stroke-dasharray:2 3"/>`+tag(x1+4,y(c.liq),'Forced '+px(c.liq,dp),'liq')}
  if(S.readout&&S.readout.id===svg.id){const rx=x(S.readout.t),ry=y(S.readout.p);s+=`<line class="c-ro" x1="${rx}" x2="${rx}" y1="${pt}" y2="${yb}"/><line class="c-ro" x1="${nx}" x2="${x1}" y1="${ry}" y2="${ry}"/>`+tag(x1+4,ry,px(S.readout.p,dp),'ro')+tag(rx,yb-12,clock(S.readout.t,o.base)+' · '+fmtDur(S.readout.t),'ro','middle')}
  const co=o.callout;
  if(co){if(c&&c.conflict&&o.mode==='draw'&&!drafting){const cx=x(c.conflict.a),cy=y(c.stop),L=Math.max(pl+8,cx-280),T=Math.max(pt+6,cy-200);co.style.left=L+'px';co.style.top=T+'px';co.hidden=false;s+=`<path class="c-leader" d="M${L+230},${T+40} L${cx-6},${T+40} L${cx-6},${cy-10}"/>`}else co.hidden=true}
  svg.innerHTML=s;
}

/* ---------------- drawing ---------------- */
function toSvg(svg,e){const r=svg.getBoundingClientRect(),D=svg._D;return{x:(e.clientX-r.left)*D.W/r.width,y:(e.clientY-r.top)*D.H/r.height}}
function resample(pts,P){const end=pts[pts.length-1].t,step=.125,o=[];let j=0;for(let t=0;t<=end+1e-9;t+=step){while(j<pts.length-2&&pts[j+1].t<t)j++;const a=pts[j],b=pts[j+1]||a,u=b.t>a.t?clamp((t-a.t)/(b.t-a.t),0,1):0;o.push({t,p:a.p+(b.p-a.p)*u})}
  if(o[o.length-1].t<end-1e-6)o.push({t:end,p:pts[pts.length-1].p});
  let sm=o;for(let k=0;k<2;k++)sm=sm.map((q,i)=>i===0||i===sm.length-1?q:{t:q.t,p:(sm[i-1].p+2*q.p+sm[i+1].p)/4});
  sm[0].p=P;return sm.filter((q,i)=>i%2===0||i===sm.length-1).map(q=>({t:+q.t.toFixed(3),p:q.p}))}
function setEnd(path,nt,np,P){const e=path[path.length-1],t0=e.t,p0=e.p;const out=path.map(q=>{const u=q.t/t0;return{t:+(q.t*nt/t0).toFixed(3),p:q.p+(np-p0)*u*u}});out[0]={t:0,p:P};return out}
function attachDraw(svg,api){
  let drag=null;
  svg.addEventListener('pointerdown',e=>{
    if(!api.can())return;const D=svg._D;if(!D)return;const p=toSvg(svg,e),path=api.get();
    if(path.length>1){const en=path[path.length-1];if(Math.hypot(p.x-D.x(en.t),p.y-D.y(en.p))<26){api.before();drag='h';S.lock={id:svg.id,lo:D.lo,hi:D.hi};svg.setPointerCapture(e.pointerId);e.preventDefault();return}}
    if(S.tool!=='draw')return;
    if(p.x<D.x(0)-14||p.y>D.H-D.pb)return;
    e.preventDefault();svg.setPointerCapture(e.pointerId);drag='d';S.lock={id:svg.id,lo:D.lo,hi:D.hi};S.draft=[{t:0,p:D.P}];move(e);
  });
  const move=e=>{if(!drag)return;const D=svg._D,p=toSvg(svg,e);const t=clamp(D.tOf(p.x),0,D.tMax),pr=clamp(D.pOf(p.y),D.lo,D.hi);
    if(drag==='d'){const last=S.draft[S.draft.length-1];if(t>last.t+.02)S.draft.push({t,p:pr});S.readout={id:svg.id,t:Math.max(t,last.t),p:pr};api.redraw()}
    else{const nt=clamp(t,.5,D.tMax);api.set(setEnd(api.get(),nt,pr,D.P));S.readout={id:svg.id,t:nt,p:pr};api.change()}};
  svg.addEventListener('pointermove',move);
  const up=()=>{if(!drag)return;const kind=drag;drag=null;
    if(kind==='d'){const d=S.draft;if(d.length>3&&d[d.length-1].t>.4){api.before();api.set(resample(d,svg._D.P));api.committed&&api.committed()}else if(d.length<=3)toast('Drag further into the shaded area to draw a prediction')}
    S.lock=null;S.draft=null;S.readout=null;api.change()};
  svg.addEventListener('pointerup',up);svg.addEventListener('pointercancel',up);
  svg.addEventListener('pointerleave',()=>{if(!drag&&S.readout){S.readout=null;api.redraw()}});
}

/* ---------------- templates ---------------- */
function topbar(){
  const m=mk(),openN=S.positions.length;
  return `<header class="top">
   <div class="brand"><i aria-hidden="true"></i>easy.perp</div>
   <nav class="navtabs" aria-label="Sections">${navItems().map(([k,n])=>`<button data-act="tab" data-v="${k}" class="${S.tab===k?'on':''}" ${S.tab===k?'aria-current="page"':''}>${n}${k==='positions'&&openN?`<span class="cnt">${openN}</span>`:''}</button>`).join('')}</nav>
   ${S.tab==='trade'?`<button class="mkt" data-act="menu-mkt" aria-haspopup="true" aria-label="Change market, ${m.name}">${m.sym} <b>${P$(m.price,m.dp)}</b><span class="chg ${m.chg>=0?'g':'l'}">${m.chg>=0?'▲':'▼'} ${Math.abs(m.chg)}%</span>${I.chev}</button>`:`<span class="brand ttl" style="font-size:17px">${navItems().find(n=>n[0]===S.tab)[1]}</span>`}
   <div class="top-r">
    <span class="demo" data-tip="Every price, balance and fill here is simulated. No real funds move.">Demo</span>
    ${S.user?`<button class="balbtn" data-act="tab" data-v="account" data-tip="Trading balance: money available for demo trades. Your Solana wallet is separate."><small>Trading balance</small><b>${money(S.trading)}</b></button>`:`<button class="btn sm" data-act="signin">Sign in</button>`}
    <button class="ibtn" data-act="theme" aria-label="Switch to ${S.mode==='dark'?'light':'dark'} mode">${S.mode==='dark'?I.sun:I.moon}</button>
    <button class="ibtn devbtn ${S.device==='auto'?'auto':''}" data-act="device" aria-label="${S.device!=='auto'?'Show desktop layout':'Preview phone layout'}" data-tip="${S.device!=='auto'?'Back to full width':'Preview the phone layout'}">${S.device!=='auto'?I.desk:I.phone}</button>
   </div></header>`}
const navItems=()=>[['trade','Trade'],['positions','Positions'],['practice','Practice'],['account','Account']];
function tabbar(){const icons={trade:I.trade,positions:I.pos,practice:I.prac,account:I.acct};return `<nav class="tabbar" aria-label="Sections">${navItems().map(([k,n])=>`<button data-act="tab" data-v="${k}" class="${S.tab===k?'on':''}" ${S.tab===k?'aria-current="page"':''}>${icons[k]}${n}${k==='positions'&&S.positions.length?`<span class="cnt">${S.positions.length}</span>`:''}</button>`).join('')}</nav>`}
function toolsHTML(){return `
  <button class="tbtn draw" data-act="tool" data-v="draw" data-on="tool:draw" aria-label="Draw prediction">${I.pen}<span>Draw</span></button>
  <button class="tbtn" data-act="tool" data-v="move" data-on="tool:move" aria-label="Move chart">${I.move}<span>Move</span></button>
  <button class="tbtn" data-act="undo" data-dis="noundo" aria-label="Undo">${I.undo}<span>Undo</span></button>
  <button class="tbtn" data-act="clear" data-dis="nopath" aria-label="Clear and redraw">${I.clear}<span>Clear</span></button>`}
const metrics=(cls='')=>`<div class="kn ${cls}">
  <div tabindex="0" data-tipk="tipCommit"><small>You commit${ti()}</small><b data-b="collShort"></b></div>
  <div tabindex="0" data-tipk="tipTarget"><small>At target${ti()}</small><b class="g" data-b="gainShort"></b></div>
  <div tabindex="0" data-tipk="tipExit"><small>At exit${ti()}</small><b class="l" data-b="lossShort"></b></div></div>`;
const obar=()=>`<div class="obar" tabindex="0" data-tipk="tipRR"><div class="ob-track"><span class="ob-l"></span><span class="ob-g"></span><span class="ob-z"></span></div><div class="ob-cap"><span class="l">▼ Risk</span><span><b data-b="rr"></b> reward : risk${ti()}</span><span class="g">Reward ▲</span></div></div>`;
const pmap=(nowLbl)=>`<div class="pmap" tabindex="0" data-tipk="tipMap">
  <div class="pm-top"><span class="lbe"><small data-b="entryKind">Entry</small><b data-b="mapE"></b></span><span class="lbt"><small>Target</small><b data-b="mapT"></b></span></div>
  <div class="pm-track"><span class="pm-dash"></span><span class="pm-red"></span><span class="pm-grn"></span><i class="pm f"></i><i class="pm s"></i><i class="pm e"></i><i class="pm t"></i>${nowLbl?'<i class="pm n"></i>':''}</div>
  <div class="pm-bot"><span class="lbf"><small>Forced close</small><b data-b="mapF"></b></span><span class="lbs"><small>Exit</small><b data-b="mapS"></b></span></div></div>`;
function tradeScreen(){
  return `<div class="trade">
   <section class="panel cpanel" aria-label="Chart">
    <div class="chead">
     <div class="price" data-b="price">${P$(mk().price,mk().dp)}</div>
     <div class="tools" data-show="input:draw">${toolsHTML()}</div>
    </div>
    <div class="quickbar" data-show="input:updown">${I.trade}<span class="qtxt">Quick pick is on. Drawing gives you a more precise trade.</span><button class="btn sm on" data-act="input-draw">${I.pen} Draw instead</button></div>
    <div class="chartbox drawable"><svg id="ch-trade" role="img" aria-label="Price chart. Draw your prediction to the right of Now."></svg>
     <div class="callout" hidden><b tabindex="0" data-tipk="tipConflict">${I.warn.replace('<svg','<svg width="14" height="14"')} Exit inside your dip${ti()}</b><div class="acts"><button class="chip" data-act="entry" data-v="dip" data-tipk="tipFixDip">Wait for dip</button><button class="chip" data-act="exit" data-v="wide" data-tipk="tipFixWide">Wider exit</button></div></div></div>
    <div class="cfoot"><p class="ps" tabindex="0" data-tipk="tipInterp" data-show="ready" data-b="interpS"></p>
     <span class="muted" data-show="!ready&input:draw">Drag from the Now line into the shaded area. <button class="link" data-act="sample">See an example</button></span>
     <div class="q" data-show="dip"><span class="lbl">Enter</span><button class="chip" data-act="entry" data-v="now" data-on="entry:now" data-tip="Buy now at the market price.">Now</button><button class="chip" data-act="entry" data-v="dip" data-on="entry:dip" data-tipk="tipFixDip">At the dip</button></div></div>
   </section>
   <div class="mtools" data-show="input:draw">${toolsHTML()}</div>
   <aside class="panel rail ${S.sheetOpen?'open':''}" id="pv" aria-label="Trade preview">
    <button class="grab" data-act="sheet" aria-label="${S.sheetOpen?'Collapse':'Expand'} trade preview" data-show="ready"><i></i></button>
    <div class="pv-h"><span class="pill" data-b="dirLabel" data-show="ready"></span><span class="chipi" tabindex="0" data-tipk="tipExpo" data-show="ready"><span data-b="levBadge"></span>${ti()}</span><span class="lbl" data-show="!ready">Your trade</span><button class="ibtn x" data-act="sheet" aria-label="Collapse" style="margin-left:auto;width:36px;height:36px" data-showphone="1">${I.chev}</button></div>
    <div class="empty" data-show="!ready">
     <button class="pen" data-act="focus-draw" aria-label="Start drawing">${I.pen}</button>
     <div><div class="big" data-show="!flat">Draw where ${mk().sym} goes next</div><div class="big" data-show="flat">Draw a clearer move</div>
     <p class="muted sub" style="margin:6px 0 0">Your drawing becomes a trade you can review.</p><button class="link qp" data-act="quick" style="font-size:12px;min-height:28px">Not sure? Quick pick ↑ / ↓</button></div>
     <button class="link sub" data-act="quick" style="font-size:12.5px">Not sure? Quick pick ↑ / ↓</button>
    </div>
    <div class="pv-body" data-show="ready">
     <div class="mflag" data-show="ready" style="align-items:center;gap:8px;justify-content:space-between"><p class="ps" data-b="interpS" style="font-size:17px"></p><span class="cflag" data-show="conflict" tabindex="0" data-tipk="tipConflict">${I.warn} Exit in dip</span></div>
     ${metrics('big')}
     <div class="more" style="flex-direction:column;gap:16px">
      <div data-show="dip" style="display:flex;flex-direction:column;gap:8px"><div style="display:flex;align-items:center;gap:8px"><span class="cflag" data-show="conflict" tabindex="0" data-tipk="tipConflict">${I.warn} Exit inside your dip${ti()}</span><span class="lbl" data-show="!conflict">Entry and exit</span><span class="lbl" style="margin-left:auto">Position</span></div>
       <div class="opts"><button class="opt" data-act="entry" data-v="dip" data-on="entry:dip" data-tipk="tipFixDip"><span>Wait for dip</span><b data-b="fixDipN"></b></button><button class="opt" data-act="exit" data-v="wide" data-on="exit:wide" data-tipk="tipFixWide"><span>Wider exit</span><b data-b="fixWideN"></b></button><button class="opt" data-act="keep" data-on="exit:keep" data-tipk="tipKeep"><span>As drawn</span><b data-b="keepN"></b></button></div></div>
      ${obar()}${pmap(false)}
      <div class="costrow"><span class="chipi" tabindex="0" data-tipk="tipCosts">Costs <b data-b="costs"></b>${ti()}</span><span class="chipi" tabindex="0" data-tip="The simulated venue settles funding every hour. Rates can change before then.">Funding 15:00${ti()}</span></div>
      <button class="sigs-h" data-act="sigs" aria-expanded="${S.sigOpen}"><span class="lbl">Signals</span><span class="sb-track"><span></span></span><b data-b="sigLbl" style="font-size:13px"></b><span aria-hidden="true">${S.sigOpen?'–':'+'}</span></button>
      <div class="sigs" data-b="sigTiles" ${S.sigOpen?'':'hidden'}></div>
      <details class="adj"><summary>Adjust</summary><div class="adjgrid">
       <div class="step"><span class="lbl">Target</span><button data-act="tgt" data-v="-1" aria-label="Lower target">−</button><b data-b="target"></b><button data-act="tgt" data-v="1" aria-label="Raise target">+</button></div>
       <div class="step"><span class="lbl">Time</span><button data-act="time" data-v="-1" aria-label="Sooner">−</button><b data-b="timeS"></b><button data-act="time" data-v="1" aria-label="Later">+</button></div>
       <div class="step"><span class="lbl" tabindex="0" data-tip="The most you plan to lose if your exit triggers, fees included.">Risk budget${ti()}</span><button data-act="bud" data-v="-1" aria-label="Lower budget">−</button><b data-b="budget"></b><button data-act="bud" data-v="1" aria-label="Raise budget">+</button></div>
       <div class="step"><span class="lbl" tabindex="0" data-tip="More collateral moves the forced-close price further away. Gain and loss for the same price move stay the same.">Leverage${ti()}</span><div class="seg" role="group" aria-label="Leverage"><button data-act="lev" data-v="3" data-on="lev:3">3×</button><button data-act="lev" data-v="5" data-on="lev:5">5×</button><button data-act="lev" data-v="10" data-on="lev:10">10×</button></div></div>
       <button class="toggle" data-act="timed" aria-pressed="${S.timed}" data-tip="Off: the trade stays open until a price above is reached or you close it. On: it also closes at your prediction time."><span class="sw2"></span><span>Close at prediction time</span></button>
      </div></details>
     </div>
    </div>
    <div class="pv-foot" data-show="ready"><button class="btn pri" data-act="open-trade" data-b="cta"></button></div>
   </aside></div>`}

/* ---------------- positions ---------------- */
function positionsScreen(){
  if(!S.user)return `<div class="page"><div class="page-h"><h1>Positions</h1></div><div class="blank"><b>Sign in to open demo trades</b><span class="muted">You can draw and preview without signing in.</span><button class="btn pri" style="width:auto" data-act="signin">Sign in</button></div></div>`;
  return `<div class="page"><div class="page-h"><h1>Positions</h1><span class="chipi" data-tip="Demo time runs fast so you can watch a trade play out: 1 second ≈ 3 minutes.">Demo time ×180${ti()}</span></div>
   <div id="poslist"></div>
   <div class="page-h" style="margin-top:8px"><h1 style="font-size:19px">Receipts</h1></div>
   <div id="rcplist"></div></div>`}
function posCard(p){
  const m=MARKETS[p.sym];
  return `<article class="panel pcard" data-pid="${p.id}">
   <div class="pc-h"><span class="pill">${p.dir==='up'?'Long':'Short'} ${p.sym}</span><span class="chipi" data-tip="Exposure ${money(p.E,0)}, collateral ${money(p.coll)} at ${p.lev}×.">${p.lev}× · ${money(p.E,0)}${ti()}</span><span class="state live" data-pb="state" style="margin-left:auto"><i></i><span>Position open</span></span></div>
   <div class="pc-b">
    <div class="minichart"><svg id="pc-${p.id}" role="img" aria-label="Your drawn path, dashed, against the actual price"></svg></div>
    <div class="kn"><div tabindex="0" data-tip="Collateral moved from your trading balance."><small>Committed${ti()}</small><b>${money(p.coll,0)}</b></div><div tabindex="0" data-tip="What you would get if you closed now, after fees and funding so far. Estimate."><small>Net now${ti()}</small><b data-pb="net"></b></div><div tabindex="0" data-pb-tip="costs"><small>Costs paid${ti()}</small><b data-pb="paid"></b></div></div>
    ${pmap(true).replace(/data-b=/g,'data-pb=')}
    <div class="row" style="justify-content:space-between"><span class="mono muted" style="font-size:12px" data-pb="clock"></span><button class="btn sm" data-act="close-pos" data-v="${p.id}" data-pb-dis="1">Close position</button></div>
   </div></article>`}
let posKey='';
function renderPositions(){
  const list=$('#poslist'),rl=$('#rcplist');if(!list)return;
  const key=S.positions.map(p=>p.id).join(',')+'|'+S.receipts.length;
  if(key!==posKey){posKey=key;
    list.innerHTML=S.positions.length?`<div class="cards">${S.positions.map(posCard).join('')}</div>`:`<div class="blank"><b>No open trades</b><span class="muted">Draw a prediction to open one.</span><button class="btn pri" style="width:auto" data-act="tab" data-v="trade">${I.pen} Draw a prediction</button></div>`;
    rl.innerHTML=S.receipts.length?`<div class="rlist">${S.receipts.slice().reverse().map(r=>`<button class="rrow" data-act="receipt" data-v="${r.id}"><span class="pill">${r.dir==='up'?'Long':'Short'} ${r.sym}</span><span class="muted" style="font-size:13px">${r.reasonLbl} · ${r.closedClock}</span><b class="${r.net>=0?'g':'l'}" style="font-stretch:115%;font-size:16px">${sgn(r.net)}</b><span aria-hidden="true">›</span></button>`).join('')}</div>`:`<p class="muted" style="margin:0">Closed trades show a receipt here.</p>`;
  }
  S.positions.forEach(p=>{
    const card=list.querySelector(`[data-pid="${p.id}"]`);if(!card)return;
    const m=MARKETS[p.sym],nowP=p.actual[p.tick].p,gross=p.E*p.g*(nowP-p.entryPrice)/p.entryPrice,closeFee=p.E*FEE.taker,net=gross-p.feeOpen-closeFee-p.fundingPaid;
    const set=(k,v)=>{const el=card.querySelector(`[data-pb="${k}"]`);if(el&&el.innerHTML!==v)el.innerHTML=v};
    set('net',`<span class="${net>=0?'g':'l'}">${sgn(net,2)}</span>`);set('paid',money(p.feeOpen+Math.max(0,p.fundingPaid)));
    const ct=card.querySelector('[data-pb-tip="costs"]');ct.dataset.tip=`Open fee ${money(p.feeOpen)}. Funding ${p.fundingPaid>=0?'paid':'received'} so far ${money(Math.abs(p.fundingPaid))} over ${p.fundN} settlement${p.fundN===1?'':'s'}. Closing will add about ${money(closeFee)} in fees.`;
    set('mapE',px(p.entryPrice,m.dp));set('mapT',px(p.target,m.dp));set('mapS',px(p.stop,m.dp));set('mapF',px(p.liq,m.dp));set('entryKind','Entry');
    const vars=mapVars([p.liq,p.stop,p.entryPrice,p.target],nowP);for(const k in vars)card.style.setProperty(k,vars[k]);
    card.querySelector('.pmap').dataset.tip=`Now ${P$(nowP,m.dp)}. Entry ${P$(p.entryPrice,m.dp)}. Planned exit ${P$(p.stop,m.dp)}. Target ${P$(p.target,m.dp)}. Forced close ${P$(p.liq,m.dp)}.`;
    set('clock',`Opened ${clock(0,p.base)} · now ${clock(p.tNow,p.base)}`);
    const st=card.querySelector('[data-pb="state"]');const lbl=p.state==='exit'?'Exit submitted':'Position open';st.className='state '+(p.state==='exit'?'exit':'live');st.querySelector('span').textContent=lbl;
    const b=card.querySelector('[data-act="close-pos"]');b.disabled=p.state!=='open';b.textContent=p.state==='exit'?'Closing…':'Close position';
    chart($('#pc-'+p.id),{m:{price:p.entryPrice,dp:m.dp},hist:p.hist,tMin:-2,tMax:Math.max(6,p.path[p.path.length-1].t+.5),path:p.path,faint:true,actual:p.actual.slice(0,p.tick+1),c:p.levels,levels:true,mode:'pos',small:true,room:.02,base:p.base,nowLabel:'Open'});
  });
}

/* ---------------- practice ---------------- */
function scn(){return SCENARIOS[S.prac.i]}
function pracInput(){const s=scn();return {m:s,mode:'draw',path:S.prac.path,budget:50,entryMode:S.prac.entryMode,exitMode:S.prac.exitMode,lev:5,balance:1000}}
function pracOutcome(c,s){
  const A=s.actual,g=c.g;let filled=c.entryMode==='now'?0:null,exitT=null,exitP=null,reason='time';
  for(const q of A){if(filled===null){if(g*(q.p-c.entry)<=0)filled=q.t;continue}
    if(q.t<=filled)continue;
    if(g*(q.p-c.stop)<=0){exitT=q.t;exitP=c.stop;reason='exit';break}
    if(g*(q.p-c.target)>=0){exitT=q.t;exitP=c.target;reason='target';break}}
  if(filled===null)return {filled:null,net:0,reason:'nofill'};
  if(exitT===null){exitT=A[A.length-1].t;exitP=A[A.length-1].p}
  const gross=c.E*g*(exitP-c.entry)/c.entry,fees=c.E*(c.feeIn+FEE.taker),fund=c.E*s.fund*g*(exitT-filled);
  return {filled,exitT,exitP,reason,gross,fees,fund,net:gross-fees-fund};
}
function practiceScreen(){
  const s=scn();
  return `<div class="prac">
   <section class="panel cpanel" aria-label="Practice chart">
    <div class="chead"><div><div class="lbl">Practice · play money · ${s.date}</div><div class="price" style="font-size:26px">${s.sym} · ${s.title}</div></div>
     <div class="tools" data-show="pphase:draw">${toolsHTML().replace(/data-act="undo"/,'data-act="pundo"').replace(/data-act="clear"/,'data-act="pclear"').replace(/data-dis="noundo"/,'data-dis="pnoundo"').replace(/data-dis="nopath"/,'data-dis="pnopath"')}</div></div>
    <div class="chartbox drawable"><svg id="ch-prac" role="img" aria-label="Practice chart. The future is hidden until you reveal it."></svg></div>
    <div class="mtools" data-show="pphase:draw" style="border-top:0;padding:8px">${toolsHTML().replace(/data-act="undo"/,'data-act="pundo"').replace(/data-act="clear"/,'data-act="pclear"').replace(/data-dis="noundo"/,'data-dis="pnoundo"').replace(/data-dis="nopath"/,'data-dis="pnopath"')}</div>
   </section>
   <aside class="panel" style="display:flex;flex-direction:column;overflow:auto"><div class="pv-body" id="pracside"></div></aside></div>`}
function renderPracSide(){
  const el=$('#pracside');if(!el)return;const s=scn(),pr=S.prac,c=calc(pracInput());
  const score=`<div class="score"><div><small class="lbl">Streak</small><b>${pr.streak}</b></div><div><small class="lbl">Best</small><b>${pr.best}</b></div><div><small class="lbl">Played</small><b>${pr.played}</b></div></div>`;
  const scns=`<div class="scn">${SCENARIOS.map((x,i)=>`<button class="chip ${i===pr.i?'on':''}" data-act="pscn" data-v="${i}">${x.date} · ${x.sym}</button>`).join('')}</div>`;
  let body='';
  if(!c||c.tooFlat){body=`<div class="empty" style="padding:8px 0"><span class="pen" aria-hidden="true">${I.pen}</span><div class="big">Draw your call</div><p class="muted" style="margin:0">The future is hidden. Draw, review the trade, then reveal what happened.</p></div>`}
  else if(pr.phase==='draw'){
    const V=tradeViewFor(c,s);
    body=`${metricsStatic(c)}
     ${c.dip?`<div style="display:flex;flex-direction:column;gap:8px">${c.conflict?`<span class="cflag" tabindex="0" data-tip="${esc(V.tipConflict)}">${I.warn} Exit inside your dip${ti()}</span>`:''}<div class="opts">
       <button class="opt ${c.entryMode==='dip'?'on':''}" data-act="pentry" data-v="dip" data-tip="${esc(V.tipFixDip)}"><span>Wait for dip</span><b>${V.fixDipN}</b></button>
       <button class="opt ${c.exitMode==='wide'?'on':''}" data-act="pexit" data-v="wide" data-tip="${esc(V.tipFixWide)}"><span>Wider exit</span><b>${V.fixWideN}</b></button>
       <button class="opt ${c.entryMode==='now'&&c.exitMode==='tight'?'on':''}" data-act="pkeep" data-tip="${esc(V.tipKeep)}"><span>As drawn</span><b>${V.keepN}</b></button></div></div>`:''}
     <button class="btn pri" data-act="reveal">${I.eye} Reveal what happened</button>`;
  }else if(pr.phase==='reveal'){body=`${metricsStatic(c)}<button class="btn pri" disabled>Revealing…</button>`}
  else{
    const r=pr.result,o=r.o;
    const right=r.dirRight,hit=r.targetHit;
    body=`<div class="kn"><div><small>Direction</small><b class="${right?'g':'l'}">${right?'✓ Right':'✕ Wrong'}</b></div><div><small>Target</small><b class="${hit?'g':'l'}">${hit?'✓ Hit':'✕ Missed'}</b></div><div><small>Trade</small><b class="${o.net>=0?'g':'l'}">${o.reason==='nofill'?'No fill':sgn(o.net,0)}</b></div></div>
     <p style="margin:0;font-weight:600">${o.reason==='exit'?(right?'Your call was right, but the exit closed the trade first.':'The planned exit limited the loss.'):o.reason==='target'?'Target reached. The trade closed in profit.':o.reason==='nofill'?'The price never reached your entry, so nothing opened.':'Time ran out before either price was reached.'}</p>
     <p class="muted" style="margin:0;font-size:13px">${s.lesson}</p>
     <div class="lbl">Change one decision and replay</div>
     <div class="opts"><button class="opt ${pr.entryMode==='dip'?'on':''}" data-act="preplay" data-v="dip"><span>Wait for dip</span><b>Replay</b></button><button class="opt ${pr.exitMode==='wide'&&pr.entryMode==='now'?'on':''}" data-act="preplay" data-v="wide"><span>Wider exit</span><b>Replay</b></button><button class="opt ${pr.entryMode==='now'&&pr.exitMode==='tight'?'on':''}" data-act="preplay" data-v="keep"><span>As drawn</span><b>Replay</b></button></div>
     <div class="row"><button class="btn" data-act="predraw">${I.pen} Redraw</button><button class="btn" data-act="pnext">Next scenario ${I.arrow}</button></div>`;
  }
  el.innerHTML=`${scns}${score}${body}<p class="fine" style="text-align:left">Play money. Scores stay in practice and never touch your balance.</p>`;
}
function metricsStatic(c){return `<div class="kn big"><div tabindex="0" data-tip="Play-money collateral for this replay."><small>Commit${ti()}</small><b>${money(c.coll,0)}</b></div><div><small>At target</small><b class="g">${sgn(c.net,0)}</b></div><div><small>At exit</small><b class="l">−${money(c.loss,0)}</b></div></div>`}
function tradeViewFor(c,m){const inp=pracInput(),up=c.g>0,dp=m.dp;const cd=calc(inp,{entryMode:'dip'}),cw=calc(inp,{entryMode:'now',exitMode:'wide'}),ck=calc(inp,{entryMode:'now',exitMode:'tight'});
  return {fixDipN:money(cd.E,0),fixWideN:money(cw.E,0),keepN:money(ck.E,0),tipConflict:`Your trade could close during the ${up?'dip':'bounce'} you drew, before the move you expect.`,tipFixDip:`Limit entry at ${P$(cd.entry,dp)}. Nothing opens if the price never gets there.`,tipFixWide:`Exit at ${P$(cw.stop,dp)} with a smaller position.`,tipKeep:'Keep the tight exit as drawn.'}}
function drawPracChart(){
  const s=scn(),pr=S.prac,c=calc(pracInput());
  const showAct=pr.phase==='reveal'||pr.phase==='done';
  const act=showAct?s.actual.filter(q=>q.t<=pr.reveal):null;
  let marks=null;
  if(pr.phase==='done'&&pr.result&&pr.result.o.exitT!=null)marks=[{t:pr.result.o.exitT,p:pr.result.o.exitP,kind:pr.result.o.reason==='exit'?'x':'o'}];
  chart($('#ch-prac'),{m:s,hist:s.hist,tMin:isPhone()?-5:-10,path:pr.path,c,levels:!!c,mode:'draw',invite:pr.phase==='draw',handle:pr.phase==='draw',fog:showAct?pr.reveal:0,actual:act,marks,room:.06});
}

/* ---------------- account ---------------- */
function accountScreen(){
  if(!S.user)return `<div class="page"><div class="page-h"><h1>Account</h1></div><div class="blank"><b>Explore first, sign in when ready</b><span class="muted">Sign in creates a Solana wallet you own and adds demo funds.</span><button class="btn pri" style="width:auto" data-act="signin">Sign in</button></div>
   <div class="acct">${themePanel()}</div></div>`;
  return `<div class="page"><div class="page-h"><h1>Account</h1><span class="chipi">Demo trader · Google (simulated)</span></div>
  <div class="acct">
   <section class="panel"><h2>Solana wallet</h2><div class="bigv">${money(S.wallet.usdc)} <span style="font-size:14px">USDC</span></div>
    <div class="addr">${S.wallet.addr}<button class="ibtn" style="width:36px;height:36px" data-act="copy" aria-label="Copy wallet address">${I.copy}</button></div>
    <div class="row"><span class="chipi" tabindex="0" data-tip="This wallet was created for you at sign-in. You own it. Funds here are not used for trading until you move them.">You own this wallet${ti()}</span><span class="chipi" tabindex="0" data-tip="Recover access by signing in with the same Google account. You can also export the key to another wallet app (disabled in this demo).">Recovery${ti()}</span></div>
    <div class="row"><button class="btn sm" data-act="deposit">+ Deposit $100 demo</button><button class="btn sm" data-act="withdraw" ${S.wallet.usdc<1?'disabled':''}>Withdraw</button></div></section>
   <section class="panel"><h2>Trading balance</h2><div class="bigv">${money(S.trading)}</div>
    <div class="flow"><span>Wallet</span><i></i><span>Trading</span></div>
    <div class="row"><button class="btn sm" data-act="to-trading" ${S.wallet.usdc<1?'disabled':''}>Move $${Math.min(100,Math.floor(S.wallet.usdc))} in</button><button class="btn sm" data-act="to-wallet" ${S.trading<1?'disabled':''}>Move $${Math.min(100,Math.floor(S.trading))} out</button></div>
    <p class="muted" style="margin:0;font-size:12.5px">Open trades hold ${money(S.positions.reduce((a,p)=>a+p.coll,0))} as collateral.</p></section>
   <section class="panel"><h2>Trading defaults</h2>
    <div class="step"><span class="lbl">Risk budget</span><button data-act="bud" data-v="-1" aria-label="Lower">−</button><b>${money(S.budget,0)}</b><button data-act="bud" data-v="1" aria-label="Raise">+</button></div>
    <label class="lbl" for="venue">Execution venue</label><select class="select" id="venue" data-in="venue"><option value="sim">Simulated perp venue</option><option value="tbd" disabled>Live venue · to be chosen</option></select>
    <label class="lbl" for="chain">Settlement chain</label><select class="select" id="chain" data-in="chain"><option value="solana">Solana</option><option value="tbd" disabled>Other · configurable</option></select></section>
   ${themePanel()}
   <section class="panel"><h2>Demo controls</h2>
    <button class="toggle" data-act="failnext" aria-pressed="${S.failNext}"><span class="sw2"></span><span>Make the next order fail (to see refunds)</span></button>
    <div class="row"><button class="btn sm" data-act="reset">Reset demo</button><button class="btn sm" data-act="signout">Sign out</button></div></section>
  </div></div>`}
function themePanel(){return `<section class="panel"><h2>Appearance</h2><div class="seg" role="group" aria-label="Theme"><button data-act="setmode" data-v="dark" class="${S.mode==='dark'?'on':''}">Dark</button><button data-act="setmode" data-v="light" class="${S.mode==='light'?'on':''}">Light</button></div></section>`}

/* ---------------- overlays ---------------- */
function overlay(){
  let h='';
  if(S.menu==='mkt'){const b=$('.mkt');const r=b?b.getBoundingClientRect():{left:0,bottom:60},ar=$('.app').getBoundingClientRect(),sc=ar.width/$('.app').offsetWidth||1;
    h+=`<div class="scrim" data-act="close-menu" style="background:transparent"></div><div class="menu" role="menu" style="left:${(r.left-ar.left)/sc}px;top:${(r.bottom-ar.top)/sc+6}px">${Object.values(MARKETS).map(m=>`<button role="menuitem" data-act="set-mkt" data-v="${m.sym}" class="${m.sym===S.mkt?'on':''}">${m.sym} · ${m.name}<span>${P$(m.price,m.dp)}</span></button>`).join('')}</div>`}
  if(S.quick)h+=`<div class="scrim"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="qh"><div class="modal-h"><h2 id="qh">Quick pick</h2><button class="ibtn x" data-act="quick-close" aria-label="Close">${I.x}</button></div><div class="modal-b">
    <div class="ud-dir" role="group" aria-label="Direction"><button data-act="qdir" data-v="up" class="${S.dir==='up'?'on':''}">▲ Up</button><button data-act="qdir" data-v="down" class="${S.dir==='down'?'on':''}">▼ Down</button></div>
    <div class="rng"><span class="lbl">Over the next</span><div class="hz">${[[1,'1 hour'],[4,'4 hours'],[24,'1 day']].map(([v,n])=>`<button data-act="qhz" data-v="${v}" class="${S.horizon===v?'on':''}">${n}</button>`).join('')}</div></div>
    <div class="rng"><div class="rh"><label for="qconf" tabindex="0" data-tip="Your confidence scales how much of your budget is used, from half to all of it. Market conditions can still lower the size.">Your confidence${ti()}</label><span class="val" id="qconfv">${S.conf}%</span></div><input id="qconf" type="range" min="0" max="100" step="5" value="${S.conf}" data-in="conf" style="--p:${S.conf}%"><div class="ticks"><span>Unsure</span><span id="qeff">Uses ${money(S.budget*(.5+.5*S.conf/100),0)} of ${money(S.budget,0)}</span><span>Sure</span></div></div>
    <button class="btn pri" data-act="quick-use">Use quick pick</button>
    <button class="link" data-act="quick-draw" style="align-self:center">${I.pen.replace('<svg','<svg width="16" height="16"')} Draw instead for a more precise trade</button></div></div></div>`;
  if(S.order)h+=orderModal();
  if(S.receipt)h+=receiptModal(S.receipts.find(r=>r.id===S.receipt));
  if(S.onb!=null)h+=onbModal();
  if(S.toast)h+=`<div class="toast" role="status">${S.toast}</div>`;
  $('#ov').innerHTML=h;
}
const ORDER_STEPS=['Moving funds','Submitting order','Waiting to fill','Position open'];
function orderModal(){
  const o=S.order,c=o.c,m=MARKETS[o.sym];
  const stepsHTML=`<ol class="steps">${ORDER_STEPS.map((n,i)=>{let cls='todo',note='';
    if(o.status==='failed'&&i===o.failAt){cls='fail';note='Failed'}else if(i<o.step||o.status==='done')cls='done';else if(i===o.step&&o.status==='running')cls='now';
    if(i===0)note=note||`${money(c.coll)} to margin`;if(i===2&&c.entryMode==='dip'&&cls==='now')note=`Limit ${P$(c.entry,m.dp)}`;
    return `<li class="${cls}"><span class="dot">${cls==='done'?'✓':cls==='fail'?'!':i+1}</span>${n}<small>${note}</small></li>`}).join('')}${o.status==='failed'?`<li class="fail"><span class="dot">↩</span>Refunded<small>${money(c.coll)} back</small></li>`:''}</ol>`;
  let body;
  if(o.status==='confirm')body=`${metricsStatic(c)}
    <div class="kv"><span>Direction</span><span>${c.g>0?'Long':'Short'} ${o.sym}</span><span>Entry</span><span>${c.entryMode==='dip'?'Limit '+P$(c.entry,m.dp):'Market ~'+P$(c.entry,m.dp)}</span><span>Planned exit</span><span>${P$(c.stop,m.dp)}</span><span>Target</span><span>${P$(c.target,m.dp)}</span><span>Exposure</span><span>${money(c.E,0)} · ${c.lev}×</span><span>Est. costs to hold ${fmtDur(c.tEnd)}</span><span>${money(c.fees+Math.max(0,c.funding))}</span></div>
    <p class="fine" style="text-align:left;margin:0">Planned exits may fill at a different price. Funding can change.</p>
    <button class="btn pri" data-act="confirm">Confirm demo trade</button>`;
  else if(o.status==='running')body=`${stepsHTML}<button class="btn pri" disabled>Working… please wait</button><p class="fine">You can't submit twice. This order has ID ${o.key}.</p>`;
  else if(o.status==='failed')body=`${stepsHTML}<p style="margin:0;font-weight:600">The order didn't fill: the price moved past the 0.15% slippage limit. Your ${money(c.coll)} is back in your trading balance.</p><div class="row"><button class="btn pri" style="flex:1" data-act="retry">Retry</button><button class="btn" data-act="order-close">Edit trade</button></div>`;
  else body=`${stepsHTML}<p style="margin:0;font-weight:600">${c.g>0?'Long':'Short'} ${o.sym} is open at ${P$(o.fillPrice,m.dp)}.</p><div class="row"><button class="btn pri" style="flex:1" data-act="view-pos">View position</button><button class="btn" data-act="order-close">Draw another</button></div>`;
  return `<div class="scrim"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="oh"><div class="modal-h"><h2 id="oh">${o.status==='confirm'?'Confirm trade':o.status==='done'?'Order filled':o.status==='failed'?'Order failed':'Opening trade'}</h2>${o.status==='running'?'':`<button class="ibtn x" data-act="order-close" aria-label="Close">${I.x}</button>`}</div><div class="modal-b">${body}</div></div></div>`;
}
function receiptModal(r){
  if(!r)return'';const m=MARKETS[r.sym];
  return `<div class="scrim"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="rh"><div class="modal-h"><h2 id="rh">Receipt · ${r.dir==='up'?'Long':'Short'} ${r.sym}</h2><button class="ibtn x" data-act="receipt-close" aria-label="Close">${I.x}</button></div><div class="modal-b">
   <span class="state closed"><i></i>Position closed · ${r.reasonLbl}</span>
   <div class="minichart" style="height:140px;position:relative;border:var(--bw) solid var(--ink);border-radius:var(--r-m)"><svg id="rc-chart" style="position:absolute;inset:0;width:100%;height:100%"></svg></div>
   <div class="kv"><span>Entry → exit</span><span>${P$(r.entry,m.dp)} → ${P$(r.exit,m.dp)}</span><span>Exposure</span><span>${money(r.E,0)}</span></div>
   <div class="recon">
    <div><span>Price movement result</span><b class="${r.priceResult>=0?'g':'l'}">${sgn(r.priceResult)}</b></div>
    <div><span>Trading fees <span class="muted mono" style="font-size:11px">open ${money(r.feeOpen)} + close ${money(r.feeClose)}</span></span><b class="l">−${money(r.fees)}</b></div>
    <div><span>Funding ${r.funding>=0?'paid':'received'}</span><b class="${r.funding>0?'l':'g'}">${r.funding>0?'−':'+'}${money(Math.abs(r.funding))}</b></div>
    <div class="net"><span>Net result</span><b class="${r.net>=0?'g':'l'}">${sgn(r.net)}</b></div></div>
   <div class="kv"><span>Collateral returned</span><span>${money(r.coll)}</span><span>Plus net result</span><span>${sgn(r.net)}</span><span class="tot">To trading balance</span><span class="tot">${money(r.returned)} USDC</span></div>
  </div></div></div>`}
function onbModal(){
  const st=S.onb,dots=`<div class="onb-dots" aria-label="Step ${st+1} of 5">${[0,1,2,3,4].map(i=>`<i class="${i<=st?'on':''}"></i>`).join('')}</div>`;
  const steps=[
    ['Sign in',`<div class="onb-art">${I.pen.replace('<svg','<svg width="56" height="56"')}</div><p style="margin:0">Draw a prediction, get a trade you can understand.</p>
      <button class="btn pri" data-act="onb-google">Continue with Google</button><p class="fine">Simulated sign-in. This prototype doesn't contact Google or ask for a password.</p>`],
    ['Your wallet is ready',`<div class="onb-art" style="flex-direction:column;gap:6px;display:flex;align-items:center;justify-content:center"><span class="lbl">Solana wallet</span><span class="addr">${S.wallet.addr}</span></div>
      <div class="row"><span class="chipi">${I.check.replace('<svg','<svg width="14" height="14"')} You own it</span><span class="chipi" tabindex="0" data-tip="Sign in with the same Google account to recover it. Export the key from Account.">Recover with Google${ti()}</span></div>
      <button class="btn pri" data-act="onb-next">Next</button>`],
    ['Add demo funds',`<div class="flow"><span>Demo USDC</span><i></i><span>Wallet</span><i></i><span>Trading balance</span></div>
      <div class="choice" style="grid-template-columns:repeat(3,1fr)">${[250,500,1000].map(v=>`<button data-act="onb-fund" data-v="${v}" class="${(S.onbFund||500)===v?'on':''}">$${v}</button>`).join('')}</div>
      <button class="btn pri" data-act="onb-addfunds">Add ${money(S.onbFund||500,0)} demo USDC</button><p class="fine">Lands in your wallet, then moves to your trading balance. Withdraw any time in Account.</p>`],
    ['Choose a risk budget',`<p style="margin:0">The most you plan to lose on one trade if its exit triggers.</p>
      <div class="choice">${[10,25,50,100].map(v=>`<button data-act="onb-bud" data-v="${v}" class="${S.budget===v?'on':''}">$${v}</button>`).join('')}</div>
      <button class="btn pri" data-act="onb-next">Continue</button>`],
    ['Make your first prediction',`<div class="onb-art"><svg viewBox="0 0 200 100" width="200" height="100" aria-hidden="true"><path d="M10 70 L60 60 L90 72" fill="none" stroke="currentColor" stroke-width="2"/><line x1="90" x2="90" y1="10" y2="95" stroke="currentColor" stroke-width="1.5"/><path class="c-ghost" style="opacity:.6" d="M90 72 C110 90 130 80 150 50 S180 25 190 20"/></svg></div>
      <p style="margin:0">Drag from <b>Now</b> into the shaded area. The trade preview fills in as you draw.</p>
      <button class="btn pri" data-act="onb-done">${I.pen} Start drawing</button>`]
  ];
  const [t,b]=steps[st];
  return `<div class="scrim"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="onh"><div class="modal-h">${dots}<h2 id="onh" style="margin-left:6px">${t}</h2><button class="ibtn x" data-act="onb-close" aria-label="Close">${I.x}</button></div><div class="modal-b">${b}</div></div></div>`;
}

/* ---------------- render / update ---------------- */
const isPhone=()=>{const a=$('.app');return a&&a.clientWidth<720};
function render(){
  const app=$('.app');app.dataset.mode=S.mode;app.dataset.tool=S.tool;
  $('.stage').dataset.device=S.device;
  let scr='';
  if(S.tab==='trade')scr=tradeScreen();else if(S.tab==='positions')scr=positionsScreen();else if(S.tab==='practice')scr=practiceScreen();else scr=accountScreen();
  app.innerHTML=`${topbar()}<main class="main"><div class="screen" style="${S.tab==='trade'||S.tab==='practice'?'overflow:hidden':''}">${scr}</div></main>${tabbar()}<div id="ov"></div>`;
  posKey='';
  if(S.tab==='trade')attachDraw($('#ch-trade'),{can:()=>S.input==='draw',get:()=>S.path,set:p=>{S.path=p},before:()=>{S.undo.push({path:S.path,entryMode:S.entryMode,exitMode:S.exitMode})},redraw:drawTradeChart,change:update,committed:()=>{S.entryMode='now';S.exitMode='tight'}});
  if(S.tab==='practice')attachDraw($('#ch-prac'),{can:()=>S.prac.phase==='draw',get:()=>S.prac.path,set:p=>{S.prac.path=p},before:()=>{S.prac.undo.push(S.prac.path)},redraw:drawPracChart,change:()=>{renderPracSide();drawPracChart();updateDis()},committed:()=>{S.prac.entryMode='now';S.prac.exitMode='tight'}});
  ['venue','chain'].forEach(k=>{const el=$('#'+k);if(el)el.value=S[k]});
  update();overlay();
}
function drawTradeChart(){
  const c=calc(tradeInput()),m=mk();
  chart($('#ch-trade'),{m,hist:m.hist,tMin:isPhone()?-5:-12,path:S.input==='draw'?S.path:(c?c.path:[]),c,levels:!!(c&&!c.tooFlat),mode:S.input,invite:S.input==='draw',handle:S.input==='draw',callout:isPhone()?null:$('.callout')});
}
function updateDis(){
  $$('[data-dis]').forEach(b=>{const k=b.dataset.dis;b.disabled=k==='noundo'?!S.undo.length:k==='nopath'?!S.path.length:k==='pnoundo'?!S.prac.undo.length:k==='pnopath'?!S.prac.path.length:false});
}
function update(){
  const app=$('.app');app.dataset.tool=S.tool;
  updateDis();
  if(S.tab==='trade'){
    const m=mk(),c=calc(tradeInput()),V=tradeView(c,m);V.budget=money(S.budget,0);
    const ctx={V,c};
    $$('[data-b]',app).forEach(el=>{if(el.closest('#ov'))return;const v=V[el.dataset.b];if(v===undefined)return;if(el.innerHTML!==v)el.innerHTML=v});
    $$('[data-tipk]',app).forEach(el=>{const v=V[el.dataset.tipk]||'';el.dataset.tip=v});
    $$('[data-show]',app).forEach(el=>{el.hidden=!evalShow(el.dataset.show,ctx)});
    $$('[data-on]',app).forEach(el=>{const on=isOn(el.dataset.on,c);el.classList.toggle('on',on);el.setAttribute('aria-pressed',on)});
    $$('[data-showphone]',app).forEach(el=>el.hidden=!isPhone());
    const pv=$('#pv');if(pv&&V.css)for(const k in V.css)pv.style.setProperty(k,V.css[k]);
    if(pv)pv.classList.toggle('open',S.sheetOpen&&isPhone()&&V.ready);
    const sg=$('.sigs');if(sg)sg.hidden=!S.sigOpen;
    drawTradeChart();
  }
  if(S.tab==='positions')renderPositions();
  if(S.tab==='practice'){
    $$('[data-show]',app).forEach(el=>{el.hidden=!evalShow(el.dataset.show,{})});
    $$('[data-on]',app).forEach(el=>{const on=isOn(el.dataset.on,null);el.classList.toggle('on',on);el.setAttribute('aria-pressed',on)});
    renderPracSide();drawPracChart();
  }
}
function evalShow(expr,ctx){return expr.split('&').every(k=>{const neg=k[0]==='!',key=neg?k.slice(1):k;let v;const V=ctx.V||{};
  if(key.startsWith('input:'))v=S.input===key.slice(6);
  else if(key.startsWith('pphase:'))v=S.prac.phase===key.slice(7);
  else if(key==='ready')v=!!V.ready;else if(key==='flat')v=!!V.flat;
  else if(key==='conflict')v=!!V.conflict;else if(key==='dip')v=!!V.dip;
  else v=false;return neg?!v:v})}
function isOn(expr,c){const[k,v]=expr.split(':');
  if(k==='tool')return S.tool===v;if(k==='lev')return S.lev===+v;
  if(!c||c.tooFlat)return false;
  if(k==='entry')return c.entryMode===v;
  if(k==='exit')return v==='keep'?(c.entryMode==='now'&&c.exitMode==='tight'):c.exitMode===v;return false}

/* ---------------- order + live engine ---------------- */
function startOrder(){
  const c=calc(tradeInput());if(!c||c.tooFlat)return;
  if(!S.user){S.onb=0;S.pendingTrade=true;overlay();return}
  if(c.coll>S.trading){toast(`Not enough trading balance. Lower the risk budget or move funds in Account.`);return}
  S.order={status:'confirm',c,sym:S.mkt,path:S.path.slice(),key:'EP-'+Math.random().toString(36).slice(2,8).toUpperCase(),step:0};overlay();
}
function runOrder(){
  const o=S.order;if(!o||o.status==='running'||o.status==='done')return; // duplicate guard
  o.status='running';o.step=0;S.trading-=o.c.coll;refreshTop();overlay();
  const willFail=S.failNext;S.failNext=false;
  const advance=()=>{if(S.order!==o)return;
    if(willFail&&o.step===2){o.status='failed';o.failAt=2;S.trading+=o.c.coll;refreshTop();overlay();return}
    o.step++;if(o.step>=3){o.status='done';o.step=4;openPosition(o);overlay();return}
    overlay();setTimeout(advance,o.step===2&&o.c.entryMode==='dip'?1800:900)};
  setTimeout(advance,900);
}
function openPosition(o){
  const c=o.c,m=MARKETS[o.sym],id=posSeq++;
  const entry=c.entry,shift=entry-m.price;
  const path=o.path.length?o.path.map(q=>({t:q.t,p:q.p+shift})):c.path.map(q=>({t:q.t,p:q.p+shift}));
  const hist=m.hist.filter(h=>h.t>=-2.2).map(h=>({t:h.t,p:h.p+shift}));
  const p={id,sym:o.sym,dir:c.dir,g:c.g,entryPrice:entry,E:c.E,coll:c.coll,lev:c.lev,stop:c.stop,target:c.target,liq:c.liq,tEnd:c.tEnd,timed:S.timed,path,hist,feeOpen:c.feeOpen,fundingPaid:0,fundN:0,fund:m.fund,tNow:0,tick:0,state:'open',seed:1000+id*37,follow:.95,base:14*60+32,
    levels:{g:c.g,stop:c.stop,entry,target:c.target,liq:c.liq,entryMode:'now',tooFlat:false}};
  p.actual=makeActual(p);o.fillPrice=entry;S.positions.push(p);
  S.path=[];S.undo=[];S.entryMode='now';S.exitMode='tight';S.sheetOpen=false;
  refreshTop();if(S.tab==='trade')update();
}
function refreshTop(){const t=$('.top');if(t){t.outerHTML=topbar()}const tb=$('.tabbar');if(tb)tb.outerHTML=tabbar()}
function closePos(p,reason){
  if(p.state!=='open')return;p.state='exit';p.exitReason=reason;
  setTimeout(()=>{const exitP=reason==='exit'?p.stop:reason==='target'?p.target:p.actual[p.tick].p;
    const r=settle(p,exitP,reason);r.reasonLbl={exit:'Planned exit',target:'Target reached',manual:'You closed it',time:'Time exit'}[reason];r.closedClock=clock(p.tNow,p.base);r.base=p.base;r.hist=p.hist;
    S.receipts.push(r);S.trading+=r.returned;S.positions=S.positions.filter(x=>x!==p);
    refreshTop();toast(`${p.sym} trade closed · ${sgn(r.net)} <button class="link" data-act="receipt" data-v="${r.id}" style="color:inherit;min-height:0;margin-left:8px">Receipt</button>`,5000);
    if(S.tab==='positions')renderPositions();
  },1100);
}
let last=performance.now();
setInterval(()=>{const now=performance.now(),dt=(now-last)/1000;last=now;if(!S.positions.length)return;
  S.positions.forEach(p=>{if(p.state!=='open')return;
    const prevH=Math.floor(p.tNow);p.tNow=Math.min(7.9,p.tNow+dt*.05);p.tick=Math.min(p.actual.length-1,Math.floor(p.tNow*30));
    if(Math.floor(p.tNow)>prevH){p.fundingPaid+=p.E*p.fund*p.g;p.fundN++}
    const q=p.actual[p.tick].p;
    if(p.g*(q-p.stop)<=0)closePos(p,'exit');else if(p.g*(q-p.target)>=0)closePos(p,'target');else if(p.timed&&p.tNow>=p.tEnd)closePos(p,'time');
  });
  if(S.tab==='positions')renderPositions();
},250);

/* ---------------- toast / tooltips ---------------- */
let toastT;
function toast(msg,ms=3200){S.toast=msg;overlay();clearTimeout(toastT);toastT=setTimeout(()=>{S.toast=null;overlay()},ms)}
const tipEl=document.createElement('div');tipEl.className='tipbox';tipEl.setAttribute('role','tooltip');tipEl.hidden=true;
let tipFor=null;
function showTip(el){const t=el.dataset.tip;if(!t){hideTip();return}tipFor=el;tipEl.textContent=t;tipEl.hidden=false;
  const r=el.getBoundingClientRect(),w=tipEl.offsetWidth,h=tipEl.offsetHeight;let x=r.left+r.width/2-w/2;x=Math.max(8,Math.min(innerWidth-w-8,x));let y=r.bottom+8;if(y+h>innerHeight-8)y=r.top-h-8;tipEl.style.left=x+'px';tipEl.style.top=y+'px'}
function hideTip(){tipEl.hidden=true;tipFor=null}

/* ---------------- events ---------------- */
function tgtStep(){const m=mk();return m.price*.005}
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-act]');if(!b)return;const a=b.dataset.act,v=b.dataset.v;
  if(b.tagName==='A')e.preventDefault();
  hideTip();
  switch(a){
    case'tab':S.tab=v;S.menu=null;S.sheetOpen=false;render();return;
    case'theme':S.mode=S.mode==='dark'?'light':'dark';store.set('mode',S.mode);render();return;
    case'setmode':S.mode=v;store.set('mode',v);render();return;
    case'device':S.device=S.device==='auto'?'phone':'auto';render();return;
    case'menu-mkt':S.menu='mkt';overlay();return;
    case'close-menu':S.menu=null;overlay();return;
    case'set-mkt':S.mkt=v;S.menu=null;S.path=[];S.undo=[];S.entryMode='now';S.exitMode='tight';render();return;
    case'tool':S.tool=v;break;
    case'undo':{const u=S.undo.pop();if(u){S.path=u.path;S.entryMode=u.entryMode;S.exitMode=u.exitMode}break}
    case'clear':if(S.path.length){S.undo.push({path:S.path,entryMode:S.entryMode,exitMode:S.exitMode});S.path=[]}S.sheetOpen=false;break;
    case'sample':{const m=mk(),P=m.price,A=[[0,1],[.5,.988],[1.25,.9715],[2,.99],[3,1.0366],[4,1.0772]];S.undo.push({path:S.path,entryMode:S.entryMode,exitMode:S.exitMode});S.path=[];for(let t=0;t<=4.001;t+=.25)S.path.push({t,p:P*EP.cosI(A,t)});S.input='draw';break}
    case'focus-draw':S.tool='draw';S.input='draw';{const sv=$('#ch-trade');if(sv){sv.animate&&!RM&&sv.parentElement.animate([{outline:'3px solid var(--brand)'},{outline:'3px solid transparent'}],{duration:900});}}toast('Drag from the Now line into the shaded area');break;
    case'input-draw':case'quick-draw':S.input='draw';S.quick=false;S.tool='draw';overlay();break;
    case'quick':S.quick=true;overlay();return;
    case'quick-close':S.quick=false;overlay();return;
    case'qdir':S.dir=v;overlay();return;
    case'qhz':S.horizon=+v;overlay();return;
    case'quick-use':S.input='updown';S.quick=false;overlay();break;
    case'entry':S.entryMode=v;if(v==='dip')S.exitMode='tight';break;
    case'exit':S.exitMode=v;S.entryMode='now';break;
    case'keep':S.entryMode='now';S.exitMode='tight';break;
    case'sheet':S.sheetOpen=!S.sheetOpen;break;
    case'sigs':S.sigOpen=!S.sigOpen;b.setAttribute('aria-expanded',S.sigOpen);b.lastElementChild.textContent=S.sigOpen?'–':'+';break;
    case'tgt':if(S.input==='draw'&&S.path.length>1){S.undo.push({path:S.path,entryMode:S.entryMode,exitMode:S.exitMode});const e2=S.path[S.path.length-1];S.path=setEnd(S.path,e2.t,e2.p+(+v)*tgtStep(),mk().price)}else toast('In quick pick the target follows your direction and time');break;
    case'time':if(S.input==='draw'&&S.path.length>1){S.undo.push({path:S.path,entryMode:S.entryMode,exitMode:S.exitMode});const e3=S.path[S.path.length-1];S.path=setEnd(S.path,clamp(e3.t+(+v)*.5,.5,6),e3.p,mk().price)}else{const hs=[1,4,24],i=clamp(hs.indexOf(S.horizon)+(+v),0,2);S.horizon=hs[i]}break;
    case'bud':{const bs=[10,25,50,75,100,150,200],i=clamp(bs.indexOf(S.budget)+(+v),0,bs.length-1);S.budget=bs[i<0?2:i];if(S.tab==='account'){render();return}break}
    case'lev':S.lev=+v;break;
    case'timed':S.timed=!S.timed;b.setAttribute('aria-pressed',S.timed);break;
    case'open-trade':startOrder();return;
    case'confirm':runOrder();return;
    case'retry':if(S.order){S.order.status='confirm';S.order.key='EP-'+Math.random().toString(36).slice(2,8).toUpperCase();runOrder()}return;
    case'order-close':S.order=null;overlay();update();return;
    case'view-pos':S.order=null;S.tab='positions';render();return;
    case'close-pos':{const p=S.positions.find(x=>x.id===+v);if(p)closePos(p,'manual');renderPositions();return}
    case'receipt':S.receipt=+v;S.toast=null;overlay();setTimeout(()=>{const r=S.receipts.find(x=>x.id===+v);if(r)chart($('#rc-chart'),{m:{price:r.entry,dp:MARKETS[r.sym].dp},hist:r.hist,tMin:-2,tMax:Math.max(6,r.path[r.path.length-1].t+.5),path:r.path,faint:true,actual:r.actual,c:{g:r.dir==='up'?1:-1,stop:r.stop,entry:r.entry,target:r.target,liq:r.entry,entryMode:'now'},levels:false,small:true,room:.02,base:r.base,nowLabel:'Open',mode:'pos'})},0);return;
    case'receipt-close':S.receipt=null;overlay();return;
    case'signin':S.onb=0;overlay();return;
    case'onb-close':S.onb=null;S.pendingTrade=false;overlay();return;
    case'onb-google':S.user={name:'Demo trader'};S.onb=1;refreshTop();overlay();return;
    case'onb-next':S.onb++;overlay();return;
    case'onb-fund':S.onbFund=+v;overlay();return;
    case'onb-addfunds':{const amt=S.onbFund||500;S.wallet.usdc+=amt;overlay();setTimeout(()=>{S.wallet.usdc-=amt;S.trading+=amt;S.onb=3;refreshTop();overlay();toast(`${money(amt,0)} demo USDC moved to your trading balance`)},700);return}
    case'onb-bud':S.budget=+v;overlay();return;
    case'onb-done':S.onb=null;S.tab='trade';S.tool='draw';S.input='draw';render();if(S.pendingTrade&&S.path.length){S.pendingTrade=false;startOrder()}return;
    case'copy':try{navigator.clipboard.writeText(S.wallet.addr).then(()=>toast('Address copied'),()=>toast('Copy blocked here. Select the address instead.'))}catch(err){toast('Copy blocked here. Select the address instead.')}return;
    case'deposit':S.wallet.usdc+=100;toast('$100 demo USDC added to your wallet');render();return;
    case'withdraw':{const amt=Math.min(100,S.wallet.usdc);S.wallet.usdc-=amt;toast(`${money(amt,0)} sent out of the demo wallet`);render();return}
    case'to-trading':{const amt=Math.min(100,Math.floor(S.wallet.usdc));S.wallet.usdc-=amt;S.trading+=amt;render();return}
    case'to-wallet':{const amt=Math.min(100,Math.floor(S.trading));S.trading-=amt;S.wallet.usdc+=amt;render();return}
    case'failnext':S.failNext=!S.failNext;b.setAttribute('aria-pressed',S.failNext);return;
    case'reset':case'signout':S.user=null;S.trading=0;S.wallet.usdc=0;S.positions=[];S.receipts=[];S.path=[];S.undo=[];S.tab='trade';render();toast(a==='reset'?'Demo reset':'Signed out');return;
    /* practice */
    case'pundo':{const u=S.prac.undo.pop();if(u)S.prac.path=u;break}
    case'pclear':S.prac.undo.push(S.prac.path);S.prac.path=[];break;
    case'pentry':S.prac.entryMode='dip';S.prac.exitMode='tight';break;
    case'pexit':S.prac.exitMode='wide';S.prac.entryMode='now';break;
    case'pkeep':S.prac.entryMode='now';S.prac.exitMode='tight';break;
    case'pscn':S.prac.i=+v;S.prac.path=[];S.prac.undo=[];S.prac.phase='draw';S.prac.reveal=0;render();return;
    case'pnext':S.prac.i=(S.prac.i+1)%SCENARIOS.length;S.prac.path=[];S.prac.undo=[];S.prac.phase='draw';S.prac.reveal=0;render();return;
    case'predraw':S.prac.phase='draw';S.prac.reveal=0;S.prac.path=[];render();return;
    case'reveal':reveal();return;
    case'preplay':if(v==='dip'){S.prac.entryMode='dip';S.prac.exitMode='tight'}else if(v==='wide'){S.prac.exitMode='wide';S.prac.entryMode='now'}else{S.prac.entryMode='now';S.prac.exitMode='tight'}reveal();return;
    default:return;
  }
  update();
});
function reveal(){
  const pr=S.prac,s=scn(),c=calc(pracInput());if(!c||c.tooFlat)return;
  pr.phase='reveal';pr.reveal=0;update();
  const o=pracOutcome(c,s),end=s.actual[s.actual.length-1];
  const finish=()=>{pr.phase='done';pr.reveal=6;
    const dirRight=c.g*(end.p-s.price)>0,targetHit=s.actual.some(q=>c.g*(q.p-c.target)>=0);
    pr.played++;if(o.net>0){pr.streak++;pr.best=Math.max(pr.best,pr.streak)}else pr.streak=0;
    pr.result={o,dirRight,targetHit};update()};
  if(RM){finish();return}
  const t0=performance.now();const step=()=>{const k=Math.min(1,(performance.now()-t0)/2600);pr.reveal=6*k;drawPracChart();if(k<1)requestAnimationFrame(step);else finish()};requestAnimationFrame(step);
}
document.addEventListener('input',e=>{const el=e.target.closest('[data-in]');if(!el)return;const k=el.dataset.in;
  if(k==='conf'){S.conf=+el.value;el.style.setProperty('--p',S.conf+'%');const v=$('#qconfv');if(v)v.textContent=S.conf+'%';const q=$('#qeff');if(q)q.textContent=`Uses ${money(S.budget*(.5+.5*S.conf/100),0)} of ${money(S.budget,0)}`;if(S.input==='updown')update()}
  else S[k]=el.value});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){hideTip();if(S.menu||S.quick||S.receipt){S.menu=null;S.quick=false;S.receipt=null;overlay()}}});
document.addEventListener('pointerover',e=>{if(e.pointerType==='touch')return;const el=e.target.closest('[data-tip]');if(el&&el!==tipFor)showTip(el);else if(!el&&tipFor)hideTip()});
document.addEventListener('focusin',e=>{const el=e.target.closest('[data-tip]');el?showTip(el):hideTip()});
document.addEventListener('pointerdown',e=>{if(e.pointerType!=='touch')return;const el=e.target.closest('[data-tip]');if(el&&!el.matches('button'))showTip(el);else hideTip()});

/* ---------------- boot ---------------- */
document.addEventListener('DOMContentLoaded',()=>{
  document.body.appendChild(tipEl);
  let lastW=0;new ResizeObserver(()=>{const w=$('.app').clientWidth;if(Math.abs(w-lastW)>1){lastW=w;if(S.tab==='trade'||S.tab==='practice')update()}}).observe($('.app'));
  render();
  window.__ep=S;
  const m=location.hash.match(/shot=([\w,-]+)/);if(m)applyShot(m[1].split(','));
});
/* Screenshot / QA hook: #shot=light,phone,signed,drawn,order,filling,pos,receipt,prac,pracdone,onb2,quick,sheet,updown */
function sample(){const P=mk().price,A=[[0,1],[.5,.988],[1.25,.9715],[2,.99],[3,1.0366],[4,1.0772]];S.path=[];for(let t=0;t<=4.001;t+=.25)S.path.push({t,p:P*EP.cosI(A,t)})}
function applyShot(list){
  const has=k=>list.includes(k);
  if(has('light'))S.mode='light';
  if(has('phone'))S.device='phone';
  if(has('phone360'))S.device='phone360';
  if(has('signed')||has('pos')||has('receipt')||has('order')||has('filling')){S.user={name:'Demo trader'};S.trading=500}
  if(has('drawn')||has('order')||has('filling')||has('pos')||has('receipt'))sample();
  if(has('wide'))S.exitMode='wide';
  if(has('sigs'))S.sigOpen=true;
  if(has('updown')){S.input='updown'}
  render();
  if(has('sheet')){S.sheetOpen=true;update()}
  if(has('quick')){S.quick=true;overlay()}
  if(has('order'))startOrder();
  if(has('filling')){startOrder();S.order.status='running';S.order.step=2;S.trading-=S.order.c.coll;refreshTop();overlay()}
  if(has('pos')||has('receipt')){startOrder();const o=S.order;S.trading-=o.c.coll;o.status='done';openPosition(o);S.order=null;const p=S.positions[0];p.tNow=1.6;p.tick=48;p.fundingPaid=p.E*p.fund*p.g;p.fundN=1;S.tab='positions';
    if(has('receipt')){p.tNow=2.1;p.tick=63;const r=settle(p,p.actual[p.tick].p,'manual');r.reasonLbl='You closed it';r.closedClock=clock(p.tNow,p.base);r.base=p.base;r.hist=p.hist;S.receipts.push(r);S.trading+=r.returned;S.positions=[]}
    render();if(has('receipt'))document.querySelector('[data-act="receipt"]')?.click();
    if(has('pos'))S.positions.forEach(p=>p.state='open'),S.positions[0]&&(S.positions[0].tNow=1.6)}
  if(has('prac')||has('pracdone')){S.tab='practice';render();const s=SCENARIOS[0],P=s.price,A=[[0,1],[.6,.99],[1.4,.975],[2.4,1.0],[4,1.06]];S.prac.path=[];for(let t=0;t<=4.001;t+=.25)S.prac.path.push({t,p:P*EP.cosI(A,t)});update();if(has('pracdone'))reveal()}
  const ob=list.find(k=>/^onb\d$/.test(k));if(ob){S.onb=+ob.slice(3);if(S.onb>0)S.user={name:'Demo trader'};overlay()}
}
})();
