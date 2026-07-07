import fs from 'fs';

// ---- load region base + sample ----
const csv = fs.readFileSync('crb_region_base.csv', 'utf8').trim().split(/\r?\n/);
const head = csv[0].split(',');
const ZIP = {};
for (let i = 1; i < csv.length; i++) {
  const c = csv[i].split(',');
  const o = {}; head.forEach((h, j) => o[h] = c[j]);
  ZIP[o.zip5] = { mz: o.microzone, pool: o.pool, sub: o.subzone, beh: o.behavior, lat: o.lat===''||o.lat==null?null:+o.lat, lng: o.lng===''||o.lng==null?null:+o.lng };
}
const { counts } = JSON.parse(fs.readFileSync('_sample_counts.json', 'utf8'));

// ---- algorithm (mirror of crb_routing_tool.html) ----
function dist(a,b){const dy=a.lat-b.lat,dx=(a.lng-b.lng)*Math.cos((a.lat+b.lat)/2*Math.PI/180);return dy*dy+dx*dx;}
function centroid(items){let la=0,ln=0,w=0;for(const it of items){if(it.lat==null)continue;la+=it.lat*it.vol;ln+=it.lng*it.vol;w+=it.vol;}return w?{lat:la/w,lng:ln/w}:{lat:null,lng:null};}
const DEPOT={NJ:{lat:40.486,lng:-74.452},DMV:{lat:39.2904,lng:-76.6122}};
function hav(a,b){if(!a||!b||a.lat==null||b.lat==null)return 0;const R=3958.8,toR=Math.PI/180;const dLat=(b.lat-a.lat)*toR,dLng=(b.lng-a.lng)*toR,la1=a.lat*toR,la2=b.lat*toR;const h=Math.sin(dLat/2)**2+Math.cos(la1)*Math.cos(la2)*Math.sin(dLng/2)**2;return 2*R*Math.asin(Math.min(1,Math.sqrt(h)));}
function rdist(a,b){return hav(a,b)*1.3;}
function recompute(r){r.c=centroid(r.mzs);r.vol=r.mzs.reduce((a,b)=>a+b.vol,0);}
function pathDist(depot,arr){if(!arr.length)return 0;let d=rdist(depot,arr[0]);for(let i=0;i<arr.length-1;i++)d+=rdist(arr[i],arr[i+1]);return d+rdist(arr[arr.length-1],depot);}
function twoOpt(depot,arr){const n=arr.length;let improved=true,guard=0;while(improved&&guard++<60){improved=false;for(let i=1;i<n-1;i++)for(let j=i+1;j<n;j++){const a=arr[i-1],b=arr[i],c=arr[j],e=(j+1<n)?arr[j+1]:depot;if(rdist(a,c)+rdist(b,e)+1e-9<rdist(a,b)+rdist(c,e)){let lo=i,hi=j;while(lo<hi){const t=arr[lo];arr[lo]=arr[hi];arr[hi]=t;lo++;hi--;}improved=true;}}}return arr;}
function routeTour(route){const depot=DEPOT[route.mzs[0].pool]||DEPOT.NJ;let rem=route.mzs.filter(m=>m.lat!=null);if(!rem.length)return {seq:route.mzs.map(m=>m.id),dist:0};const tour=[];let cur=depot;while(rem.length){let bi=0,bd=Infinity;for(let i=0;i<rem.length;i++){const dd=rdist(cur,rem[i]);if(dd<bd){bd=dd;bi=i;}}cur=rem[bi];tour.push(cur);rem=rem.filter((_,i)=>i!==bi);}if(tour.length>3)twoOpt(depot,tour);return {seq:tour.map(m=>m.id),dist:pathDist(depot,tour)};}
function routeZips(route){const depot=DEPOT[route.mzs[0].pool]||DEPOT.NJ;let rem=[];route.mzs.forEach(m=>m.zips.forEach(z=>{if(z.lat!=null)rem.push(z);}));if(!rem.length)return {zips:[],dist:0};const tour=[];let cur=depot;while(rem.length){let bi=0,bd=Infinity;for(let i=0;i<rem.length;i++){const dd=rdist(cur,rem[i]);if(dd<bd){bd=dd;bi=i;}}cur=rem[bi];tour.push(cur);rem.splice(bi,1);}if(tour.length>3)twoOpt(depot,tour);return {zips:tour,dist:pathDist(depot,tour)};}
function spanFromZips(zips){if(!zips||zips.length<2)return 0;let d=0;for(let i=0;i<zips.length-1;i++)d+=rdist(zips[i],zips[i+1]);return d;}
function tourMiles(mzs){return spanFromZips(routeZips({mzs}).zips);}
function mzSpanMi(mzs){if(!mzs||mzs.length<2)return 0;let mx=0;for(let i=0;i<mzs.length;i++)for(let j=i+1;j<mzs.length;j++){const d=rdist(mzs[i],mzs[j]);if(d>mx)mx=d;}return mx;}
function fitsMi(mzs,P){return !P.maxMi||P.maxMi<=0||tourMiles(mzs)<=P.maxMi;}
function fitsSpan(mzs,P){return !P.maxSpanMi||P.maxSpanMi<=0||mzSpanMi(mzs)<=P.maxSpanMi;}
function fitsRoute(mzs,P){return fitsMi(mzs,P)&&fitsSpan(mzs,P);}
function shipFloor(P){return Math.max(0,P.min-(P.minTol||0));}
function isShippable(vol,P){return vol>=shipFloor(P);}
function depDistM(m){return rdist(m,DEPOT[m.pool]||DEPOT.NJ);}
function canPairToMin(m,peers,P){for(const o of peers){if(o===m)continue;if(rdist(m,o)>P.maxSpanMi)continue;if(m.vol+o.vol>=P.min&&m.vol+o.vol<=P.max)return true;}return false;}
function shouldWarehouseHold(m,peers,P){
  if(!P.holdDepotMi||P.holdDepotMi<=0||m.beh==='locked')return false;
  if(m.vol>=P.min)return false;
  if(m.sub==='NYC'&&m.vol<P.min){
    const nycVol=peers.filter(o=>o.sub==='NYC').reduce((a,o)=>a+o.vol,0);
    if(nycVol>=P.min)return false;
    return true;
  }
  const dd=depDistM(m);
  if(dd>=P.holdDepotMi&&!canPairToMin(m,peers,P))return true;
  if((m.id==='DL01'||m.id.startsWith('PH'))&&dd>=55&&!canPairToMin(m,peers,P))return true;
  return false;
}
function preHoldRemote(list,P){const held=[],pack=[];for(const m of list){if(shouldWarehouseHold(m,list,P))held.push(m);else pack.push(m);}return {held,pack};}
function extractWarehouseHold(routes,P){
  const held=[],kept=[];
  for(const r of routes){if(r.locked||r.vol>=P.min){kept.push(r);continue;}const maxDep=Math.max(...r.mzs.map(depDistM));const wh=r.mzs.length===1?shouldWarehouseHold(r.mzs[0],r.mzs,P):(P.holdDepotMi>0&&maxDep>=P.holdDepotMi);if(wh)held.push(...r.mzs);else kept.push(r);}
  return {routes:kept,held};
}
function dedupeHeld(arr){const s=new Set(),out=[];for(const m of arr){if(!s.has(m.id)){s.add(m.id);out.push(m);}}return out;}
function splitRemoteFromDelivery(routes,P){
  if(!P.holdDepotMi||P.holdDepotMi<=0)return {routes,held:[]};
  const held=[],kept=[];
  for(const r of routes){
    if(r.locked||!r.mzs.length){kept.push(r);continue;}
    let mzs=r.mzs.slice(),vol=r.vol;const peeled=[];
    for(let guard=0;guard<50;guard++){
      if(vol<shipFloor(P))break;
      if(mzs.length<=1){const m=mzs[0];if(depDistM(m)>=P.holdDepotMi)peeled.push(mzs.pop()),vol=0;break;}
      const overSpan=P.maxSpanMi>0&&mzSpanMi(mzs)>P.maxSpanMi;
      let pick=-1,bestScore=-1;
      for(let i=0;i<mzs.length;i++){
        const m=mzs[i],dd=depDistM(m);const after=vol-m.vol;
        if(after>0&&after<shipFloor(P))continue;
        let score=-1;
        if(dd>=P.holdDepotMi)score=dd+1000;
        else if(overSpan){const others=mzs.filter((_,j)=>j!==i);score=Math.max(...others.map(o=>rdist(m,o)));}
        if(score>bestScore){bestScore=score;pick=i;}
      }
      if(pick<0)break;
      peeled.push(mzs.splice(pick,1)[0]);vol=mzs.reduce((a,b)=>a+b.vol,0);
    }
    if(peeled.length)held.push(...peeled);
    if(mzs.length){r.mzs=mzs;r.vol=vol;recompute(r);kept.push(r);}
  }
  return {routes:kept,held};
}
function farthestSeeds(list,K){if(K>=list.length)return list.slice();const gc=centroid(list);let pool=list.slice();let first=pool.reduce((p,c)=>hav(c,gc)>hav(p,gc)?c:p);const seeds=[first];pool=pool.filter(x=>x!==first);while(seeds.length<K&&pool.length){let best=null,bestD=-1;for(const c of pool){let dmin=Infinity;for(const s of seeds){const d=hav(c,s);if(d<dmin)dmin=d;}if(dmin>bestD){bestD=dmin;best=c;}}seeds.push(best);pool=pool.filter(x=>x!==best);}return seeds;}

function packGroup(list,P){ // baseline
  const routes=[]; let rem=list.slice();
  while(rem.length){
    const gc=centroid(rem); rem.sort((a,b)=>dist(b,gc)-dist(a,gc));
    let seed=rem.shift(); let route={mzs:[seed],vol:seed.vol}; let rc={lat:seed.lat,lng:seed.lng};
    const grow=(limit)=>{while(route.vol<limit&&rem.length){let bi=-1,bd=1e18;for(let i=0;i<rem.length;i++){if(route.vol+rem[i].vol>P.max)continue;const dd=dist(rem[i],rc);if(dd<bd){bd=dd;bi=i;}}if(bi<0)break;const m=rem.splice(bi,1)[0];route.mzs.push(m);route.vol+=m.vol;rc=centroid(route.mzs);}};
    grow(P.target); if(route.vol<P.min)grow(P.min); routes.push(route);
  }
  return routes;
}
function packGroupImproved(list,P){
  const total=list.reduce((a,b)=>a+b.vol,0); if(!total)return [];
  let K=Math.max(1,Math.round(total/P.target)); const kMaxCap=Math.ceil(total/P.max); if(K<kMaxCap)K=kMaxCap; K=Math.min(K,list.length);
  let seeds=farthestSeeds(list,K).map(s=>({lat:s.lat,lng:s.lng}));
  let best=null;
  for(let iter=0;iter<10;iter++){
    const routes=seeds.map(s=>({mzs:[],vol:0,c:{lat:s.lat,lng:s.lng}}));
    const cand=list.map(m=>{const ds=routes.map((r,idx)=>({idx,d:rdist(m,r.c)})).sort((a,b)=>a.d-b.d);return {m,ds,near:ds[0].d};}).sort((a,b)=>a.near-b.near);
    const orphans=[];
    for(const {m,ds} of cand){let put=false;for(const o of ds){const r=routes[o.idx];if(r.vol+m.vol<=P.max&&fitsRoute([...r.mzs,m],P)){r.mzs.push(m);r.vol+=m.vol;put=true;break;}}if(!put)for(const o of ds){const r=routes[o.idx];if(r.vol+m.vol<=P.max&&fitsSpan([...r.mzs,m],P)){r.mzs.push(m);r.vol+=m.vol;put=true;break;}}if(!put)orphans.push(m);}
    for(const m of orphans){routes.push({mzs:[m],vol:m.vol,c:{lat:m.lat,lng:m.lng}});}
    routes.forEach(recompute);
    let cost=0;routes.forEach(r=>r.mzs.forEach(m=>cost+=rdist(m,r.c)));
    if(!best||cost<best.cost)best={cost,routes:routes.filter(r=>r.mzs.length).map(r=>({mzs:r.mzs.slice(),vol:r.vol,c:{lat:r.c.lat,lng:r.c.lng}}))};
    const ns=routes.filter(r=>r.mzs.length).map(r=>({lat:r.c.lat,lng:r.c.lng}));
    let shift=0;for(let i=0;i<Math.min(ns.length,seeds.length);i++)shift+=hav(ns[i],seeds[i]);
    seeds=ns.length?ns:seeds;
    if(shift<0.05)break;
  }
  const out=best.routes;out.forEach(recompute); return out;
}
function packGroupVoronoi(list,P){
  const total=list.reduce((a,b)=>a+b.vol,0);if(!total)return [];
  let K=Math.max(1,Math.round(total/P.target));const kMaxCap=Math.ceil(total/P.max);if(K<kMaxCap)K=kMaxCap;K=Math.min(K,list.length);
  const seedMzs=farthestSeeds(list,K);
  const routes=seedMzs.map(s=>({mzs:[],vol:0,seed:s,c:{lat:s.lat,lng:s.lng}}));
  const order=list.map(m=>{const ds=seedMzs.map(s=>rdist(m,s)).sort((a,b)=>a-b);return {m,gap:ds.length>1?ds[1]-ds[0]:999};}).sort((a,b)=>b.gap-a.gap);
  const orphans=[];
  for(const {m} of order){const ranked=routes.map(r=>({r,d:rdist(m,r.seed)})).sort((a,b)=>a.d-b.d);let put=false;for(const {r} of ranked){if(r.vol+m.vol<=P.max&&fitsRoute([...r.mzs,m],P)){r.mzs.push(m);r.vol+=m.vol;put=true;break;}}if(!put)for(const {r} of ranked){if(r.vol+m.vol<=P.max&&fitsSpan([...r.mzs,m],P)){r.mzs.push(m);r.vol+=m.vol;put=true;break;}}if(!put)orphans.push(m);}
  for(const m of orphans)routes.push({mzs:[m],vol:m.vol,seed:m,c:{lat:m.lat,lng:m.lng}});
  const out=routes.filter(r=>r.mzs.length);out.forEach(recompute);return out;
}
function seedPt(r){return r.seed||r.c;}
function closerTerritory(m,target,donor){return rdist(m,seedPt(target))<rdist(m,seedPt(donor))-0.5;}
function rebalanceVoronoi(routes,P){
  let guard=0;
  while(guard++<400){let moved=false;
    const under=routes.filter(r=>r.vol<P.min&&r.mzs.length);
    for(const u of under){let di=-1,dj=-1,bd=Infinity;
      for(let k=0;k<routes.length;k++){const d=routes[k];if(d===u)continue;for(let j=0;j<d.mzs.length;j++){const m=d.mzs[j];if(!closerTerritory(m,u,d))continue;if(d.vol-m.vol<P.min)continue;if(u.vol+m.vol>P.max)continue;if(!fitsRoute([...u.mzs,m],P))continue;const dd=rdist(m,u.c);if(dd<bd){bd=dd;di=k;dj=j;}}}
      if(di>=0){const d=routes[di];const m=d.mzs.splice(dj,1)[0];u.mzs.push(m);recompute(u);recompute(d);moved=true;break;}}
    if(moved)continue;
    const u2=routes.filter(r=>r.vol<P.min&&r.mzs.length).sort((a,b)=>a.vol-b.vol);let merged=false;
    outer:for(let i=0;i<u2.length;i++)for(let j=i+1;j<u2.length;j++){if(u2[i].vol+u2[j].vol<=P.max&&fitsRoute([...u2[i].mzs,...u2[j].mzs],P)){u2[i].mzs.push(...u2[j].mzs);u2[j].mzs=[];recompute(u2[i]);merged=true;break outer;}}
    if(merged){for(let i=routes.length-1;i>=0;i--)if(!routes[i].mzs.length)routes.splice(i,1);continue;}
    let compacted=false;
    outerC:for(const r of routes){if(r.mzs.length<=1)continue;
      for(let j=0;j<r.mzs.length;j++){const m=r.mzs[j];const dHere=rdist(m,seedPt(r));let best=null,bd=dHere-0.5;
        for(const o of routes){if(o===r)continue;const d=rdist(m,seedPt(o));if(d<bd&&o.vol+m.vol<=P.max&&r.vol-m.vol>=P.min&&fitsRoute([...o.mzs,m],P)){bd=d;best=o;}}
        if(best){best.mzs.push(r.mzs.splice(j,1)[0]);recompute(best);recompute(r);compacted=true;break outerC;}}}
    if(!compacted)break;
  }
  return routes.filter(r=>r.mzs.length);
}
function rebalanceGroup(routes,P){
  let guard=0;
  while(guard++<400){let moved=false;
    const under=routes.filter(r=>r.vol<P.min&&r.mzs.length);
    for(const u of under){let di=-1,dj=-1,bd=Infinity;
      for(let k=0;k<routes.length;k++){const d=routes[k];if(d===u)continue;for(let j=0;j<d.mzs.length;j++){const m=d.mzs[j];if(d.vol-m.vol<P.min)continue;if(u.vol+m.vol>P.max)continue;if(!fitsRoute([...u.mzs,m],P))continue;const dd=rdist(m,u.c);if(dd<bd){bd=dd;di=k;dj=j;}}}
      if(di>=0){const d=routes[di];const m=d.mzs.splice(dj,1)[0];u.mzs.push(m);recompute(u);recompute(d);moved=true;break;}}
    if(moved)continue;
    const u2=routes.filter(r=>r.vol<P.min&&r.mzs.length).sort((a,b)=>a.vol-b.vol);let merged=false;
    outer:for(let i=0;i<u2.length;i++)for(let j=i+1;j<u2.length;j++){if(u2[i].vol+u2[j].vol<=P.max&&fitsRoute([...u2[i].mzs,...u2[j].mzs],P)){u2[i].mzs.push(...u2[j].mzs);u2[j].mzs=[];recompute(u2[i]);merged=true;break outer;}}
    if(merged){for(let i=routes.length-1;i>=0;i--)if(!routes[i].mzs.length)routes.splice(i,1);continue;}
    let compacted=false;
    outerC:for(const r of routes){if(r.mzs.length<=1)continue;
      for(let j=0;j<r.mzs.length;j++){const m=r.mzs[j];const dHere=rdist(m,r.c);let best=null,bd=dHere-0.5;
        for(const o of routes){if(o===r)continue;const d=rdist(m,o.c);if(d<bd&&o.vol+m.vol<=P.max&&r.vol-m.vol>=P.min&&fitsRoute([...o.mzs,m],P)){bd=d;best=o;}}
        if(best){best.mzs.push(r.mzs.splice(j,1)[0]);recompute(best);recompute(r);compacted=true;break outerC;}}}
    if(compacted)continue;
    let swapped=false;
    outerS:for(let a=0;a<routes.length;a++)for(let b=a+1;b<routes.length;b++){
      const ra=routes[a],rb=routes[b];if(!ra.mzs.length||!rb.mzs.length)continue;
      for(let i=0;i<ra.mzs.length;i++)for(let j=0;j<rb.mzs.length;j++){
        const mi=ra.mzs[i],mj=rb.mzs[j];
        const cur=rdist(mi,ra.c)+rdist(mj,rb.c), aft=rdist(mi,rb.c)+rdist(mj,ra.c);
        if(aft<cur-0.5){const va=ra.vol-mi.vol+mj.vol, vb=rb.vol-mj.vol+mi.vol;
          if(va<=P.max&&va>=P.min&&vb<=P.max&&vb>=P.min&&fitsRoute([...ra.mzs.filter(x=>x!==mi),mj],P)&&fitsRoute([...rb.mzs.filter(x=>x!==mj),mi],P)){ra.mzs[i]=mj;rb.mzs[j]=mi;recompute(ra);recompute(rb);swapped=true;break outerS;}}
      }
    }
    if(swapped)continue;
    const act=routes.filter(r=>r.mzs.length).sort((a,b)=>a.vol-b.vol);
    if(act.length>=2){const lo=act[0],hi=act[act.length-1];
      if(hi.mzs.length>1&&hi.vol-lo.vol>3){let bj=-1,bd=Infinity;
        for(let j=0;j<hi.mzs.length;j++){const m=hi.mzs[j];if(lo.vol+m.vol>P.max)continue;if(hi.vol-m.vol<P.min)continue;if(!fitsRoute([...lo.mzs,m],P))continue;if(rdist(m,lo.c)>=rdist(m,hi.c))continue;if(Math.abs((hi.vol-m.vol)-(lo.vol+m.vol))<Math.abs(hi.vol-lo.vol)){const dd=rdist(m,lo.c);if(dd<bd){bd=dd;bj=j;}}}
        if(bj>=0){const m=hi.mzs.splice(bj,1)[0];lo.mzs.push(m);recompute(lo);recompute(hi);moved=true;}}}
    if(!moved)break;
  }
  return routes.filter(r=>r.mzs.length);
}
function applyHolds(routes,P){
  const held=[];const byPool={};routes.forEach(r=>{const pool=r.mzs[0].pool;(byPool[pool]=byPool[pool]||[]).push(r);});
  for(const pool in byPool){const list=byPool[pool];if(list.length<2)continue;
    for(const r of list){if(r.locked||r.vol>=P.min)continue;let dmin=Infinity;for(const o of list){if(o===r||o._hold)continue;const d=hav(r.c||centroid(r.mzs),o.c||centroid(o.mzs));if(d<dmin)dmin=d;}if(dmin>P.hold){held.push(...r.mzs);r._hold=true;}}}
  return {routes:routes.filter(r=>!r._hold),held};
}
function groupKey(m){if(m.beh==='locked')return 'LOCK:'+m.id;if(m.pool==='NJ')return m.sub==='NYC'?'NJ_NYC':'NJ_CORE';return 'DMV_'+m.sub;}
function solveGreedy(mz,P,mode){
  const groups={};for(const m of mz){(groups[groupKey(m)]=groups[groupKey(m)]||[]).push(m);}
  let routes=[],held=[];
  for(const g in groups){
    if(g.startsWith('LOCK:')){const list=groups[g];routes.push({mzs:list,vol:list.reduce((a,b)=>a+b.vol,0),c:centroid(list),locked:true});continue;}
    let list=groups[g];
    if(P.holdDepotMi>0){const split=preHoldRemote(list,P);held=held.concat(split.held);list=split.pack;}
    if(!list.length)continue;
    let rs;
    if(mode==='baseline')rs=packGroup(list,P);
    else if(mode==='voronoi')rs=packGroupVoronoi(list,P);
    else rs=packGroupImproved(list,P);
    rs.forEach(recompute);
    if(mode==='improved')rs=rebalanceGroup(rs,P);
    else if(mode==='voronoi')rs=rebalanceVoronoi(rs,P);
    routes.push(...rs);
  }
  const p0=splitRemoteFromDelivery(routes,P);
  routes=p0.routes;held=held.concat(p0.held);
  const ext=extractWarehouseHold(routes,P);
  return {routes:ext.routes,held:dedupeHeld(held.concat(ext.held))};
}
function statsOf(result,P,label,ms){
  const routes=result.routes,vols=routes.map(r=>r.vol);
  const under=routes.filter(r=>r.vol<shipFloor(P)&&!r.locked).length;
  const over=routes.filter(r=>r.vol>P.max).length;
  const total=vols.reduce((a,b)=>a+b,0),avg=routes.length?total/routes.length:0;
  const mx=routes.length?Math.max(...vols):0,mn=routes.length?Math.min(...vols):0;
  const sd=routes.length?Math.sqrt(vols.reduce((a,b)=>a+(b-avg)**2,0)/routes.length):0;
  let td=0;routes.forEach(r=>{r._tour=routeTour(r);td+=r._tour.dist;});
  let poolViol=0;routes.forEach(r=>{if(new Set(r.mzs.map(m=>m.pool)).size>1)poolViol++;});
  // 交错度：有多少微区离别条「同组」线的质心比离自己线更近(>0.5mi) —— 越低越紧凑、越不重叠
  let mis=0;routes.forEach(r=>{const g=groupKey(r.mzs[0]);r.mzs.forEach(m=>{const dOwn=rdist(m,r.c||centroid(r.mzs));let better=false;routes.forEach(o=>{if(o!==r&&groupKey(o.mzs[0])===g&&rdist(m,o.c||centroid(o.mzs))<dOwn-0.5)better=true;});if(better)mis++;});});
  return {label,n:routes.length,avg,mn,mx,ratio:mn?mx/mn:0,sd,under,over,held:(result.held||[]).length,dist:td,poolViol,mis,ms};
}

// ---- aggregate sample into microzones ----
function aggregate(){
  const mz={};const unknown=[];
  for(const z in counts){const d=ZIP[z];if(!d){unknown.push(z);continue;}if(!mz[d.mz])mz[d.mz]={id:d.mz,pool:d.pool,sub:d.sub,beh:d.beh,vol:0,zips:[]};mz[d.mz].vol+=counts[z];const la=parseFloat(d.lat),ln=parseFloat(d.lng);if(Number.isFinite(la)&&Number.isFinite(ln))mz[d.mz].zips.push({zip:z,vol:counts[z],lat:la,lng:ln});}
  for(const id in mz){const c=centroid(mz[id].zips);mz[id].lat=c.lat;mz[id].lng=c.lng;}
  return {mz:Object.values(mz),unknown};
}

const P={min:30,target:42,max:50,minTol:2,hold:20,maxMi:250,maxSpanMi:85,holdDepotMi:75};
const {mz,unknown}=aggregate();
console.log('微区数:',mz.length,'| 未匹配邮编:',unknown.length, unknown.length?unknown.join(','):'');

const rows=[];
let t=Date.now();const base=solveGreedy(mz,P,'baseline');rows.push(statsOf(base,P,'现有贪心',Date.now()-t));
t=Date.now();const imp=solveGreedy(mz,P,'improved');rows.push(statsOf(imp,P,'改进贪心',Date.now()-t));
t=Date.now();const vor=solveGreedy(mz,P,'voronoi');rows.push(statsOf(vor,P,'Voronoi',Date.now()-t));

const pad=(s,n)=>String(s).padEnd(n);
console.log('\n'+pad('算法',10)+pad('线数',6)+pad('均载',8)+pad('区间',9)+pad('max/min',9)+pad('标准差',8)+pad('不满线',8)+pad('超载',6)+pad('交错度',8)+pad('硬池违规',10)+pad('总距离',10)+'耗时');
for(const r of rows)console.log(pad(r.label,10)+pad(r.n,6)+pad(r.avg.toFixed(1),8)+pad(r.mn+'-'+r.mx,9)+pad(r.ratio.toFixed(2),9)+pad(r.sd.toFixed(1),8)+pad(r.under,8)+pad(r.over,6)+pad(r.mis,8)+pad(r.poolViol,10)+pad(Math.round(r.dist)+'mi',10)+r.ms+'ms');

function dump(label,res){console.log('\n== '+label+' 明细 ==');const floor=shipFloor(P);res.routes.forEach(r=>{const subs=[...new Set(r.mzs.map(m=>m.sub))].join('+');const span=Math.round(spanFromZips(routeZips(r).zips));const mzsp=Math.round(mzSpanMi(r.mzs));const round=Math.round(routeZips(r).dist);const over=P.maxMi>0&&span>P.maxMi?`  <超距${span}mi派送段>`:'';const xreg=P.maxSpanMi>0&&mzsp>P.maxSpanMi?`  <跨区${mzsp}mi>`:'';const cat=!isShippable(r.vol,P)?'  <hold>':r.vol<P.min?'  <低发'+(P.min-r.vol)+'>':'';console.log(`线路 vol=${String(r.vol).padStart(3)} 派送${String(span).padStart(4)}mi/跨区${String(mzsp).padStart(3)}mi/往返${String(round).padStart(4)}mi [${r.mzs[0].pool}-${subs}] ${(r._tour?r._tour.seq:r.mzs.map(m=>m.id)).join(' → ')}${r.locked?' (冻结)':''}${cat}${over}${xreg}`);});if(res.held&&res.held.length)console.log('留仓微区:',res.held.map(m=>m.id+'('+m.vol+',dep'+Math.round(depDistM(m))+'mi)').join(', '));}
dump('现有贪心',base);
dump('改进贪心',imp);
dump('Voronoi',vor);
for(const min of [33,31,30]){
  const Q={...P,min};
  const floor=shipFloor(Q);
  const r=solveGreedy(mz,Q,'voronoi');
  console.log('\n[Voronoi min='+min+' 发出≥'+floor+'] 留仓'+r.held.length+' '+r.held.map(m=>m.id).join(',')||'(无)');
  r.routes.forEach(rt=>console.log('  vol='+rt.vol,rt.mzs.map(m=>m.id).join('+'),!isShippable(rt.vol,Q)?'hold':rt.vol<Q.min?'低发':''));
}
