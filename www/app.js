// 減重教練 主程式（由 index.html 的開機程式在讀完 IndexedDB 後載入）
// 結構：資料層 → 共用小工具（toast／底部視窗／確認視窗） → Health Connect → AI → 各分頁畫面 → 背景執行／自動總結 → 啟動
const $=s=>document.querySelector(s),K='dietcoach_v1';
const newId=p=>p+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
const byT=(a,b)=>String(a.t).localeCompare(String(b.t));

// ======================= 資料層 =======================
var lastSer={},needMigrate=false,fullNext=false,saveT=null,saving=false,again=false,useLS=false,noSave=false,lastPruneDay='';
function bootDb(){
  const B=window.__BOOT||{};let d=null;
  try{
    if(B.meta){d=JSON.parse(B.meta);d.days={};lastSer={meta:B.meta};const rv=[];
      for(const k of Object.keys(B.chunks||{}).sort()){const v=B.chunks[k];lastSer[k]=v;if(k[0]==='d')Object.assign(d.days,JSON.parse(v));else if(k[0]==='r')rv.push(...JSON.parse(v))}
      d.rvh=rv}
    else if(B.legacy){d=JSON.parse(B.legacy);needMigrate=true}
  }catch(e){console.error('讀取資料失敗',e);noSave=true;window.__loadErr=String(e)}
  useLS=!window.MAINDB;return d||{days:{},p:{}};
}
let db=bootDb();
// 補齊欄位、舊格式升級。回傳 true 代表有改動需要存檔。
function upgradeDb(){
  let ch=false;
  db.p??={};db.days??={};db.foods??=[];db.routines??=[];db.tags??=[];
  db.rvh??=[];db.rvh.forEach(r=>{if(!r.pk){r.pk=r.kind+':'+r.date;ch=true}});
  for(const d of Object.values(db.days)){
    if(!Array.isArray(d.meals)){d.meals=[];ch=true}
    for(const m of d.meals)if(!m.id){m.id=newId('m');ch=true}   // 每筆餐點都有自己的 id，不再用陣列位置辨認
  }
  return ch;
}
const upgraded=upgradeDb();
const chunkOf=k=>'d:'+k.slice(0,7);
function save(){wkMemo=null;bgSoon();if(noSave)return;clearTimeout(saveT);saveT=setTimeout(()=>flush(),250)}
async function flush(all){
  clearTimeout(saveT);if(noSave)return;
  if(useLS){try{localStorage.setItem(K,JSON.stringify(db))}catch(e){toast('儲存失敗：空間已滿')}return}
  if(saving){again=true;if(all)fullNext=true;return}
  saving=true;
  try{do{again=false;const a=all||fullNext;fullNext=false;all=false;await persist(a)}while(again)}
  catch(e){toast(e&&e.name==='QuotaExceededError'?'儲存失敗：手機儲存空間不足':'儲存失敗：'+((e&&e.message)||e))}
  finally{saving=false}
}
async function persist(all){
  const meta={...db};delete meta.days;delete meta.rvh;const dch={},rch={};
  for(const[k,v]of Object.entries(db.days))(dch[chunkOf(k)]??={})[k]=v;
  db.rvh.forEach(r=>(rch['r:'+String(r.date).slice(0,4)]??=[]).push(r));
  const keep=new Set(['meta']),puts=[],ms=JSON.stringify(meta);if(all||lastSer.meta!==ms)puts.push(['meta',ms]);
  for(const[c,v]of Object.entries(dch)){keep.add(c);const s=JSON.stringify(v);if(all||lastSer[c]!==s)puts.push([c,s])}
  for(const[c,v]of Object.entries(rch)){keep.add(c);const s=JSON.stringify(v);if(all||lastSer[c]!==s)puts.push([c,s])}
  const existing=all?await MAINDB.keys():Object.keys(lastSer),dels=existing.filter(k=>!keep.has(k));
  await MAINDB.write(puts,dels);puts.forEach(([k,s])=>lastSer[k]=s);dels.forEach(k=>delete lastSer[k]);
}
// AI 總結：kind 的最新一份（before 有給就找該日期之前的）
function latestRv(kind,before){let b=null;db.rvh.forEach(r=>{if(r.kind===kind&&(!before||r.date<before)&&(!b||r.date>=b.date))b=r});return b}
const rvFind=(kind,date)=>db.rvh.find(r=>r.pk===kind+':'+date);
const realDay=d=>!!d&&((d.meals&&d.meals.length>0)||d.weight!=null||d.steps!=null||d.kcalOut!=null||!!d.ex||!!d.h);
function pruneOld(){
  // 只保留最近 5 年。多重防護：以「有真實資料的最新日期」與今天取較早者為基準（手機日期錯亂時不會誤刪）；
  // 最近 60 天要有至少 14 天的真實紀錄才動作；每次最多刪 62 天。
  const ks=Object.keys(db.days).sort(),real=ks.filter(k=>realDay(db.days[k]));if(real.length<2)return 0;
  const last=real[real.length-1],ref=last<today()?last:today(),lo=ymd(new Date(new Date(ref+'T00:00').getTime()-60*864e5));
  if(real.filter(k=>k<=ref&&k>lo).length<14)return 0;
  const d0=new Date(ref+'T00:00');d0.setFullYear(d0.getFullYear()-5);const cut=ymd(d0);
  let n=0;for(const k of ks){if(k>=cut||n>=62)break;(db.days[k].meals||[]).forEach(m=>{if(m.imgId)delImg(m.imgId)});delete db.days[k];n++}
  if(n){const ld=ks[n-1];db.rvh=db.rvh.filter(r=>String(r.date)>ld);save()}return n;
}
function normalizeDb(){
  const n=pruneOld();lastPruneDay=today();if(n){toast(`已刪除 5 年前的舊資料（${n} 天）`);render()}return n;
}
async function finishMigrate(){
  if(!needMigrate||useLS||noSave)return;needMigrate=false;
  try{
    await flush(true);const a=await MAINDB.all();let days=0,rv=0,meta=false;
    a.keys.forEach((k,i)=>{if(k==='meta')meta=true;else if(k[0]==='d')days+=Object.keys(JSON.parse(a.vals[i])).length;else if(k[0]==='r')rv+=JSON.parse(a.vals[i]).length});
    if(meta&&days===Object.keys(db.days).length&&rv===db.rvh.length){localStorage.removeItem(K);toast('資料已升級到新的儲存方式')}
    else toast('資料升級驗證失敗，已保留舊資料');
  }catch(e){toast('資料升級失敗，已保留舊資料')}
}
addEventListener('pagehide',()=>{flush()});
const ymd=d=>new Date(d-d.getTimezoneOffset()*6e4).toISOString().slice(0,10);
const today=()=>ymd(new Date()),day=k=>db.days[k]??={meals:[]};
const kin=d=>(d.meals||[]).reduce((a,m)=>a+(m.ai?.kcal||0),0);
function addD(k,n){const d=new Date(k+'T00:00');d.setDate(d.getDate()+n);return ymd(d)}
const has=d=>d&&(d.meals.length||d.weight||d.steps);

// ======================= 共用小工具 =======================
const RM=matchMedia('(prefers-reduced-motion: reduce)');
// toast：可帶一個動作按鈕（例如「復原」）。act.done 是「沒按復原、時間到」時要做的收尾（例如真的刪掉照片）。
function toastCommit(){const f=toast.fin;toast.fin=null;if(f)f()}
function toast(t,act){
  const e=$('#toast'),a=$('#toasta');clearTimeout(toast.t);toastCommit();
  $('#toastt').textContent=t;
  if(act){a.hidden=false;a.textContent=act.label;toast.fin=act.done||null;a.onclick=()=>{toast.fin=null;clearTimeout(toast.t);e.classList.remove('show');act.fn()}}
  else{a.hidden=true;a.onclick=null}
  e.classList.add('show');toast.t=setTimeout(()=>{e.classList.remove('show');toastCommit()},act?5000:3500);
}
// 底部視窗：開、關（有往下滑出的動畫）、使用者主動關閉（返回鍵、下拉、點背景）
function openSheet(d){if(d._cl){clearTimeout(d._cl);d._cl=0;d.classList.remove('closing');d.style.transform=''}if(!d.open)d.showModal();document.activeElement?.blur?.()}
function closeSheet(d){if(!d.open||d._cl)return;if(RM.matches){d.close();return}d.classList.remove('drag');d.classList.add('closing');d._cl=setTimeout(()=>{d._cl=0;d.classList.remove('closing');d.style.transform='';d.close()},200)}
function dismissSheet(d){closeSheet(d);const f=d._onDismiss;if(f)f()}
const topSheet=()=>[...document.querySelectorAll('dialog[open]')].filter(d=>!d._cl).pop();
document.querySelectorAll('dialog').forEach(d=>{
  d.addEventListener('cancel',e=>{e.preventDefault();dismissSheet(d)});
  // 從上方把手／標題區往下拉就關閉
  let y0=null,dy=0;
  d.addEventListener('touchstart',e=>{const t=e.touches[0],r=d.getBoundingClientRect();if(d.scrollTop>0||t.clientY-r.top>70||e.target.closest('input,textarea,select')){y0=null;return}y0=t.clientY;dy=0},{passive:true});
  d.addEventListener('touchmove',e=>{if(y0==null)return;dy=Math.max(0,e.touches[0].clientY-y0);if(dy>4){d.classList.add('drag');d.style.transform=`translateY(${dy}px)`}},{passive:true});
  d.addEventListener('touchend',()=>{if(y0==null)return;y0=null;if(dy>90){dismissSheet(d);return}d.classList.remove('drag');if(dy>4){d.style.transition='transform .2s';d.style.transform='';setTimeout(()=>d.style.transition='',220)}});
});
// 沒有輸入欄位的視窗，點背景也可以關閉
['#asd','#dlg','#cfm','#gdlg','#wkd'].forEach(s=>{const d=$(s);d.addEventListener('click',e=>{if(e.target!==d)return;const r=d.getBoundingClientRect();if(e.clientY<r.top||e.clientY>r.bottom||e.clientX<r.left||e.clientX>r.right)dismissSheet(d)})});
$('#dlgx').onclick=()=>closeSheet($('#dlg'));
// App 內的確認視窗（取代系統 confirm）
function ask(title,msg='',ok='確定',danger=false){
  return new Promise(res=>{
    const d=$('#cfm'),y=$('#cfmy');$('#cfmt').textContent=title;$('#cfmm').textContent=msg;$('#cfmm').hidden=!msg;
    y.textContent=ok;y.style.background=danger?'#c43d3d':'';let done=false;
    const fin=v=>{if(done)return;done=true;d._onDismiss=null;closeSheet(d);res(v)};
    y.onclick=()=>fin(true);$('#cfmn').onclick=()=>fin(false);d._onDismiss=()=>fin(false);openSheet(d);
  });
}
// 數字動畫：元素先以「上一次的值」畫出來，再過渡到新值
const animLast={};
const aw=(k,pct)=>{pct=Math.max(0,Math.min(100,+pct||0)).toFixed(1);return`data-ak="${k}" data-aw="${pct}" style="width:${animLast[k]??0}%"`};
function animate(root){
  const els=root.querySelectorAll('[data-ak]');if(!els.length)return;void root.offsetWidth;
  els.forEach(e=>{const k=e.dataset.ak;if(e.dataset.aw!=null){e.style.width=e.dataset.aw+'%';animLast[k]=e.dataset.aw}else{e.style.strokeDasharray=e.dataset.ad;animLast[k]=e.dataset.ad}});
}
var errT=0;window.__onRuntimeError=m=>{if(Date.now()-errT<5000)return;errT=Date.now();toast('發生錯誤：'+m)};

// ======================= Health Connect 同步 =======================
async function sync(days=30,quiet=false){
  if(sync.p)return sync.p;sync.tried=Date.now();$('#sync').classList.add('spin');   // 已經在同步：等同一次
  sync.p=syncInner(days,quiet);try{await sync.p}finally{sync.p=null;$('#sync').classList.remove('spin')}
}
// 距離上次同步超過 1 小時就在背景補同步。只查權限、不跳授權畫面，失敗也只記在設定頁，不打擾使用
async function syncIfStale(){
  if(!window.Capacitor?.Plugins?.Health||!db.lastSync)return;const age=Date.now()-Math.max(db.lastSync,sync.tried||0);
  if(age>36e5)await sync(Math.min(30,Math.max(3,Math.ceil((Date.now()-db.lastSync)/864e5)+1)),'auto');
}
async function syncInner(days,quiet){
  const H=window.Capacitor?.Plugins?.Health;
  if(!H)return toast('請在 Android App 內使用同步');
  const ok=[],fails=[];
  try{
    const a=await H.isAvailable();
    if(!a.available){if(quiet)return;await H.openHealthConnectSettings();return toast('請先安裝或更新 Health Connect')}
    let types=[...RD];const unsup=[];
    for(let i=0;i<RD.length;i++){
      try{await(quiet==='auto'?H.checkAuthorization({read:types}):H.requestAuthorization({read:types,write:[],requestHistoryAccess:true}));break}
      catch(e){const m=/Unsupported data type:\s*(\w+)/i.exec(e.message);if(!m||!types.includes(m[1]))throw e;types=types.filter(t=>t!==m[1]);unsup.push(m[1])}
    }
    const end=new Date(),start=new Date(end-days*864e5);start.setHours(0,0,0,0);
    const q={startDate:start.toISOString(),endDate:end.toISOString()},dk=s=>ymd(new Date(s.startDate)),num=s=>+(s.value??s.values?.sum??s.values?.average??0);
    const agg=async(t,g)=>(await H.queryAggregated({dataType:t,...q,bucket:'day',aggregation:g})).samples;
    const rs=async(t,limit=2000)=>(await H.readSamples({dataType:t,...q,limit,ascending:true})).samples;
    const err=e=>/permission|authori|denied/i.test(e.message)?'未授權':e.message,hh=k=>day(k).h??={};
    const put=(sp,k,v)=>{if(sp.pct&&v<=1)v*=100;if(sp.f)v=sp.f(v);if(!isFinite(v))return 0;const d=day(k);if(sp.top)d[sp.top]=sp.top==='weight'?+v.toFixed(1):Math.round(v);else hh(k)[sp.k]=+v.toFixed(1);return 1};
    for(const sp of SPEC){
      if(unsup.includes(sp.t))continue;
      try{
        const m=new Map();
        if(sp.how==='last'){for(const s of await rs(sp.t,1000))m.set(dk(s),num(s))}
        else{
          let done=false;
          try{for(const s of await agg(sp.t,sp.how==='sum'?'sum':'average'))m.set(dk(s),num(s));done=true}catch(_){}
          if(!done){const g={};for(const s of await rs(sp.t,5000))(g[dk(s)]??=[]).push(num(s));
            for(const[k,v]of Object.entries(g))m.set(k,v.reduce((x,y)=>x+y,0)/(sp.how==='sum'?1:v.length))}
        }
        let n=0;for(const[k,v]of m)n+=put(sp,k,v);if(n)ok.push(`${sp.n} ${n} 天`);
      }catch(e){fails.push(`${sp.n}：${err(e)}`)}
    }
    // 消耗熱量：1) 總消耗（彙總）  2) 總消耗（逐筆，依來源）  3) 活動熱量＋基礎（沒有基礎資料時用估算）
    let kdone=false;const rest0=restKcal(),partial=(v,k)=>rest0&&k!==today()&&v<0.75*rest0;
    try{const sm=await agg('totalCalories','sum');if(sm.length){sm.forEach(s=>{const k=dk(s),v=Math.round(num(s)),d=day(k);d.kcalSrc={'Health Connect 彙總':v};delete d.kcalBas;if(partial(v,k))d.kcalAct=v;else delete d.kcalAct});kdone=true;ok.push(`消耗熱量（彙總）${sm.length} 天`)}}catch(_){}
    if(!kdone){try{
      const by={};(await rs('totalCalories',5000)).forEach(s=>{const k=dk(s),src=String(s.sourceName||s.sourceId||s.source||'未知來源');(by[k]??={})[src]=(by[k][src]||0)+num(s)});
      const ks=Object.keys(by);ks.forEach(k=>{const d=day(k),m=Object.fromEntries(Object.entries(by[k]).map(([a,v])=>[a,Math.round(v)])),mx=Math.max(...Object.values(m));d.kcalSrc=m;delete d.kcalBas;if(partial(mx,k))d.kcalAct=mx;else delete d.kcalAct});
      if(ks.length){kdone=true;ok.push(`消耗熱量（逐筆）${ks.length} 天`)}
    }catch(e){fails.push('總消耗熱量：'+err(e))}}
    if(!kdone){try{
      const act=await agg('calories','sum'),bas={};let hasBas=false;try{(await agg('basalCalories','sum')).forEach(s=>{bas[dk(s)]=Math.round(num(s));hasBas=true})}catch(__){}
      act.forEach(s=>{const k=dk(s),a=Math.round(num(s)),b=bas[k],d=day(k);d.kcalSrc={'活動熱量':a};if(b!=null){d.kcalSrc['活動＋基礎']=a+b;d.kcalBas=true;delete d.kcalAct}else{d.kcalAct=a;delete d.kcalBas}});
      if(act.length){kdone=true;ok.push(`消耗熱量（${hasBas?'活動＋基礎':'只有活動熱量，基礎代謝用估算'}）${act.length} 天`)}
    }catch(e){fails.push('消耗熱量：'+err(e))}}
    {const seen=recalcKcal();db.kSrcSeen=seen;const nm=Object.keys(seen);if(nm.length)ok.push(`消耗來源：${nm.join('、')}`)}
    // 睡眠（每天睡了幾小時，算在醒來那天）
    if(!unsup.includes('sleep'))try{const g={};for(const s of await rs('sleep',3000)){const st=String(s.sleepState??'').toLowerCase();if(/awake|out/.test(st)||!s.endDate)continue;
        const k=ymd(new Date(s.endDate));g[k]=(g[k]||0)+(new Date(s.endDate)-new Date(s.startDate))/36e5}
      let n=0;for(const[k,v]of Object.entries(g))if(v>0){hh(k).sleep=+v.toFixed(1);n++}if(n)ok.push(`睡眠 ${n} 天`)}catch(e){fails.push('睡眠：'+err(e))}
    // 身高：設定裡還沒填才自動帶入（找最近 10 年內最新的一筆）
    if(!db.p.ht&&!unsup.includes('height'))try{
      const L=(await H.readSamples({dataType:'height',startDate:new Date(end-3650*864e5).toISOString(),endDate:end.toISOString(),limit:1,ascending:false})).samples||[];
      let v=L.length?num(L[0]):0;if(v>0&&v<3)v*=100;   // Health Connect 用公尺
      if(v>=100&&v<=250){db.p.ht=Math.round(v);ok.push(`身高 ${db.p.ht} 公分（已填入設定）`)}
    }catch(e){fails.push('身高：'+err(e))}
    // 血壓（當天最後一筆）
    if(!unsup.includes('bloodPressure'))try{let n=0;for(const s of await rs('bloodPressure',500)){const sy=s.systolic??s.value?.systolic,di=s.diastolic??s.value?.diastolic;if(sy&&di){hh(dk(s)).bp=`${Math.round(sy)}/${Math.round(di)}`;n++}}if(n)ok.push(`血壓 ${n} 筆`)}catch(e){fails.push('血壓：'+err(e))}
    // 運動紀錄
    if(!unsup.includes('workouts'))try{if(H.queryWorkouts){const r=await H.queryWorkouts({...q,limit:300,ascending:true}),L=r.workouts||r.samples||[],byDay={};
        L.forEach(w=>{const min=Math.round((new Date(w.endDate)-new Date(w.startDate))/6e4);if(!(min>0))return;(byDay[dk(w)]??=[]).push({n:String(w.workoutType??w.type??'運動'),min,kcal:Math.round(w.totalEnergyBurned??w.calories??0)})});
        Object.entries(byDay).forEach(([k,v])=>hh(k).wk=v);if(L.length)ok.push(`運動紀錄 ${L.length} 筆`)}}catch(e){fails.push('運動紀錄：'+err(e))}
    db.syncLog={at:new Date().toLocaleString(),ok,fails,skip:unsup};db.lastSync=Date.now();save();render();
    if(!quiet||(fails.length&&quiet!=='auto'))toast(fails.length?`同步完成，${fails.length} 項失敗（見設定 → Health Connect）`:`已同步最近 ${days} 天`);
  }catch(e){if(quiet!=='auto')toast('同步失敗：'+e.message)}
}

// ======================= AI =======================
function aiErr(status,j){
  const m=j?.error?.message||'';
  if(status===429)return /PerDay|per day/i.test(JSON.stringify(j||{}))?'今天的免費額度用完了，明天會重置（也可以到設定換模型）':'免費額度每分鐘的次數用完了，請稍等一分鐘再試';
  if(status===401||status===403||/API key not valid|API_KEY_INVALID|invalid x-api-key/i.test(m))return'金鑰無效或沒有權限，請到「設定 → AI 連線」檢查';
  if(status===404||/not found|is not supported/i.test(m))return'找不到這個模型名稱，請到「設定 → AI 連線」檢查';
  if(status>=500)return'AI 服務暫時忙碌，請稍後再試';
  return m||('AI 回傳錯誤（'+status+'）');
}
async function aiFetch(url,opt,ms=90000){
  const c=new AbortController(),t=setTimeout(()=>c.abort(),ms);
  try{const r=await fetch(url,{...opt,signal:c.signal});const j=await r.json().catch(()=>({}));if(!r.ok||j.error){const e=Error(aiErr(r.status,j));e.status=r.status;e.body=j;throw e}return j}
  catch(e){if(e.name==='AbortError'){const x=Error('AI 回應逾時，請檢查網路後再試');x.timeout=true;throw x}if(e instanceof TypeError){const x=Error('連不上 AI 服務，請檢查網路');x.net=true;throw x}throw e}
  finally{clearTimeout(t)}
}
// ---------- Gemini 免費額度處理 ----------
// 免費方案每個模型每分鐘、每天的次數都有上限（Flash 約每分鐘 5 次、每天 20 次左右）。
// 每分鐘的上限：照 Google 回傳的等待時間自動等待後重試；每天的上限：記下來，今天改用 GEMINI_FB。
const GEMINI_DEF='gemini-3.8-flash',GEMINI_FB='gemini-3.1-flash-lite';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function retryMs(j){
  const s=JSON.stringify(j||{});let m=/"retryDelay":"([\d.]+)s"/.exec(s);if(m)return +m[1]*1000;
  m=/retry in (?:(\d+)h)?(?:(\d+)m)?([\d.]+)s/i.exec(s);if(m)return((+m[1]||0)*3600+(+m[2]||0)*60+(+m[3]||0))*1000;return null;
}
const isPerDay=j=>/PerDay|per day/i.test(JSON.stringify(j||{}));
function gemOut(model){try{return(JSON.parse(localStorage.getItem('dc_gemq')||'{}')[model]||0)>Date.now()}catch(e){return false}}
function gemOutSet(model,ms){try{const o=JSON.parse(localStorage.getItem('dc_gemq')||'{}');o[model]=Date.now()+Math.min(ms,24*3600e3);localStorage.setItem('dc_gemq',JSON.stringify(o))}catch(e){}}
// 使用紀錄（設定頁顯示，方便知道是不是額度用完）
function aiLog(model,err){
  const t=today(),u=db.aiUse&&db.aiUse.d===t?db.aiUse:(db.aiUse={d:t,n:0,m:{}});
  if(model){u.n++;u.m[model]=(u.m[model]||0)+1;u.last=model}
  if(err)db.aiErr={at:new Date().toLocaleString(),msg:err};
  save();if(curTab==='set')aiUi();
}
// 一次只送一個 AI 請求，避免同時送好幾張照片撞到每分鐘上限
let aiChain=Promise.resolve();
function aiQueued(fn){const r=aiChain.then(fn,fn);aiChain=r.catch(()=>{});return r}
// json=true：要求 AI 只回 JSON（Gemini 用官方的 JSON 模式）
function ai(content,system,max=1500,json=false){return aiQueued(()=>aiRaw(content,system,max,json))}
async function aiRaw(content,system,max,json){
  const p=db.p,blocks=typeof content==='string'?[{type:'text',text:content}]:content;
  if((p.prov||'gemini')==='gemini'){
    if(!p.gkey)throw Error('請先在設定填入 Gemini API Key');
    const mk=think=>JSON.stringify({systemInstruction:{parts:[{text:system}]},
        contents:[{role:'user',parts:blocks.map(b=>b.type==='image'?{inlineData:{mimeType:b.source.media_type,data:b.source.data}}:{text:b.text})}],
        generationConfig:{maxOutputTokens:Math.max(max*4,2048),...(json?{responseMimeType:'application/json'}:{}),...(think?{thinkingConfig:{thinkingLevel:think}}:{})}});
    const url=model=>`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const once=async(model,think)=>{
      try{return await aiFetch(url(model),{method:'POST',headers:{'content-type':'application/json','x-goog-api-key':p.gkey},body:mk(think)})}
      catch(e){if(e.status===400&&think&&/thinking/i.test(e.message))return aiFetch(url(model),{method:'POST',headers:{'content-type':'application/json','x-goog-api-key':p.gkey},body:mk(null)});throw e}
    };
    const withWait=async(model,think)=>{
      for(let i=0;;i++){
        try{return await once(model,think)}
        catch(e){
          if(e.status===429){const ms=retryMs(e.body),day=isPerDay(e.body)||(ms!=null&&ms>90e3);
            if(!day&&i<2){const w=Math.min(ms??20e3,65e3);toast(`免費額度每分鐘有上限，${Math.ceil(w/1000)} 秒後自動重試…`);await sleep(w+500);continue}
            if(day)gemOutSet(model,ms??6*3600e3)}
          throw e}
      }
    };
    let j,used;
    if(p.gmodel){used=p.gmodel;try{j=await withWait(p.gmodel,null)}catch(e){aiLog(null,e.message);throw e}}
    else{
      // 先用較準的 GEMINI_DEF（思考程度設低，回應比較快）；額度用完、找不到模型、逾時或服務忙碌時改用 GEMINI_FB
      const order=gemOut(GEMINI_DEF)?[GEMINI_FB]:[GEMINI_DEF,GEMINI_FB];
      for(const model of order){
        try{j=await withWait(model,model===GEMINI_DEF?'low':null);used=model;break}
        catch(e){if(model===GEMINI_FB||!(e.status===429||e.status===404||e.status===400||e.status>=500||e.timeout)){aiLog(null,e.message);throw e}}
      }
    }
    aiLog(used);
    const t=(j.candidates?.[0]?.content?.parts||[]).filter(x=>!x.thought).map(x=>x.text||'').join('');
    if(!t){const fr=j.candidates?.[0]?.finishReason;const m=fr==='MAX_TOKENS'?'AI 回覆被截斷，請再試一次':fr==='SAFETY'||fr==='PROHIBITED_CONTENT'?'AI 拒絕處理這張照片':'AI 沒有回覆內容，請再試一次';aiLog(null,m);throw Error(m)}
    return t;
  }
  if(!p.key)throw Error('請先在設定填入 Claude API Key');
  let j;try{j=await aiFetch('https://api.anthropic.com/v1/messages',{method:'POST',
    headers:{'content-type':'application/json','x-api-key':p.key,'anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true'},
    body:JSON.stringify({model:'claude-sonnet-5-5',max_tokens:max,system,messages:[{role:'user',content}]})})}catch(e){aiLog(null,e.message);throw e}
  aiLog('claude-sonnet-5-5');
  const t=(j.content||[]).map(c=>c.text||'').join('');if(!t)throw Error('AI 沒有回覆內容，請再試一次');return t;
}
function parseJson(t){
  const s=String(t||'').replace(/```(?:json)?/gi,''),a=s.indexOf('{'),b=s.lastIndexOf('}');
  if(a<0||b<a)throw Error('AI 回傳的格式不正確，請再試一次');
  try{return JSON.parse(s.slice(a,b+1))}catch(e){throw Error('AI 回傳的格式不正確，請再試一次')}
}
const numOrNull=v=>v==null||v===''||!isFinite(+v)?null:+v;
function cleanNut(o){
  const r={kcal:numOrNull(o.kcal),protein_g:numOrNull(o.protein_g),carb_g:numOrNull(o.carb_g),fat_g:numOrNull(o.fat_g),fiber_g:numOrNull(o.fiber_g)};
  if(r.kcal==null||r.kcal<0)throw Error('AI 沒有估出熱量，請補充說明後再試');
  Object.keys(r).forEach(k=>{if(r[k]!=null)r[k]=Math.max(0,Math.round(r[k]))});
  return r;
}

// ======================= 照片 =======================
const isHeic=f=>/heic|heif/i.test(f.type)||/\.(heic|heif)$/i.test(f.name||'');
var _heicLoad=null;
function loadHeic2any(){
  if(window.heic2any)return Promise.resolve();
  if(_heicLoad)return _heicLoad;
  return _heicLoad=new Promise((ok,no)=>{
    const s=document.createElement('script');s.src='vendor/heic2any.min.js';  // 已內建在 App 裡，不用網路
    s.onload=()=>ok();s.onerror=()=>{_heicLoad=null;no(Error('HEIC 轉換元件載入失敗'))};
    document.head.appendChild(s);
  });
}
const decodeImg=u=>new Promise((ok,no)=>{const i=new Image();i.onload=()=>ok(i);i.onerror=()=>no(Error('無法讀取這張照片，可能是不支援的格式'));i.src=u});
async function shrink(f,max=640,qual=.6){
  let blob=f,u='';
  if(isHeic(f)){
    try{await loadHeic2any();let out=await heic2any({blob:f,toType:'image/jpeg',quality:.7});if(Array.isArray(out))out=out[0];blob=out}
    catch(e){throw Error('這張 HEIC 照片無法轉換，換一張試試或改用 JPG/PNG')}
  }
  u=URL.createObjectURL(blob);
  try{const i=await decodeImg(u);const m=max/Math.max(i.width,i.height,max),c=document.createElement('canvas');c.width=Math.max(1,i.width*m);c.height=Math.max(1,i.height*m);c.getContext('2d').drawImage(i,0,0,c.width,c.height);return c.toDataURL('image/jpeg',qual)}
  finally{URL.revokeObjectURL(u)}
}
const idb=new Promise((ok,no)=>{const r=indexedDB.open('dc_img',1);r.onupgradeneeded=()=>r.result.createObjectStore('i');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
const tx=async(mode,fn)=>{const d=await idb;return new Promise((ok,no)=>{const q=fn(d.transaction('i',mode).objectStore('i'));q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error)})};
const putImg=(k,v)=>tx('readwrite',s=>s.put(v,k)),getImg=k=>tx('readonly',s=>s.get(k)),delImg=k=>tx('readwrite',s=>s.delete(k));
// 存照片失敗（例如空間不足）時，餐點照樣記錄，只是沒有照片
async function keepImg(m,img){const id=newId('i');try{await putImg(id,img);m.imgId=id}catch(e){toast('照片存不進手機（可能空間不足），這餐還是會記錄')}}
// 還原備份後，舊資料的照片沒有任何餐點在用了：一併刪掉，避免手機空間一直被占用
async function dropOrphanImgs(){try{const used=new Set();Object.values(db.days).forEach(d=>(d.meals||[]).forEach(m=>{if(m.imgId)used.add(m.imgId)}));const ks=await tx('readonly',s=>s.getAllKeys());for(const k of ks)if(!used.has(k))await delImg(k)}catch(e){}}
function loadImgs(){document.querySelectorAll('img[data-img]').forEach(async e=>{const id=e.dataset.img;if(id&&!e.getAttribute('src')){const v=await getImg(id).catch(()=>null);if(v)e.src=v;else{e.alt='照片載入失敗';e.style.visibility='visible'}}})}

// ======================= AI 總結 =======================
function dline(k){const d=db.days[k]||{},cm=useCourse();return `${k}｜體重${d.weight??'-'}kg｜步數${d.steps??'-'}｜${cm?'':`消耗${d.kcalOut??'-'}kcal｜攝取${kin(d)||'-'}kcal${nutDig(d)}｜`}${d.ex?`運動強度：${EXL[d.ex]}｜`:''}${d.tags&&d.tags.length?`標記：${d.tags.map(tagN).join('、')}｜`:''}${hxText(d)}${svLine(d)}${(d.meals||[]).map(m=>m.ai&&`${m.t} ${isSnack(m)?'點心:':''}${m.ai.name}${m.ai.sv?`(澱粉${m.ai.sv.s}份)`:''}`).filter(Boolean).join('、')||'無紀錄'}`}
const FMT='\n請依下列格式回答，繁體中文，直接開始、不要寒暄或自我介紹，不要重複列出原始數據：\n## 重點\n用 2～3 句話總結。\n## 做得好\n- 最多 3 點\n## 要注意\n- 最多 3 點，每點附一個具體數字\n## 下一步\n- 最多 3 個馬上能做的行動\n全文不超過 300 字；粗體只用在關鍵數字或關鍵詞，每段最多一處。';
const INSTR={day:'請給今日總結，內容涵蓋：今天做得好的、熱量與蛋白質、碳水、脂肪、纖維和目標的差距、運動強度是否合適、明天最重要的 1～2 個具體行動（可建議食物）。'+FMT,
    week:'請給本週檢討，內容涵蓋：體重與熱量趨勢、營養素是否達標、飲食規律問題、運動量，並列出下週要調整的 3 件事；若進度落後目標日期，誠實說明並調整預期。'+FMT,
    month:'請給本月檢討，內容涵蓋：整體進度是否符合目標日期、哪些習慣有效或無效、營養素是否長期偏離目標、是否需要調整每日熱量或運動目標，以及下個月的 3 個重點。'+FMT},
  SYS='你是溫和但誠實的減重教練。直接進入內容，不要寒暄或自我介紹。用繁體中文、簡潔、具體可執行。熱量估算有誤差，請提醒趨勢比單日數字重要。不做醫療診斷；不建議極端節食，每日攝取不應低於使用者的基礎代謝；若有身體不適或慢性病，建議諮詢醫師。';
const INSTR_SV={day:'請給今日總結，內容涵蓋：今天做得好的、各類份數和營養師設定的每餐份數差多少（澱粉、豆魚蛋肉與低脂中脂、豆製品比例、蔬菜、油脂、水果乳品、喝水）、明天最重要的 1～2 個具體行動（可建議食物與份量）。不要提熱量。'+FMT,
    week:'請給本週檢討，內容涵蓋：體重趨勢、各類份數是否照營養師設定的每餐份數（澱粉、豆魚蛋肉與豆製品比例、紅肉、蔬菜、油脂、水果乳品）、飲食規律問題、運動量，並列出下週要調整的 3 件事。不要提熱量。'+FMT,
    month:'請給本月檢討，內容涵蓋：整體進度是否符合目標日期、哪些習慣有效或無效、份數是否長期偏離課程規則、是否需要和營養師討論換餐盤（例如 N 進到 A），以及下個月的 3 個重點。不要提熱量。'+FMT};
const instr=()=>useCourse()?INSTR_SV:INSTR;
const KN={day:'今日總結',week:'本週檢討',month:'本月檢討'},KNN={day:1,week:7,month:30};
// 營養師減脂課程的規則（來自「減脂課程重點筆記」W1）：設定裡可以關掉
const COURSE='\n\n使用者正在上營養師的 8 週減脂課程，所有建議都要符合這些規則，並用「份」來說明：'
  +'\n- 份數（食物份量指南）：全穀雜糧 1 份＝70 大卡、碳水 15g、蛋白質 2g（飯 1/4 碗、地瓜 55g、薄吐司 1 片），1 標準碗飯＝4 份；豆魚蛋肉 1 份＝蛋白質 7g、生肉約 35g、雞蛋 1 顆、無糖豆漿 190ml，依脂肪分低脂 55 大卡（3g）、中脂 75（5g）、高脂 120（10g）、超高脂 135 以上；蔬菜 1 份＝100g、25 大卡（葉菜 1/2 碗、菇類瓜類 1 碗）；水果 1 份＝60 大卡、碳水 15g；乳品 1 份＝240ml；油脂 1 份＝脂肪 5g、45 大卡（油 1 茶匙、腰果 5 粒、美乃滋 1 茶匙、培根 1 片）。'
  +'\n- 餐盤比例（體積）：N 餐盤 蔬菜：蛋白質：澱粉＝2：1：1；A 餐盤 3：2：1；澱粉選原型（糙米、燕麥、地瓜、南瓜），少白飯、白麵包、包子。每餐至少 1 份蔬菜。'
  +'\n- 豆魚蛋肉優先選低脂、中脂；一餐的肉不要超過一個掌心大（約 2–3 份）。'
  +'\n- 每餐份數以營養師設定的為準（見份數目標），晚餐若設定成 P 餐盤就是無澱粉。勾芡的菜算澱粉（麻婆豆腐約 1 份），蒟蒻不計。'
  +'\n- 初期水果、乳品暫停，一週最多 1–2 次；少吃精緻糖、含糖飲料、餅乾糕點。'
  +'\n- 豆魚蛋肉每天的份數照營養師設定（見份數目標）。紅肉（豬牛羊）每天最多 2 份；蛋白質一半植物性（豆製品每天 4–6 份，如無糖豆漿、豆腐、豆干、生豆包、毛豆）、一半非加工白肉（魚、海鮮、雞，每天 2–4 份）；少吃加工肉、絞肉、罐頭。'
  +'\n- 少隱藏油脂：清蒸、水煮、少油快炒，油優先選橄欖油。'
  +'\n- 每天喝水照設定的目標（見份數目標）。進食順序：先喝水、再吃蛋白質、最後吃蔬菜。'
  +'\n- 不要吃得比目標熱量低太多：重點是吃對食物，不是吃愈少愈好。'
  +'\n- 假日後週一體重回升時：整天澱粉 0–2 份，直到體重回到低點。'
  +'\n- 含糖飲料可以喝但最多一週 1 次：糖每 15g 算 1 份澱粉（750cc 大杯微糖 15g、半糖 25g、少糖 35g），大杯珍珠或粉粿約 2 份澱粉；大杯鮮奶茶／拿鐵 1.5 份乳品、中杯 1 份。喝了含糖飲料或有乳品，當天正餐澱粉要等量減少（乳品 1：1）。'
  +'\n- 泡麵最多 1–2 週一次，吃的那天其他餐盡量無澱粉：選杯麵（2–3 份澱粉；袋裝 4–5 份、韓式 5–6 份）、非油炸，水煮先倒掉第一次的水、湯包少放，加蔬菜和蛋或豆腐。'
  +'\n- 飯 2/3 碗約 3 份澱粉；一般一份麵約 4 份澱粉，可以減半吃。'
  +'\n- 一般日全穀雜糧（澱粉）每天 4–5 份、豆魚蛋肉每天 10–12 份；低碳日澱粉約 2 份、豆魚蛋肉多 2–3 份；想加快速度時一週可以有 3 天以上無澱粉，選沒有運動的日子。豆魚蛋肉挑選順序：豆製品、海鮮魚肉、雞蛋、雞肉、紅肉。'
  +'\n- 聚餐或吃大餐：當天其他餐少澱粉、多蔬菜，控制整天的總碳水；隔天照常吃三餐，先吃蔬菜和蛋白質、澱粉少一點。油炸 1 拳頭配 1 拳頭蔬菜，那餐不吃澱粉；想吃甜的，正餐就不吃澱粉。'
  +'\n- 52 輕卡日只是體重下降慢或連假後回升時的選項，由使用者自己選，一週最多 2 天，不連著做，不能用來補救大餐。'
  +'\n- 外食：便當麵店少滷汁、選有青菜的；火鍋避開沙茶和火鍋料；速食去皮、加蔬菜；壽司、居酒屋避開炸物；西式避開培根香腸起司。'
  +'\n- 最近吃得很少，或有記錄不舒服時，先回到一般份數，並建議聯絡營養師。'
  +'\n- 不計算熱量：評估與建議都用份數和餐盤，不要提熱量數字或建議增減熱量。';
const useCourse=()=>db.p.course!==false;
const coachSys=()=>SYS+(useCourse()?COURSE:'');
function summaryHead(end=today()){const p=db.p,w=curWeight();return`使用者資料：目前${w??'-'}kg，目標${p.wt||'-'}kg，目標日期${p.dt||'未設定'}，身高${p.ht||'-'}cm。${tgLine()}${end>=addD(today(),-1)?wkText():''}`}
// 提示詞用的是 runners/background.js 裡的同一份 DCJobs.buildPrompt（App 與背景共用）
function buildReviewPrompt(kind,end){
  if(!window.DCJobs)throw Error('缺少共用程式 runners/background.js，請重新打包');
  const days={};for(let i=0;i<KNN[kind];i++){const k=addD(end,-i);days[k]=dline(k)}
  return DCJobs.buildPrompt({head:summaryHead(end),days,prev:{[kind]:latestRv(kind,end)?.text},instr:instr()},kind,end);
}
async function review(kind,end=today(),auto=false){
  if(!auto)toast('AI 分析中…');
  try{const text=await ai(buildReviewPrompt(kind,end),coachSys());const pk=kind+':'+end;db.rvh=db.rvh.filter(r=>r.pk!==pk);db.rvh.push({kind,date:end,text,pk,...(auto?{auto:true}:{})});save();render();toast(auto?`已自動產生${KN[kind]}（${end}）`:`已產生${KN[kind]}`);return true}
  catch(e){if(!auto||!/請先在設定填入/.test(e.message))toast((auto?'自動產生失敗：':'')+e.message);return false}
}
document.querySelectorAll('[data-r]').forEach(b=>b.onclick=()=>review(b.dataset.r));
async function regenDay(k){
  if(rvFind('day',k)&&!await ask('要覆蓋這天的總結嗎？','會用目前的紀錄重新產生一份，舊的會被取代。','重新產生'))return;
  if(await review('day',k)){hs.sel=k;renderHist()}
}

// ======================= 設定頁：每一欄改了就自動儲存 =======================
const rmIds=['rd','rdt','rw','rwd','rwt','rm','rmd','rmt','aut','bgr'];
const PF=['w0','wt','dt','ht','sx','by','bm','bd','act','rate','tk','tp','tc','tf','tb','course','wgoal','smax'];
const readRm=()=>Object.fromEntries(rmIds.map(i=>[i,$('#'+i).type==='checkbox'?$('#'+i).checked:$('#'+i).value]));
var bdBad=0;const readBd=()=>{const y=$('#by').value,m=$('#bm').value,d=$('#bd').value;if(!y||!m||!d)return db.p.bd||'';const dt=new Date(+y,+m-1,+d);if(dt.getMonth()!==+m-1){bdBad=1;return db.p.bd||''}return`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`};
function saveProfile(){
  const p=db.p,v=id=>$('#'+id).value,nn=id=>v(id)===''?null:+v(id);
  bdBad=0;
  Object.assign(p,{w0:nn('w0'),wt:nn('wt'),dt:v('dt'),ht:nn('ht'),sx:v('sx'),bd:readBd(),act:v('act'),rate:v('rate'),course:$('#course').checked,wgoal:+v('wgoal')||0,smax:+v('smax')||0,tk:+v('tk')||0,tp:+v('tp')||0,tc:+v('tc')||0,tf:+v('tf')||0,tb:+v('tb')||0,rm:readRm()});
  if(bdBad)toast('這個生日日期不存在，沿用原本的生日');
  save();render();
}
var pfT=null;
$('#t-set').addEventListener('change',e=>{const id=e.target.id;if(PF.includes(id))saveProfile();else if(rmIds.includes(id)){saveProfile();remindSoon()}});
$('#t-set').addEventListener('input',e=>{if(['w0','wt','ht','tk','tp','tc','tf','tb','wgoal','smax'].includes(e.target.id)){clearTimeout(pfT);pfT=setTimeout(saveProfile,700)}});
// 畫面重畫時，不覆蓋使用者正在輸入的那一欄
function setV(id,v){const e=$('#'+id);if(e&&document.activeElement!==e)e.value=v}
function renderSet(){
  const p=db.p;
  ['w0','wt','dt','ht','gkey','gmodel'].forEach(k=>setV(k,p[k]??''));setV('key',p.key??'');$('#prov').value=p.prov||'gemini';
  ['tk','tp','tc','tf','tb'].forEach(k=>setV(k,p[k]||''));{const[b1,b2,b3]=(p.bd||'--').split('-');setV('by',b1||'');setV('bm',b2?+b2:'');setV('bd',b3?+b3:'')}
  setV('sx',p.sx||'f');setV('act',p.act||'1.375');setV('rate',p.rate||'0.5');$('#course').checked=p.course!==false;setV('wgoal',p.wgoal||'');setV('smax',p.smax||'');$('#smaxl').hidden=!useCourse();{const cm=useCourse();$('#kcalset').hidden=$('#kcalsrc').hidden=cm;$('#nutttl').textContent=cm?'每餐份數與課程':'每日營養目標'}$('#wgoal').placeholder=useCourse()?3000:2000;renderPlanEdit();
  if(p.rm)rmIds.forEach(i=>{const e=$('#'+i);if(document.activeElement===e)return;e.type==='checkbox'?e.checked=(p.rm[i]===undefined?true:p.rm[i]):e.value=p.rm[i]??e.value});
  const n=Object.keys(db.days).length;$('#bkl').textContent=(db.lastBackup?`上次備份：${db.lastBackup}`:'還沒備份過')+(n>14&&(!db.lastBackup||Date.now()-new Date(db.lastBackup)>30*864e5)?'｜建議現在備份':'');
  const sl=db.syncLog;$('#ss').textContent=sl?`上次同步 ${sl.at}｜成功 ${sl.ok.length} 項${sl.fails.length?`｜失敗 ${sl.fails.length} 項`:''}`:'尚未同步';
  $('#sl').innerHTML=sl?esc(sl.ok.join('、'))+(sl.fails.length?'<br>失敗：'+esc(sl.fails.join('；')):'')+(sl.skip?.length?'<br>此外掛不支援（已略過）：'+esc(sl.skip.join('、')):''):'';
  aiUi();ksrcUi();bgStatus();renderTsug();renderAct();renderTagMgr();
}

// ======================= 歷史分頁 =======================
let hs={tab:'cal',ym:today().slice(0,7),sel:null,ry:+today().slice(0,4),rf:'week',rn:20},tr=30;
const esc=t=>String(t??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const avg=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null,f1=v=>v==null?'-':v.toFixed(1),r0=v=>v?Math.round(v):'-';
const chg=v=>v==null?'-':(v>0?'+':'')+v.toFixed(1)+'kg';
const monthKeys=ym=>{const[y,m]=ym.split('-').map(Number),n=new Date(y,m,0).getDate();return[...Array(n)].map((_,i)=>`${ym}-${String(i+1).padStart(2,'0')}`)};
function stat(keys){
  const ds=keys.map(k=>db.days[k]).filter(Boolean),ws=ds.map(d=>d.weight).filter(Boolean);
  return{n:ds.filter(has).length,w:avg(ws),dw:ws.length>1?ws.at(-1)-ws[0]:null,kin:avg(ds.map(kin).filter(Boolean)),st:avg(ds.map(d=>d.steps).filter(Boolean))};
}
const LG=(bg,round)=>`<span class="lg" style="background:${bg};margin-left:0${round?';border-radius:50%;width:7px;height:7px':''}"></span>`;
function viewCal(){
  const ks=monthKeys(hs.ym),[y,m]=hs.ym.split('-').map(Number),first=new Date(y,m-1,1).getDay(),t=today(),s=stat(ks);
  if(!hs.sel||!hs.sel.startsWith(hs.ym))hs.sel=ks.includes(t)?t:ks.filter(k=>k<=t&&has(db.days[k])).at(-1)||null;
  let h=`<div class="row nav"><button class="alt" data-nav="-1" aria-label="上個月">‹</button><b>${y} 年 ${m} 月</b><button class="alt" data-nav="1" aria-label="下個月" ${hs.ym>=t.slice(0,7)?'disabled':''}>›</button></div>`;
  const cm=useCourse();h+=`<p class="mut">記錄 ${s.n} 天｜吃點心 ${ks.filter(k=>hasSnack(db.days[k])).length} 天｜平均體重 ${f1(s.w)}kg｜月內變化 ${chg(s.dw)}${cm?'':`｜平均攝取 ${r0(s.kin)} kcal`}｜平均步數 ${r0(s.st)}</p>`;
  h+='<div class="cal">'+[...'日一二三四五六'].map(c=>`<span class="mut">${c}</span>`).join('')+'<i></i>'.repeat(first);
  ks.forEach((k,i)=>{const d=db.days[k],c=[];if(!cm&&d&&kin(d)&&d.kcalOut)c.push(kin(d)<=d.kcalOut?'g':'a');if(k===hs.sel)c.push('sel');
    h+=`<button class="${c.join(' ')}" data-day="${k}" ${k>t?'disabled':''} aria-label="${k}${hasSnack(d)?'，有吃點心零食':''}">${i+1}${(d&&(d.meals.length||hasSnack(d)))||tagDots(d)?`<span class="dts">${d&&d.meals.length?'<i class="dm"></i>':''}${hasSnack(d)?'<i class="ds"></i>':''}${tagDots(d)}</span>`:''}</button>`});
  const usedT=[...new Set(ks.flatMap(k=>(db.days[k]?.tags||[])))].filter(t=>(db.tags||[]).some(x=>x.id===t));
  return h+`</div><p class="mut">${cm?'':`${LG('color-mix(in srgb,var(--ok) 45%,var(--card))')}吃得比消耗少　${LG('color-mix(in srgb,var(--warn) 55%,var(--card))')}吃得比消耗多　`}${LG('var(--ink)',1)}有餐點　${LG('var(--warn)',1)}點心</p>`
  +(usedT.length?`<p class="mut">${usedT.map(t=>LG(tagC(t),1)+esc(tagN(t))).join('　')}</p>`:'')
  +(hs.sel?dayCard(hs.sel):'<p class="mut">這個月還沒有紀錄</p>');
}
function viewYr(){
  const ms=[...Array(12)].map((_,i)=>`${hs.ry}-${String(i+1).padStart(2,'0')}`).map(ym=>({ym,s:stat(monthKeys(ym))})).filter(r=>r.s.n),ys=stat(ms.flatMap(r=>monthKeys(r.ym)));
  return`<div class="row nav"><button class="alt" data-ynav="-1" aria-label="前一年">‹</button><b>${hs.ry} 年</b><button class="alt" data-ynav="1" aria-label="後一年" ${hs.ry>=+today().slice(0,4)?'disabled':''}>›</button></div><p class="mut">全年記錄 ${ys.n} 天｜平均體重 ${f1(ys.w)}kg｜全年變化 ${chg(ys.dw)}</p>`
   +(ms.map(r=>`<button class="li" style="grid-template-columns:40px 1fr" data-ym="${r.ym}"><b>${+r.ym.slice(5)} 月</b><span>${f1(r.s.w)}kg｜月內 ${chg(r.s.dw)}<br><span class="mut">${useCourse()?'':`攝取均 ${r0(r.s.kin)} kcal｜`}記錄 ${r.s.n} 天</span></span></button>`).join('')||'<p class="mut">這一年沒有紀錄</p>');
}
function viewRv(){
  const all=db.rvh.filter(r=>hs.rf==='all'||r.kind===hs.rf).slice().sort((a,b)=>a.date<b.date?1:a.date>b.date?-1:0),sh=all.slice(0,hs.rn);
  return`<div class="seg" style="margin-bottom:8px">${[['week','週'],['month','月'],['day','日'],['all','全部']].map(([k,l])=>`<button data-rf="${k}" class="${hs.rf===k?'on':''}">${l}</button>`).join('')}</div>`
   +(sh.map(r=>`<button class="li" style="grid-template-columns:86px 1fr" data-rv="${esc(r.pk)}"><b>${r.date}</b><span>${KN[r.kind]||''}${r.auto?'・自動':''}<br><span class="mut">${esc(plain(r.text).slice(0,26))}…</span></span></button>`).join('')||'<p class="mut">還沒有這類檢討紀錄</p>')
   +(all.length>sh.length?`<button class="alt" data-more="1">顯示更多（還有 ${all.length-sh.length} 筆）</button>`:'');
}
function renderHist(){
  document.querySelectorAll('#seg button').forEach(b=>b.classList.toggle('on',b.dataset.t===hs.tab));
  const el=$('#hist'),q=(s,f)=>el.querySelectorAll(s).forEach(f);
  el.innerHTML=hs.tab==='cal'?viewCal():hs.tab==='yr'?viewYr():viewRv();
  q('[data-nav]',b=>b.onclick=()=>{const[y,m]=hs.ym.split('-').map(Number);hs.ym=ymd(new Date(y,m-1+ +b.dataset.nav,1)).slice(0,7);renderHist()});
  q('[data-day]',b=>b.onclick=()=>{hs.sel=b.dataset.day;renderHist()});
  q('[data-ynav]',b=>b.onclick=()=>{hs.ry+=+b.dataset.ynav;renderHist()});
  q('[data-ym]',b=>b.onclick=()=>{hs.tab='cal';hs.ym=b.dataset.ym;hs.sel=null;renderHist()});
  q('[data-rf]',b=>b.onclick=()=>{hs.rf=b.dataset.rf;hs.rn=20;renderHist()});
  q('[data-more]',b=>b.onclick=()=>{hs.rn+=20;renderHist()});
  q('[data-rv]',b=>b.onclick=()=>{const r=db.rvh.find(x=>x.pk===b.dataset.rv);if(!r)return;$('#dtt').textContent=`${r.date}｜${KN[r.kind]}`;$('#dtx').innerHTML=mdHtml(r.text);openSheet($('#dlg'))});
  loadImgs();
}
$('#seg').onclick=e=>{const t=e.target.dataset.t;if(t){hs.tab=t;renderHist()}};
$('#trs').onclick=e=>{const n=e.target.dataset.n;if(n){tr=n==='all'?'all':+n;drawCharts()}};
const trN=()=>tr==='all'?Math.max(30,Math.ceil((Date.now()-new Date(Object.keys(db.days).filter(k=>db.days[k].weight).sort()[0]||today()))/864e5)+1):tr;
function jumpTo(k){hs.tab='cal';hs.ym=k.slice(0,7);hs.sel=k;renderHist();showTab('hist')}

// ======================= 備份與還原 =======================
async function exportBk(){
  const r=$('#bkr').value,cut=r==='all'?'':ymd(new Date(Date.now()-90*864e5));toast('打包中…');
  const imgs={};
  if(r!=='none')for(const[k,d]of Object.entries(db.days))if(!cut||k>=cut)for(const m of d.meals)if(m.imgId){const v=await getImg(m.imgId).catch(()=>null);if(v)imgs[m.imgId]=v}
  const p={...db.p};if(!$('#bkkey').checked){delete p.key;delete p.gkey}const out=JSON.stringify({v:1,at:new Date().toISOString(),db:{...db,p},imgs});
  const name=`diet-coach-backup-${today()}.json`,F=window.Capacitor?.Plugins?.Filesystem,S=window.Capacitor?.Plugins?.Share;
  try{
    if(F&&S){
      const o={path:name,directory:'CACHE',encoding:'utf8'};let uri;
      for(let i=0;i<out.length;){let e=Math.min(i+2e6,out.length);const c=out.charCodeAt(e-1);if(c>=0xD800&&c<=0xDBFF&&e<out.length)e--;
        const data=out.slice(i,e);if(i===0)uri=(await F.writeFile({...o,data})).uri;else await F.appendFile({...o,data});i=e}
      await S.share({title:name,url:uri,dialogTitle:'儲存備份檔'});
    }else{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([out],{type:'application/json'}));a.download=name;a.click()}
    db.lastBackup=today();save();render();toast('備份完成');
  }catch(e){toast('備份失敗：'+e.message)}
}
$('#bk').onclick=exportBk;
$('#bki').onchange=async e=>{
  const f=e.target.files[0];e.target.value='';if(!f)return;
  try{
    const j=JSON.parse(await f.text());if(j.v!==1||!j.db?.days)throw Error('不是有效的備份檔');
    if(!await ask('還原備份？',`會取代目前所有資料（備份日期 ${j.at?.slice(0,10)||'不明'}）。`,'還原',true))return;
    for(const[id,v]of Object.entries(j.imgs||{}))await putImg(id,v);
    const old=db.p;db=j.db;db.p={...(db.p||{}),key:db.p?.key||old.key,gkey:db.p?.gkey||old.gkey,rm:db.p?.rm||old.rm};upgradeDb();fullNext=true;normalizeDb();keysSave();save();backfillSv();render();toast('已還原');dropOrphanImgs();
  }catch(err){toast('還原失敗：'+err.message)}
};

// ======================= 食物庫 =======================
const busy=new Set();var fe=null,md={img:null,items:[]};
const foodMatch=q=>db.foods.filter(f=>!q||f.name.toLowerCase().includes(q.toLowerCase())).sort((a,b)=>(b.used||0)-(a.used||0)||(a.so??-1)-(b.so??-1)||a.name.localeCompare(b.name,'zh-Hant'));  // 常用的在前；沒用過的：自己建的 → 常見食物（依常用程度） → 名稱
const CATS=[['staple','主食'],['protein','蛋白質'],['veg','蔬菜'],['fruit','水果'],['dairy','乳製品'],['drink','飲料'],['snack','點心'],['other','其他']];
const CATCOL=['#b8862b','#c1562f','#3f7a50','#c4453f','#4f78a8','#2a8a8a','#a8508e','#7d7068'];
// 分類圖示（線條風格，和 App 其他圖示一致）
const CATI={staple:'<path d="M4 12h16a8 8 0 0 1-16 0z"/><path d="M7.5 12c0-2.5 2-4.5 4.5-4.5s4.5 2 4.5 4.5"/>',
  protein:'<path d="M12 3c3.6 0 6 5.2 6 9.2A6 6 0 0 1 6 12.2C6 8.2 8.4 3 12 3z"/>',
  veg:'<path d="M5 19C5 11 10 5 19 5c0 9-6 14-14 14z"/><path d="M5 19l8-8"/>',
  fruit:'<path d="M12 7.5c-2-1.4-7-1.4-7 3.8C5 15.4 7.4 20 10 20c1 0 1.4-.5 2-.5s1 .5 2 .5c2.6 0 5-4.6 5-8.7 0-5.2-5-5.2-7-3.8z"/><path d="M12 7.5C12 5.5 13 4 15 3"/>',
  dairy:'<path d="M8.5 3h7v3l2.5 3.5V21H6V9.5L8.5 6z"/><path d="M6 10h12"/>',
  drink:'<path d="M6 7h12l-1.6 13H7.6z"/><path d="M12.5 7l2-4h3"/>',
  snack:'<circle cx="12" cy="12" r="8"/><circle cx="9.5" cy="9.5" r=".9"/><circle cx="14.5" cy="10" r=".9"/><circle cx="12.5" cy="14.5" r=".9"/><circle cx="8.8" cy="13.8" r=".9"/>',
  other:'<path d="M7 3v7M5 3v4.5a2 2 0 0 0 4 0V3M7 10v11"/><path d="M17 21V3c-2 1.5-3 4-3 8h3"/>'};
const catIcon=(id,sz=18)=>`<svg viewBox="0 0 24 24" width="${sz}" height="${sz}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CATI[id]||CATI.other}</svg>`;
function catColor(id){const i=CATS.findIndex(c=>c[0]===id);return CATCOL[i<0?7:i]}
function guessCat(name){
  const n=String(name||'');
  const T=[['snack',/餅乾|蛋糕|甜點|巧克力|糖果|冰淇淋|洋芋片|甜甜圈|泡芙|布丁|爆米花/],
    ['dairy',/牛奶|優格|起司|乳酪|奶昔|鮮奶/],
    ['drink',/茶|咖啡|可樂|汽水|果汁|豆漿|飲料|奶茶|湯/],
    ['fruit',/蘋果|香蕉|橘子|葡萄|西瓜|芭樂|奇異果|水果|莓|鳳梨|芒果/],
    ['veg',/青菜|花椰菜|菠菜|筍|菇類|蔬菜|絲瓜|苦瓜|豆芽|海帶|木耳/],
    ['protein',/雞|豬|牛|魚|蝦|蛋|豆腐|肉|排骨|火腿|培根|鮭魚|鯛魚|香腸/],
    ['staple',/飯|麵|粥|吐司|麵包|饅頭|水餃|麵線|蛋餅|煎餅|蔥油餅|刈包|漢堡|三明治|壽司|義大利麵|燕麥|玉米/]];
  for(const[c,re]of T)if(re.test(n))return c;return'other';
}
function foodIcon(f){const c=f.cat||guessCat(f.name),col=catColor(c);return`<span class="fic" style="background:color-mix(in srgb,${col} 16%,var(--card));color:${col}">${catIcon(c,20)}</span>`}
function mchips(f){return(f.protein_g?`<span class="mchip p">蛋${f.protein_g}</span>`:'')+(f.carb_g!=null?`<span class="mchip c">碳${f.carb_g}</span>`:'')+(f.fat_g!=null?`<span class="mchip f">脂${f.fat_g}</span>`:'')}
var curFcat='';
function renderFcatf(){
  $('#fcatf').innerHTML=['<button class="pill'+(curFcat?'':' on')+'" data-fcf="">全部</button>']
    .concat(CATS.map(([id,l])=>`<button class="pill${curFcat===id?' on':''}" data-fcf="${id}" style="display:inline-flex;gap:6px">${catIcon(id,16)}${l}</button>`)).join('');
}
$('#fcatf').onclick=e=>{const b=e.target.closest('[data-fcf]');if(!b)return;curFcat=b.dataset.fcf;renderFcatf();renderFoods()};
// 常見食物：衛福部食藥署「食品營養成分資料庫」換算成常用份量（data-tw-foods.js，用到才載入）
function loadTwFoods(){if(window.TW_FOODS)return Promise.resolve(window.TW_FOODS);if(window.__OTA?.files['data-tw-foods.js']!=null){window.__load('data-tw-foods.js');return Promise.resolve(window.TW_FOODS||[])}return new Promise((ok,no)=>{const s=document.createElement('script');s.src='data-tw-foods.js';s.onload=()=>ok(window.TW_FOODS||[]);s.onerror=()=>no(Error('常見食物資料載入失敗'));document.head.appendChild(s)})}
async function addTwFoods(){
  try{const L=await loadTwFoods(),have=new Set(db.foods.map(f=>f.name));let n=0;
    L.forEach(f=>{if(!have.has(f.name)){db.foods.push({id:newId('f'),used:0,...f});n++}});
    db.twSeed=1;save();renderFoods();toast(n?`已加入 ${n} 種常見食物`:'常見食物都已經在食物庫裡了')}
  catch(e){toast(e.message)}
}
function renderTwSeed(){
  const el=$('#twseed');if(db.twSeed){el.innerHTML='';return}
  el.innerHTML=`<div class="callout" style="margin-bottom:12px"><b>加入常見食物？</b><p style="margin:6px 0 10px">一次加入 85 種常見食物：白飯、雞蛋、雞胸肉、豆腐、蔬菜水果、手搖飲等。數字來自衛福部食藥署「食品營養成分資料庫」，份量都標示公克數。已經有同名的食物不會重複加入。</p><div class="row"><button class="sm" id="twyes">加入</button><button class="alt sm" id="twno">不用了</button></div></div>`;
  $('#twyes').onclick=addTwFoods;$('#twno').onclick=()=>{db.twSeed='no';save();renderFoods()};
}
$('#twadd').onclick=addTwFoods;
function renderFoods(){
  renderTwSeed();$('#twadd').hidden=!db.twSeed;
  const q=$('#fq').value.trim(),all=foodMatch(q).filter(f=>!curFcat||(f.cat||guessCat(f.name))===curFcat),sh=all.slice(0,30);
  $('#flist').innerHTML=sh.length?`<div class="grp">${sh.map(f=>`<button class="frow" data-f="${f.id}">${foodIcon(f)}<span class="mmain"><b>${esc(f.name)}</b><span class="chipr"><span class="mut">${esc(f.unit)}</span>　${mchips(f)}</span></span><span class="mk"><b>${f.kcal}</b><span>大卡</span></span></button>`).join('')}</div>`
    :`<div class="empty"><b>${db.foods.length?'找不到符合的食物':'食物庫是空的'}</b><span class="mut">${db.foods.length?'換個關鍵字或分類試試':'按右上角「＋」新增常吃的食物'}</span></div>`;
  if(all.length>30)$('#flist').insertAdjacentHTML('beforeend',`<p class="mut">共 ${all.length} 項，輸入關鍵字可縮小範圍</p>`);
  document.querySelectorAll('#flist [data-f]').forEach(b=>b.onclick=()=>openFoodSheet(db.foods.find(f=>f.id===b.dataset.f)));
  renderFcatf();
}
var fCat='',feSv=null;
function renderFcatSheet(){$('#fcat').innerHTML=CATS.map(([id,l])=>`<button class="pill${fCat===id?' on':''}" data-fc="${id}" style="flex-direction:column;gap:2px;min-height:52px">${catIcon(id,18)}${l}</button>`).join('')}
$('#fcat').onclick=e=>{const b=e.target.closest('[data-fc]');if(!b)return;fCat=b.dataset.fc;renderFcatSheet()};
function openFoodSheet(f){
  fe=f&&f.id||null;feSv=f?.sv?{sv:f.sv,kcal:f.kcal}:null;$('#fdt').textContent=fe?'編輯食物':'新增食物';
  $('#fn').value=f?.name||'';$('#fu').value=f?.unit||'1份';$('#fk').value=f?.kcal??'';$('#fp').value=f?.protein_g??'';$('#fc').value=f?.carb_g??'';$('#ff').value=f?.fat_g??'';$('#fb').value=f?.fiber_g??'';
  fCat=f?.cat||(f?.name?guessCat(f.name):'');renderFcatSheet();$('#fd').hidden=!fe;
  $('#fsrc').hidden=!f?.src;$('#fsrc').textContent=f?.src?'資料來源：'+f.src:'';
  openSheet($('#fdlg'));
}
$('#faddbtn').onclick=()=>openFoodSheet(null);
$('#fx').onclick=()=>closeSheet($('#fdlg'));
$('#fa').onclick=async()=>{
  const name=$('#fn').value.trim();if(!name)return toast('請先輸入食物名稱');toast('AI 估算中…');
  try{const t=await ai(`請估算這個食物的熱量與營養：${name}，份量：${$('#fu').value||'1份'}。只回傳 JSON：{"kcal":0,"protein_g":0,"carb_g":0,"fat_g":0,"fiber_g":0}`,'你是營養師，以台灣常見食物與份量為準，給合理的中間值。',300,true);
    const o=cleanNut(parseJson(t));$('#fk').value=o.kcal;$('#fp').value=o.protein_g??'';$('#fc').value=o.carb_g??'';$('#ff').value=o.fat_g??'';$('#fb').value=o.fiber_g??'';if(!fCat){fCat=guessCat(name);renderFcatSheet()}toast('已估算，請確認數字再儲存')}catch(e){toast('估算失敗：'+e.message)}
};
$('#fs').onclick=()=>{
  const name=$('#fn').value.trim(),kcal=+$('#fk').value;
  if(!name||$('#fk').value===''||!(kcal>=0))return toast('請填名稱與熱量');
  const nv=id=>$('#'+id).value===''?null:+$('#'+id).value;const rec={name,unit:$('#fu').value.trim()||'1份',kcal:Math.round(kcal),protein_g:+$('#fp').value||0,carb_g:nv('fc'),fat_g:nv('ff'),fiber_g:nv('fb'),cat:fCat||guessCat(name)};if(feSv&&feSv.kcal===rec.kcal)rec.sv=feSv.sv;
  const ex=fe?db.foods.find(f=>f.id===fe):db.foods.find(f=>f.name===name);   // 新增同名食物：更新原本那一筆，不重複
  if(ex){delete ex.sv;if(ex.src&&['unit','kcal','protein_g','carb_g','fat_g','fiber_g'].some(k=>String(ex[k]??'')!==String(rec[k]??'')))delete ex.src;Object.assign(ex,rec)}else db.foods.push({id:newId('f'),used:0,...rec});
  save();closeSheet($('#fdlg'));renderFoods();toast(ex&&!fe?`已更新食物庫裡的「${name}」`:'已儲存到食物庫');
};
$('#fd').onclick=()=>{
  const i=db.foods.findIndex(f=>f.id===fe);if(i<0)return;const f=db.foods[i];db.foods.splice(i,1);save();closeSheet($('#fdlg'));renderFoods();
  toast(`已刪除「${f.name}」`,{label:'復原',fn:()=>{db.foods.splice(Math.min(i,db.foods.length),0,f);save();renderFoods();toast('已復原')}});
};
$('#fq').oninput=renderFoods;
function saveToLibrary(a){showTab('food');setFt('food');openFoodSheet({name:a.name,unit:'1份',kcal:a.kcal,protein_g:a.protein_g,carb_g:a.carb_g,fat_g:a.fat_g,fiber_g:a.fiber_g,sv:a.sv})}


// ======================= 從食物庫挑選（新增餐點、固定餐共用） =======================
// 平常只顯示一排「常用」小標籤；打字才出現搜尋結果；「全部」開專門的挑選視窗（可按分類篩選、連續加好幾樣）。
const qfmt=q=>String(+(+q).toFixed(2));
function libMount(box,getItems,onChange){
  box.innerHTML=`<div class="libq"><input class="libs" type="search" placeholder="搜尋食物庫" enterkeyhint="search" autocomplete="off"><button type="button" class="alt sm liball"></button></div><div class="libpick"></div><div class="libsel"></div>`;
  const st={box,getItems,onChange,inp:box.querySelector('.libs')};
  st.inp.addEventListener('input',()=>libRender(st));
  box.querySelector('.liball').onclick=()=>openPicker(st);
  box.addEventListener('click',e=>{
    const a=e.target.closest('[data-la]');if(a){libAdd(st,a.dataset.la);return}
    const d=e.target.closest('[data-ld]');if(d){libQty(st,+d.dataset.ld,-.5);return}
    const i=e.target.closest('[data-li]');if(i){libQty(st,+i.dataset.li,.5);return}
    const r=e.target.closest('[data-lr]');if(r){st.getItems().splice(+r.dataset.lr,1);libRender(st);st.onChange()}
  });
  box.addEventListener('change',e=>{const q=e.target.closest('[data-lq]');if(q){const it=st.getItems()[+q.dataset.lq];it.qty=Math.max(0,+q.value||0);libRender(st);st.onChange()}});
  return st;
}
function libReset(st){st.inp.value='';libRender(st)}
function libAdd(st,id){const items=st.getItems(),f=db.foods.find(x=>x.id===id);if(!f)return;const e=items.find(x=>x.id===id);if(e)e.qty+=1;else items.push({...f,qty:1});libRender(st);st.onChange()}
function libQty(st,i,d){const it=st.getItems()[i];if(!it)return;it.qty=Math.max(.25,it.qty+d);libRender(st);st.onChange()}
const libCnt=(items,id)=>items.find(x=>x.id===id)?.qty||0;
// 精簡的一列：圖示、名稱、份量、熱量、右邊是「＋」或已選份數
function libRow(f,items,attr){const c=libCnt(items,f.id);return`<button type="button" class="lrow" data-${attr}="${f.id}">${foodIcon(f)}<span class="ln"><b>${esc(f.name)}</b><span>${esc(f.unit)}${useCourse()?'・'+foodS(f):f.protein_g?`・蛋白質 ${f.protein_g}g`:''}</span></span>${useCourse()?'':`<span class="lk">${f.kcal}<small> 大卡</small></span>`}<span class="lc${c?' on':''}">${c?'×'+qfmt(c):'+'}</span></button>`}
function libRender(st){
  const q=st.inp.value.trim(),items=st.getItems(),pick=st.box.querySelector('.libpick'),all=st.box.querySelector('.liball');
  all.hidden=!db.foods.length;all.textContent=`全部 ${db.foods.length}`;st.inp.hidden=!db.foods.length;
  if(!db.foods.length)pick.innerHTML='<p class="mut" style="margin:0">食物庫還是空的。到「食物庫」分頁新增常吃的食物，之後這裡點一下就能加入。</p>';
  else if(!q){
    const top=foodMatch('').slice(0,8);
    pick.innerHTML=`<div class="lhd">常用・點一下加入，再點一次加一份</div><div class="lchips">${top.map(f=>{const c=libCnt(items,f.id);return`<button type="button" class="lchip${c?' on':''}" data-la="${f.id}">${esc(f.name)}${useCourse()?'':`<small>${f.kcal}</small>`}${c?`<i>${qfmt(c)}</i>`:''}</button>`}).join('')}</div>`;
  }else{
    const res=foodMatch(q);
    pick.innerHTML=res.length?`<div class="lres">${res.slice(0,5).map(f=>libRow(f,items,'la')).join('')}</div>${res.length>5?`<p class="mut" style="margin:6px 2px 0">還有 ${res.length-5} 項，輸入更多字或按「全部」</p>`:''}`
      :`<p class="mut" style="margin:0">找不到「${esc(q)}」。可以直接寫在上面的說明裡，讓 AI 估算。</p>`;
  }
  const sel=st.box.querySelector('.libsel');
  sel.innerHTML=items.length?`<div class="lsel">${items.map((it,i)=>`<div class="lsr"><span class="ln"><b>${esc(it.name)}</b><span>${esc(it.unit)}・${useCourse()?(x=>x?svS(x.sv)||'不到半份':'沒有份數')(itemsSv([it])):Math.round(it.kcal*it.qty)+' 大卡'}</span></span><div class="qstep"><button type="button" class="alt" data-ld="${i}" aria-label="減少">−</button><input type="number" min="0.25" step="0.25" inputmode="decimal" value="${qfmt(it.qty)}" data-lq="${i}" aria-label="份數"><button type="button" class="alt" data-li="${i}" aria-label="增加">+</button></div><button type="button" class="x" data-lr="${i}" aria-label="移除">×</button></div>`).join('')}</div>`:'';
}
// 全部食物挑選視窗
let fp={st:null,cat:''};
function openPicker(st){fp={st,cat:''};$('#fpq').value=st.inp.value.trim();renderPicker();openSheet($('#fpk'))}
function renderPicker(){
  const st=fp.st,items=st.getItems(),q=$('#fpq').value.trim(),cats=CATS.filter(([id])=>db.foods.some(f=>(f.cat||guessCat(f.name))===id));
  $('#fpc').innerHTML=cats.length>1?[`<button class="pill${fp.cat?'':' on'}" data-fpc="">全部</button>`].concat(cats.map(([id,l])=>`<button class="pill${fp.cat===id?' on':''}" data-fpc="${id}" style="display:inline-flex;gap:6px">${catIcon(id,16)}${l}</button>`)).join(''):'';
  const L=foodMatch(q).filter(f=>!fp.cat||(f.cat||guessCat(f.name))===fp.cat),sh=L.slice(0,80);
  $('#fpl').innerHTML=sh.length?`<div class="lres">${sh.map(f=>libRow(f,items,'pa')).join('')}</div>${L.length>80?`<p class="mut">共 ${L.length} 項，輸入關鍵字可縮小範圍</p>`:''}`:'<p class="mut">沒有符合的食物</p>';
  const n=items.length,k=Math.round(items.reduce((a,i)=>a+i.kcal*i.qty,0));
  $('#fpok').textContent=n?`完成（已選 ${n} 樣${useCourse()?'':`・${k} 大卡`}）`:'完成';
}
$('#fpq').addEventListener('input',renderPicker);
$('#fpc').onclick=e=>{const b=e.target.closest('[data-fpc]');if(b){fp.cat=b.dataset.fpc;renderPicker()}};
$('#fpl').onclick=e=>{const b=e.target.closest('[data-pa]');if(!b)return;const st=fp.st,items=st.getItems(),f=db.foods.find(x=>x.id===b.dataset.pa);if(!f)return;const ex=items.find(x=>x.id===f.id);if(ex)ex.qty+=1;else items.push({...f,qty:1});st.onChange();renderPicker()};
const fpDone=()=>{if(fp.st){fp.st.inp.value='';libRender(fp.st)}};
$('#fpok').onclick=$('#fpkx').onclick=()=>{closeSheet($('#fpk'));fpDone()};$('#fpk')._onDismiss=fpDone;

// ======================= 新增餐點 =======================
const itemsTot=L=>L.reduce((a,i)=>({k:a.k+i.kcal*i.qty,p:a.p+(i.protein_g||0)*i.qty,c:a.c+(i.carb_g||0)*i.qty,f:a.f+(i.fat_g||0)*i.qty,b:a.b+(i.fiber_g||0)*i.qty}),{k:0,p:0,c:0,f:0,b:0}),mdTot=()=>itemsTot(md.items);
function updSum(){const t=mdTot();$('#msum').textContent=md.items.length?`食物庫已選合計：${useCourse()?(x=>x?svTxt(x.sv):'有食物缺少營養資料，算不出份數')(itemsSv(md.items)):`${Math.round(t.k)} kcal｜蛋白質 ${Math.round(t.p)}g`}`:'';
  $('#mgo').textContent=(!md.img&&!$('#mdesc').value.trim()&&md.items.length)?'直接加入':'AI 分析'}
var mq=[];
const nowT=()=>new Date().toTimeString().slice(0,5);
function nextMeal(){const n=mq.shift();if(n)openMeal(n.img,n.d,n.t,mq.length,n.note)}
function openMeal(img,d,t,left,note){
  md={img,items:[]};$('#mdesc').value='';$('#mdate').max=today();$('#mdate').value=d||today();$('#mtime').value=t||nowT();
  $('#mdp')._upd();$('#msnack').checked=false;$('#mcnt').textContent=left?`　（還有 ${left} 張待處理）`:'';$('#mnote').textContent=note||'';const pv=$('#mpv');pv.hidden=!img;if(img)pv.src=img;
  md.share=1;$('#mshw').hidden=!img;shMark();libReset(mLib);updSum();mtpMark();if(quickShot){quickShot=0;$('#mgo').onclick();return}openSheet($('#mdlg'));
}
$('#mdesc').oninput=updSum;
function shMark(){$('#mshr').querySelectorAll('button').forEach(b=>b.classList.toggle('on',+b.dataset.sh===(md.share||1)))}
$('#mshr').onclick=e=>{const b=e.target.closest('[data-sh]');if(b){md.share=+b.dataset.sh;shMark()}};
const mLib=libMount($('#mlib'),()=>md.items,updSum);
function dpInit(el,inp){
  const upd=()=>{const d=inp.value;if(!d){el.querySelector('.dl').textContent='請選日期';return}const t=today(),rel=d===t?'今天':d===addD(t,-1)?'昨天':d===addD(t,-2)?'前天':'',[,m,dd]=d.split('-');el.querySelector('.dl').textContent=`${rel?rel+' ':''}${+m}/${+dd}（${'日一二三四五六'[new Date(d+'T00:00').getDay()]}）`};
  const set=v=>{if(v>today())v=today();inp.value=v;upd()};
  el.onclick=e=>{const b=e.target.closest('button');if(!b)return;
    if(b.dataset.dd){const d=new Date((inp.value||today())+'T00:00');d.setDate(d.getDate()+ +b.dataset.dd);set(ymd(d))}
    else if(b.dataset.dset!==undefined){const d=new Date();d.setDate(d.getDate()-+b.dataset.dset);set(ymd(d))}};
  inp.max=today();inp.addEventListener('input',upd);inp.addEventListener('change',upd);el._upd=upd;
}
dpInit($('#mdp'),$('#mdate'));dpInit($('#gdp'),$('#gdate'));
$('#mtp').onclick=e=>{const b=e.target.closest('button');if(b){$('#mtime').value=b.dataset.tm;mtpMark()}};
$('#mtime').addEventListener('input',mtpMark);
function mtpMark(){const t=$('#mtime').value;$('#mtp').querySelectorAll('button').forEach(b=>b.classList.toggle('on',b.dataset.tm===t))}
// 點日期文字 → 打開系統日期選擇器
$('#mdlb').onclick=()=>{const i=$('#mdate');try{i.showPicker()}catch(e){i.focus();i.click()}};
// 相簿補登
var gdate=today(),guse=false;
function openGallery(lock){$('#gdate').max=today();$('#gdate').value=lock||today();$('#gdp')._upd();$('#guse').checked=false;openSheet($('#gdlg'))}
$('#gx').onclick=()=>closeSheet($('#gdlg'));
$('#ggo').onclick=()=>{gdate=$('#gdate').value||today();guse=$('#guse').checked;closeSheet($('#gdlg'));$('#gal').click()};
$('#gal').onchange=async e=>{
  const fs=[...e.target.files];e.target.value='';if(!fs.length)return;toast('讀取照片中…');
  const L=[];let bad=0,why='';for(const f of fs){let lm=f.lastModified?new Date(f.lastModified):new Date();if(ymd(lm)>today())lm=new Date();
    try{L.push({img:await shrink(f),d:guse?ymd(lm):gdate,t:lm.toTimeString().slice(0,5),note:guse?'日期與時間已依照片檔案時間預填，請確認是否正確。':`已套用你選的日期 ${gdate}，時間請確認。`})}catch(err){bad++;why=err.message}}
  if(!L.length)return toast(why||'沒有可用的照片');
  if(bad)toast(`有 ${bad} 張照片無法讀取，已略過`);
  L.sort((a,b)=>(a.d+a.t).localeCompare(b.d+b.t));mq=L;nextMeal();
};
// 拍照後直接送 AI（餐別依時間判斷，之後點那一餐可改）；從歷史某天補登則照舊打開視窗
var quickShot=0;
$('#cam').onchange=async e=>{const f=e.target.files[0];const lk=e.target.dataset.lock;delete e.target.dataset.lock;e.target.value='';if(!f)return;try{const im=await shrink(f);quickShot=!lk;openMeal(im,lk||undefined)}catch(err){quickShot=0;toast(err.message)}};
// 補照片／換照片（attT = [日期, 餐點 id]）
var attT=null;
$('#att').onchange=async e=>{
  const f=e.target.files[0];e.target.value='';if(!f||!attT)return;const m=findMeal(attT[0],attT[1])?.m;if(!m)return;
  try{const im=await shrink(f),old=m.imgId;m.imgId=newId('i');await putImg(m.imgId,im);if(old)delImg(old);save();render();if($('#msd').open&&ms&&ms.id===m.id)openMealSheet(attT[0],m.id);toast('已補上照片')}catch(err){toast(err.message)}
};
$('#mx').onclick=()=>{closeSheet($('#mdlg'));nextMeal()};$('#mdlg')._onDismiss=()=>setTimeout(nextMeal,0);
$('#mgo').onclick=async()=>{
  const desc=$('#mdesc').value.trim(),items=md.items.filter(i=>i.qty>0),img=md.img;
  if(!img&&!desc&&!items.length)return toast('請拍照、輸入說明或選擇食物');
  let dkey=$('#mdate').value||today();if(dkey>today())dkey=today();
  const m={id:newId('m'),t:$('#mtime').value||nowT()};if($('#msnack').checked)m.snack=true;if(desc)m.desc=desc;if(img&&md.share<1)m.share=md.share;
  if(items.length){m.items=items.map(itemRec);items.forEach(i=>{const f=db.foods.find(x=>x.id===i.id);if(f)f.used=(f.used||0)+1})}
  const tt=mdTot(),fromLib=()=>({name:items.map(i=>`${i.name}×${i.qty}`).join('、'),kcal:Math.round(tt.k),protein_g:Math.round(tt.p),...(items.every(i=>i.carb_g!=null)?{carb_g:Math.round(tt.c)}:{}),...(items.every(i=>i.fat_g!=null)?{fat_g:Math.round(tt.f)}:{}),fiber_g:Math.round(tt.b),note:'來自食物庫',...(itemsSv(items)||{})});
  closeSheet($('#mdlg'));
  if(img)await keepImg(m,img);
  day(dkey).meals.push(m);day(dkey).meals.sort(byT);
  if(!img&&!desc){m.ai=fromLib();save();render();toast(dkey===today()?'已加入':`已加入 ${dkey}`);if(dkey!==today())jumpTo(dkey);nextMeal();return}
  busy.add(m);save();render();toast(dkey===today()?'AI 分析中…':`已加入 ${dkey}，AI 分析中…`);const more=mq.length;nextMeal();if(!more&&dkey!==today())jumpTo(dkey);
  try{applyAI(m,await runMealAI(img,desc,items));if(!m.q&&!mq.length)setTimeout(()=>mealReport(dkey,m),0)}
  catch(err){toast('分析失敗：'+err.message+(items.length?'（已先用食物庫數字）':'，可點這餐重試或手動填數字'));if(items.length)m.ai=fromLib();else m.aiErr=err.message}
  busy.delete(m);save();render();
};
// ---------- AI 餐點辨識：逐項拆解、參考使用者自己的資料、不確定時提問 ----------
const MEAL_SYS='你是台灣的營養師，擅長從照片估算台灣常見餐點（便當、自助餐、麵店、小吃、早餐店、手搖飲、超商）。估算步驟：1) 列出畫面中每一樣食物；2) 用碗盤、餐具、便當盒、手等當比例尺，估計每樣的份量與克數（例如一般飯碗約 200g 白飯、便當的飯約 250g）；3) 把看不到的油、醬汁、勾芡、湯汁算進去（炒菜、炸物、滷味都要算油）；4) 依台灣食品營養成分資料庫的數值算出每一樣的營養素。估算要務實，不確定時取合理中間值。使用者提供的說明、指定的已知食物、常吃食物的數據、過去的修正，都優先於你對照片的推測。';
const MEAL_FMT='\n\n只回傳 JSON，格式：{"name":"這餐的簡短名稱","items":[{"name":"白飯","amount":"約1碗","grams":200,"kcal":280,"protein_g":5,"carb_g":62,"fat_g":1,"fiber_g":1,"starch_sv":4,"protein_sv":0,"veg_sv":0,"fruit_sv":0,"dairy_sv":0,"fat_sv":0,"protein_src":"無","protein_fat":"無","kind":"無"}],"note":"一句話說明主要的不確定處","confidence":"high 或 medium 或 low","question":null}'
  +'\n規則：items 每一樣都要有完整數字；使用者指定的已知食物也要列在 items 裡。只有在你真的不確定、而且答案會讓總熱量差 20% 以上時，才把 question 設成 {"text":"一個簡短問題","options":["選項1","選項2"]}（例如飯量、有沒有吃完、飲料甜度），options 2～4 個、每個不超過 8 個字；否則 question 為 null。'
  +'\n隱形油脂：炒、炸、煎、滷、勾芡、拌醬、淋醬的食物，請把看不到的烹調用油與醬料另外列成一項（例如「烹調用油」「肉燥醬汁」「沙拉醬」），寫出估計克數與熱量，不要混在主食材裡，讓使用者可以自己調整。包裝食品看得到營養成分表時，以包裝上的數字為準。'
  +'\n份數（依台灣食物代換表）：starch_sv＝全穀雜糧類份數（1 份＝碳水 15g，1 標準碗飯＝4 份；勾芡的菜也算，約 1 份；蒟蒻不算；蔬菜本身的碳水不算）；protein_sv＝豆魚蛋肉類份數（1 份＝蛋白質 7g，約半掌心、生肉 35g、雞蛋 1 顆、無糖豆漿 190ml）；veg_sv＝蔬菜份數（1 份＝100g，葉菜約 1/2 碗、菇類瓜類 1 碗）；fruit_sv＝水果份數（1 份＝碳水 15g，例如蘋果 1 個、香蕉 1/2 根）；dairy_sv＝乳品份數（1 份＝鮮奶 240ml、優格 210g）；fat_sv＝油脂份數（1 份＝脂肪 5g：烹調用油 1 茶匙、美乃滋、沙拉醬、花生醬、堅果、培根；肉本身的脂肪不算，已算在豆魚蛋肉的脂肪等級裡）；可到 0.5 份。protein_fat＝這項蛋白質的脂肪等級：低脂（雞胸、魚、蝦、無糖豆漿、蛋白）、中脂（蛋、豬牛瘦肉、豆腐、豆干）、高脂（秋刀魚、鯖魚、百頁豆腐）、超高脂（梅花、五花、豬蹄膀、牛腩、香腸、熱狗）、無。含糖飲料的糖每 15g 算 1 份澱粉（starch_sv），珍珠、粉粿大杯約 2 份；奶茶、拿鐵的牛奶算 dairy_sv（大杯約 1.5 份、中杯 1 份）。kind＝這項是不是「含糖飲料」或「泡麵」，都不是填「無」。protein_src＝這項蛋白質的主要來源：豆（豆製品）、白肉（魚、海鮮、雞鴨鵝）、紅肉（豬牛羊）、加工肉（火腿、培根、香腸、絞肉製品、罐頭肉）、蛋、無。';
// 使用者自己的資料：常吃食物（食物庫）＋過去修正過的估算
function calibCtx(){
  const fs=foodMatch('').slice(0,25).map(f=>`${f.name}（${f.unit}）${f.kcal}kcal、蛋白質${f.protein_g||0}g`).join('；');
  const cs=(db.calib||[]).slice(-12).map(c=>c.part?`「${c.name}」裡的「${c.part}」：AI 估 ${c.from}，實際是 ${c.to}`:`「${c.name}」：AI 估 ${c.from} 大卡，實際是 ${c.to} 大卡`).join('\n');
  return(fs?`\n\n使用者常吃食物的實際數據（同樣的食物請直接採用這些數字）：${fs}`:'')+(cs?`\n\n使用者過去修正過的估算（代表這位使用者的份量習慣，類似的餐點請參考調整）：\n${cs}`:'');
}
const n0=v=>Math.max(0,Math.round(+v||0));
// 份數：s 澱粉、d 豆魚蛋肉、v 蔬菜、fr 水果、mk 乳品；src＝蛋白質來源（豆／白肉／紅肉／加工肉／蛋）
const hsv=v=>v==null||v===''||!isFinite(+v)?0:Math.max(0,Math.round(+v*2)/2);
const svOf=x=>x.starch_sv==null&&x.protein_sv==null?{}:{s:hsv(x.starch_sv),d:hsv(x.protein_sv),v:hsv(x.veg_sv),fr:hsv(x.fruit_sv),mk:hsv(x.dairy_sv),o:hsv(x.fat_sv),src:String(x.protein_src||'無').slice(0,4),pf:String(x.protein_fat||'無').slice(0,4),kd:/含糖飲料|泡麵/.test(x.kind||'')?String(x.kind).match(/含糖飲料|泡麵/)[0]:''};
const SRC={'豆':'plant','白肉':'white','紅肉':'red','加工肉':'proc','蛋':'egg'};
function partsTotal(parts){const t={kcal:0,protein_g:0,carb_g:0,fat_g:0,fiber_g:0};parts.forEach(q=>{const x=q.x??1;t.kcal+=q.k*x;t.protein_g+=q.p*x;t.carb_g+=q.c*x;t.fat_g+=q.f*x;t.fiber_g+=q.b*x});Object.keys(t).forEach(k=>t[k]=Math.round(t[k]));
  if(parts.some(q=>q.s!=null)){const v={s:0,d:0,v:0,fr:0,mk:0,o:0,plant:0,white:0,red:0,proc:0,egg:0,hiF:0,lo:0,mid:0};parts.forEach(q=>{const x=q.x??1;['s','d','v','fr','mk','o'].forEach(k=>v[k]+=(q[k]||0)*x);const c=SRC[q.src];if(c)v[c]+=(q.d||0)*x;if(q.pf==='高脂'||q.pf==='超高脂')v.hiF+=(q.d||0)*x;if(q.pf==='低脂')v.lo+=(q.d||0)*x;if(q.pf==='中脂')v.mid+=(q.d||0)*x;if(q.kd==='含糖飲料')v.drink=1;if(q.kd==='泡麵')v.noodle=1});Object.keys(v).forEach(k=>v[k]=Math.round(v[k]*2)/2);t.sv=v}
  return t}
// 食物庫 → 每 1 單位的份數（先不四捨五入）。依分類換算；資料不夠算不出來就回傳 null
const MEATN=/雞|鴨|鵝|豬|牛(?!奶|乳|油|蒡|番茄|軋)|羊(?!奶|乳)|魚|蝦|肉(?!桂)|排骨|海鮮|鮭|鯖|鮪|干貝|蛤|花枝|火腿|培根|香腸|熱狗/,EGGN=/蛋(?!糕|塔|捲|白質)/,SOYN=/豆(?:漿|腐|干|乾|包|皮)|毛豆|黃豆|黑豆|豆花/,NUTN=/杏仁果|花生(?!醬)|腰果|核桃|開心果|堅果/;
const srcOf=n=>SOYN.test(n)?'豆':/火腿|培根|香腸|熱狗|貢丸|肉鬆|罐頭/.test(n)?'加工肉':/豬|牛(?!奶|乳|油|蒡|番茄|軋)|羊(?!奶|乳)|排骨/.test(n)?'紅肉':EGGN.test(n)?'蛋':MEATN.test(n)?'白肉':'無';
function foodSv(f){
  const Z={s:0,d:0,v:0,fr:0,mk:0,o:0,src:'無',pf:'無',kd:''},n=String(f.name||''),lib=f.cat?f:db.foods.find(x=>x.name===n)||f,cat=lib.cat||guessCat(n);
  if(f.sv){const w=f.sv,top=(o,x)=>Object.entries(o).reduce((a,b)=>(w[b[0]]||0)>(w[a[0]]||0)?b:a,['',x])[1];
    return{...Z,s:w.s||0,d:w.d||0,v:w.v||0,fr:w.fr||0,mk:w.mk||0,o:w.o||0,src:top({plant:'豆',white:'白肉',red:'紅肉',proc:'加工肉',egg:'蛋'},'無'),pf:top({lo:'低脂',mid:'中脂',hiF:'高脂'},'無'),kd:w.drink?'含糖飲料':w.noodle?'泡麵':''}}
  const k=+f.kcal||0,p=+f.protein_g||0,c=f.carb_g,fa=+f.fat_g||0,g=+(/(\d+(?:\.\d+)?)\s*(?:g|公克|克)/i.exec(f.unit||'')||[])[1]||0,cs=k?(c||0)*4/k:0,src=srcOf(n);
  const pro=d=>({d,src,pf:!d||f.fat_g==null?'無':fa/d<=3.8?'低脂':fa/d<=7.5?'中脂':'高脂'});
  if(cat==='veg')return{...Z,v:g?g/100:k/25};
  if(cat==='fruit')return c==null&&!k?null:{...Z,fr:c!=null?c/15:k/60};
  if(NUTN.test(n))return{...Z,o:(fa||k/9)/5};
  if(cat==='dairy'||(cat==='drink'&&/拿鐵|歐蕾|鮮奶|鮮乳|牛奶|牛乳/.test(n))){if(!p)return null;const mk=p/8,x=((c||0)-mk*12)/15,sg=x>=.3?x:0;return{...Z,mk,s:sg,kd:sg&&cat==='drink'?'含糖飲料':''}}
  if(SOYN.test(n)&&(cat==='drink'||cat==='protein'))return p?{...Z,...pro(p/7),s:cat==='drink'&&cs>.35?c/15:0,kd:cat==='drink'&&cs>.35?'含糖飲料':''}:null;
  if(cat==='drink')return c==null?(k<=10?Z:null):{...Z,s:c/15,o:fa/5,kd:c>=5&&!/酒|湯/.test(n)?'含糖飲料':''};
  if(cat==='protein'&&cs<.35)return p?{...Z,...pro(p/7)}:null;
  // 主食與混合餐點：飯、地瓜等照份量指南的重量，其他用碳水 ÷ 15
  const gw=g&&[[/^(?:白|糙米|五穀|十穀|胚芽|紫米|雜糧)米?飯/,40],[/^.{0,2}(?:地瓜|芋頭)(?!葉|球)/,55],[/^南瓜/,85],[/^馬鈴薯/,90]].find(([re])=>re.test(n));
  if(cat==='staple'&&c==null)return{...Z,s:gw?g/gw[1]:k/70};
  if(c==null)return null;
  if(cat==='staple'||cat==='protein'||src!=='無'){const s=gw?g/gw[1]:c/15,d=src==='無'?0:Math.max(0,(p-s*2)/7);return{...Z,s,d,src,o:k&&fa*9/k>.25?Math.max(0,fa-d*5)/5:0}}
  return{...Z,...lbSvRaw({k,p,c,f:fa}),kd:/泡麵|杯麵/.test(n)?'泡麵':''};
}
// 一餐裡的食物庫項目 → {parts, sv}；有任何一項換算不出來就回傳 null，避免份數少算
function itemsSv(items){
  if(!items?.length)return null;const parts=[];
  for(const i of items){const v=foodSv(i);if(!v)return null;parts.push({n:i.name,a:i.unit,g:null,k:+i.kcal||0,p:+i.protein_g||0,c:+i.carb_g||0,f:+i.fat_g||0,b:+i.fiber_g||0,x:+i.qty||1,...v})}
  return{parts,sv:partsTotal(parts).sv};
}
const itemRec=({name,unit,qty,kcal,protein_g,carb_g,fat_g,fiber_g,cat,sv})=>({name,unit,qty,kcal,protein_g,carb_g,fat_g,fiber_g,...(cat?{cat}:{}),...(sv?{sv}:{})});
// 只列有份數的類別（食物庫清單用）
const svS=v=>[['s','澱粉'],['d','豆魚蛋肉'],['v','蔬菜'],['fr','水果'],['mk','乳品'],['o','油脂']].filter(([k])=>hsv(v[k])>0).map(([k,l])=>`${l} ${hsv(v[k])}`).join('・');
const foodS=f=>{const v=foodSv(f);return v?svS(v)||'不到半份':'沒有份數'};
// 以前用食物庫加的餐點、固定餐補上份數（使用者改過數字的不動）
function backfillSv(){
  let n=0;const fix=(a,items)=>{const r=itemsSv(items);if(r){a.sv=r.sv;a.parts=r.parts;n++}};
  Object.values(db.days).forEach(d=>d.meals.forEach(m=>{const a=m.ai;if(a&&!a.sv&&!a.edited&&!a.parts&&m.items&&/^(來自食物庫|固定餐)$/.test(a.note||''))if(sameK(a,m.items))fix(a,m.items)}));
  db.routines.forEach(x=>{if(x.ai&&!x.ai.sv&&x.items&&sameK(x.ai,x.items))fix(x.ai,x.items)});
  if(n){save();render()}
}
const sameK=(a,items)=>a.kcal!=null&&Math.abs(itemsTot(items).k-a.kcal)<=1;
// 回傳 {ai, q}：ai 是這餐的營養（含 parts 逐項），q 是 AI 想問使用者的問題（沒有就是 null）
async function runMealAI(img,desc,items,hints){
  const parts=[];if(img)parts.push({type:'image',source:{type:'base64',media_type:'image/jpeg',data:img.split(',')[1]}});
  parts.push({type:'text',text:(img?'請辨識這餐並估算份量與營養。':'請根據以下說明估算這餐的份量與營養。')
    +(desc?`\n使用者補充說明（請優先採用）：${desc}`:'')
    +(items.length?`\n使用者指定的已知食物（數字以此為準，其他有出現的食物再自行估算）：${items.map(i=>`${i.name}×${i.qty}（1 份＝${i.unit}，約 ${i.kcal}kcal、蛋白質 ${i.protein_g||0}g${i.carb_g!=null?`、碳水 ${i.carb_g}g`:''}${i.fat_g!=null?`、脂肪 ${i.fat_g}g`:''}）`).join('、')}`:'')
    +(hints?`\n使用者的補充或修正（請優先採用）：${hints}`:'')+calibCtx()+MEAL_FMT});
  const o=parseJson(await ai(parts,MEAL_SYS,4000,true));
  const L=(Array.isArray(o.items)?o.items:[]).filter(x=>x&&x.name).slice(0,15).map(x=>({n:String(x.name).slice(0,30),a:String(x.amount||'').slice(0,20),g:numOrNull(x.grams),k:n0(x.kcal),p:n0(x.protein_g),c:n0(x.carb_g),f:n0(x.fat_g),b:n0(x.fiber_g),x:1,...svOf(x)}));
  const tot=L.length?partsTotal(L):cleanNut(o);if(!(tot.kcal>0)&&!L.length)throw Error('AI 沒有估出熱量，請補充說明後再試');
  const conf=['high','medium','low'].includes(o.confidence)?o.confidence:undefined;
  const q=o.question&&o.question.text&&Array.isArray(o.question.options)&&o.question.options.length?{text:String(o.question.text).slice(0,60),opts:o.question.options.slice(0,4).map(x=>String(x).slice(0,12))}:null;
  return{ai:{name:String(o.name||desc||'餐點').slice(0,60),...tot,note:o.note?String(o.note).slice(0,120):undefined,...(L.length?{parts:L}:{}),...(conf?{conf}:{}),aiK:tot.kcal},q};
}
// 沒有分析結果的餐點（失敗或舊版留下的）：列出來，一鍵依序重試
function failedMeals(){const L=[];for(let i=0;i<3;i++){const k=addD(today(),-i);(db.days[k]?.meals||[]).forEach(m=>{if(!m.ai&&!busy.has(m)&&(m.imgId||m.desc||m.items?.length))L.push([k,m])})}return L}
function renderFails(){
  const L=failedMeals(),el=$('#mfail');
  el.innerHTML=L.length?`<div class="callout warn" style="margin-bottom:10px"><b>有 ${L.length} 餐還沒有分析結果</b><p style="margin:4px 0 10px;font-size:14px">${esc(L.find(([,m])=>m.aiErr)?.[1].aiErr||'可能是網路或 AI 額度的問題')}</p><button class="sm" id="mretry">全部重試</button></div>`:'';
  const b=$('#mretry');if(b)b.onclick=retryFailed;
}
async function retryFailed(){
  const L=failedMeals();if(!L.length)return;L.forEach(([,m])=>busy.add(m));render();toast(`依序重新分析 ${L.length} 餐…`);let ok=0;
  for(const[,m]of L){
    try{const img=m.imgId?await getImg(m.imgId).catch(()=>null):null;applyAI(m,await runMealAI(img,m.desc||'',m.items||[]));ok++}
    catch(e){m.aiErr=e.message}
    busy.delete(m);save();render();
  }
  toast(ok===L.length?`${ok} 餐都分析好了`:`成功 ${ok} 餐，${L.length-ok} 餐失敗：${L.find(([,m])=>!m.ai)?.[1].aiErr||''}`);
}
// 分食比例：AI 估的是照片裡的整份，再依「這餐我吃了 ½」等比例換算（每一項的份量倍數都設成這個比例，之後還能逐項調整）
const SHL={'0.75':'¾','0.5':'½','0.33':'⅓','0.25':'¼'};
function applyShare(a,sh){
  if(!(sh>0&&sh<1))return a;
  if(a.parts?.length){a.parts.forEach(q=>q.x=sh);Object.assign(a,partsTotal(a.parts))}
  else['kcal','protein_g','carb_g','fat_g','fiber_g'].forEach(f=>{if(a[f]!=null)a[f]=Math.round(a[f]*sh)});
  a.aiK=a.kcal;a.note=(a.note?a.note+'；':'')+`已依「吃了 ${SHL[String(sh)]||sh}」換算`;return a;
}
function applyAI(m,r){m.ai=applyShare(r.ai,m.share);delete m.aiErr;if(r.q)m.q=r.q;else delete m.q}
// 記完一餐立刻回報：這餐幾大卡、今天累積與剩餘、蛋白質還差多少
function mealReport(k,m){
  const a=m.ai;if(!a)return;
  if(useCourse()){let s=`「${a.name}」`+(a.sv?svTxt(a.sv):'已記錄（沒有份數資料）');const T=svTargets(targets(k),k),{v}=svDay(day(k)),lim=T?starchLim(k,T,v):0;
    if(k===today()&&T&&a.sv)s+=`｜今天澱粉 ${v.s}/${lim}${v.s>lim?'（超過）':''}，豆魚蛋肉${v.d>=T.day.d?'已達標':`還差 ${T.day.d-v.d} 份`}`;
    return toast(s,k===today()?{label:'看份數',fn:()=>{showTab('today');setTimeout(()=>$('#nxt').scrollIntoView({behavior:'smooth',block:'center'}),80)}}:undefined)}
  if(a.kcal==null)return;let s=`「${a.name}」${a.kcal} 大卡`;const tg=k===today()&&targets(k);
  if(tg&&tg.kcal){const{t}=nutSum([day(k)]),left=Math.round(tg.kcal-t.kcal),pg=Math.round((tg.p||0)-t.p),fo=tg.f?Math.round(t.f-tg.f):0;
    s+=`｜今天 ${Math.round(t.kcal)}／${tg.kcal}，${left>=0?`還剩 ${left}`:`超過 ${-left}`} 大卡`+(tg.p&&pg>0?`，蛋白質還差 ${pg}g`:'')+(fo>0?`，脂肪超過 ${fo}g`:'')}
  toast(s,k===today()?{label:'看額度',fn:()=>{showTab('today');setTimeout(()=>$('#nxt').scrollIntoView({behavior:'smooth',block:'center'}),80)}}:undefined);
}
// 回答 AI 的問題 → 帶著答案重新估算
async function answerQ(k,id,i){
  const f=findMeal(k,id);if(!f||!f.m.q)return;const m=f.m,q=m.q;delete m.q;
  if(i<0){save();render();return}
  const img=m.imgId?await getImg(m.imgId).catch(()=>null):null;
  busy.add(m);save();render();toast('依你的回答重新估算…');
  try{applyAI(m,await runMealAI(img,m.desc||'',m.items||[],`問題「${q.text}」的答案是「${q.opts[i]}」`));setTimeout(()=>mealReport(k,m),0)}catch(e){m.q=q;toast('重新估算失敗：'+e.message)}
  busy.delete(m);save();render();
}
document.addEventListener('click',e=>{const b=e.target.closest('[data-qa]');if(b){const[k,id,i]=b.dataset.qa.split('|');answerQ(k,id,+i)}});
function renderQs(){
  const L=[];for(let i=0;i<3;i++){const k=addD(today(),-i);(db.days[k]?.meals||[]).forEach(m=>{if(m.q&&!busy.has(m))L.push([k,m])})}
  $('#mqs').innerHTML=L.map(([k,m])=>`<div class="callout qcard"><b>AI 想確認：${esc(m.ai?.name||'這餐')}${k!==today()?`（${+k.slice(5,7)}/${+k.slice(8)}）`:''}</b><p>${esc(m.q.text)}</p><div class="pills">${m.q.opts.map((o,i)=>`<button class="pill" data-qa="${k}|${m.id}|${i}">${esc(o)}</button>`).join('')}<button class="pill" data-qa="${k}|${m.id}|-1" style="color:var(--mut)">不用了</button></div></div>`).join('');
}

// ======================= 餐點編輯視窗 =======================
var ms=null,msOrig=null,msParts=[],msSv=null,msPT=null;   // msPT：目前逐項加總的份數，調整某一項時只加減差額，保留手動改過的份數
// 份數欄位：s 澱粉、d 豆魚蛋肉、v 蔬菜、o 油脂、fr 水果、mk 乳品
const SVF=['s','d','v','o','fr','mk'];
function svFill(v){msSv=v?{...v}:null;SVF.forEach(f=>$('#sv-'+f).value=v?+(v[f]||0):'')}
const svChanged=()=>SVF.some(f=>{const x=$('#sv-'+f).value;return msSv?hsv(x)!==(msSv[f]||0):x!==''});
// 把使用者填的份數併回去；豆魚蛋肉改了，來源（豆／白肉…）和低脂中脂照比例縮放
function svRead(){
  if(!svChanged())return msSv;const b=msSv||{s:0,d:0,v:0,fr:0,mk:0,o:0,plant:0,white:0,red:0,proc:0,egg:0,hiF:0,lo:0,mid:0},v={...b};SVF.forEach(f=>v[f]=hsv($('#sv-'+f).value));
  if(v.d!==b.d)['plant','white','red','proc','egg','hiF','lo','mid'].forEach(f=>v[f]=b.d?hsv((b[f]||0)*v.d/b.d):0);return v}
function renderParts(note){
  const el=$('#se-parts');if(!msParts.length){el.innerHTML='';return}const cm=useCourse(),isAi=curMeal()?.m.ai?.aiK!=null,ps=q=>{const v={};SVF.forEach(f=>v[f]=(q[f]||0)*q.x);return svS(v)};
  el.innerHTML=`<span class="lb">${isAi?'AI 拆解':'內容'}（調整份量，下面的數字會自動重算）</span><div class="lsel parts">${msParts.map((q,i)=>`<div class="lsr${q.x?'':' off'}"><span class="ln"><b>${esc(q.n)}</b><span>${esc(q.a||'')}${q.g?`・約 ${Math.round(q.g*(q.x||1))}g`:''}${cm&&q.s!=null&&ps(q)?`・${ps(q)}`:''}</span></span><div class="qstep"><button type="button" class="alt" data-pd="${i}" aria-label="減少">−</button><input type="number" min="0" step="0.25" inputmode="decimal" value="${qfmt(q.x)}" data-px="${i}" aria-label="份量倍數"><button type="button" class="alt" data-pi="${i}" aria-label="增加">+</button></div>${cm?'':`<span class="pk">${Math.round(q.k*q.x)}</span>`}</div>`).join('')}</div>`
    +(note?`<p class="mut" style="margin:6px 2px 10px;font-size:13px">${isAi?'AI：':''}${esc(note)}</p>`:'<div style="height:8px"></div>');
}
function partsToFields(){const t=partsTotal(msParts);[['k','kcal'],['p','protein_g'],['c','carb_g'],['f','fat_g'],['b','fiber_g']].forEach(([x,y])=>$('#se-'+x).value=t[y]);if(t.sv){const c=svRead(),b=msPT||t.sv,v={...t.sv};if(c&&msPT)Object.keys(v).forEach(k=>{if(typeof v[k]==='number')v[k]=hsv((c[k]||0)+t.sv[k]-(b[k]||0))});msPT=t.sv;svFill(v)}renderParts(curMeal()?.m.ai?.note)}
$('#se-parts').addEventListener('click',e=>{const d=e.target.closest('[data-pd]'),u=e.target.closest('[data-pi]');if(!d&&!u)return;const q=msParts[+(d||u).dataset[d?'pd':'pi']];q.x=Math.max(0,+(q.x+(d?-.25:.25)).toFixed(2));partsToFields()});
$('#se-parts').addEventListener('change',e=>{const i=e.target.dataset.px;if(i==null)return;msParts[+i].x=Math.max(0,+e.target.value||0);partsToFields()});
// 記住使用者的修正，之後辨識時給 AI 參考
function logCalib(a,v){
  if(a.aiK==null)return;   // 只記 AI 估算的修正；食物庫、營養標示、固定餐不是估算
  const L=db.calib||(db.calib=[]),name=a.name||'餐點';let n=0;
  msParts.forEach(q=>{if(Math.abs(q.x-q.x0)>=.01){L.push({name,part:q.n,from:q.a||`${q.k} 大卡`,to:q.x?`${qfmt(q.x)} 倍（約 ${Math.round(q.k*q.x)} 大卡${q.g?`、${Math.round(q.g*q.x)}g`:''}）`:'沒有吃',at:today()});n++}});
  if(!n&&a.aiK&&v.kcal!=null&&Math.abs(v.kcal-msOrig.kcal)>Math.max(30,msOrig.kcal*.1))L.push({name,from:msOrig.kcal,to:Math.round(v.kcal),at:today()});
  if(L.length>40)L.splice(0,L.length-40);
}
function findMeal(k,id){const d=db.days[k];if(!d)return null;const i=d.meals.findIndex(x=>x.id===id);return i<0?null:{d,i,m:d.meals[i]}}
const curMeal=()=>ms&&findMeal(ms.k,ms.id);
async function openMealSheet(k,id){
  const f0=findMeal(k,id);if(!f0)return;const m=f0.m;ms={k,id};const a=m.ai||{},f=v=>v==null?'':v;
  $('#se-n').value=a.name||'';$('#se-d').value=m.desc||'';[['k','kcal'],['p','protein_g'],['c','carb_g'],['f','fat_g'],['b','fiber_g']].forEach(([x,y])=>$('#se-'+x).value=f(a[y]));
  $('#se-t').value=m.t||'';$('#se-s').checked=isSnack(m);msOrig={name:a.name||'',kcal:a.kcal,protein_g:a.protein_g,carb_g:a.carb_g,fat_g:a.fat_g,fiber_g:a.fiber_g};
  msParts=(a.parts||[]).map(q=>({...q,x0:q.x??1,x:q.x??1}));renderParts(a.note);svFill(a.sv);msPT=msParts.length?partsTotal(msParts).sv||null:null;
  {const cm=useCourse();$('#se-svb').hidden=!cm;$('#se-nut').open=!cm;$('#se-nut>summary').hidden=!cm}
  $('#se-err').hidden=!(!m.ai&&m.aiErr);$('#se-err').textContent=m.aiErr?`上次辨識失敗：${m.aiErr}。可以按「儲存並重新辨識」再試一次，或直接填數字。`:'';
  $('#se-ph').textContent=m.imgId?'換照片':'補照片';$('#se-lib').hidden=!m.ai;
  const im=$('#se-img');im.hidden=!m.imgId;im.removeAttribute('src');
  openSheet($('#msd'));
  if(m.imgId){const v=await getImg(m.imgId).catch(()=>null);if(v)im.src=v;else im.hidden=true}
}
const sv=id=>{const v=$('#'+id).value;return v===''?null:+v};
const sheetVals=()=>({kcal:sv('se-k'),protein_g:sv('se-p'),carb_g:sv('se-c'),fat_g:sv('se-f'),fiber_g:sv('se-b')});
function sheetMeta(f){const m=f.m,d=$('#se-d').value.trim();if(d)m.desc=d;else delete m.desc;m.t=$('#se-t').value||m.t;m.snack=$('#se-s').checked;f.d.meals.sort(byT)}
$('#se-save').onclick=()=>{
  const f=curMeal();if(!f)return closeSheet($('#msd'));const m=f.m,v=sheetVals();
  if(v.kcal!=null&&!(v.kcal>=0))return toast('熱量數字不正確');
  const a=m.ai||(m.ai={});logCalib(a,v);
  Object.assign(a,{name:$('#se-n').value.trim()||a.name||'自訂餐點',kcal:v.kcal==null?null:Math.round(v.kcal),protein_g:v.protein_g,carb_g:v.carb_g,fat_g:v.fat_g,fiber_g:v.fiber_g,edited:true});
  if(msParts.length){a.parts=msParts.map(({x0,...q})=>q);if(!useCourse()&&msSv)a.sv=msSv}
  if(useCourse()){const x=svRead();if(x)a.sv=x}
  sheetMeta(f);save();closeSheet($('#msd'));render();toast('已儲存');
};
$('#se-ai').onclick=async()=>{
  const f=curMeal();if(!f)return closeSheet($('#msd'));const m=f.m;
  const desc=$('#se-d').value.trim(),v=sheetVals(),items=m.items||[],img=m.imgId?await getImg(m.imgId).catch(()=>null):null;
  if(!img&&!desc&&!items.length)return toast('請先補照片或寫說明');
  const nm=$('#se-n').value.trim(),L={kcal:'熱量',protein_g:'蛋白質',carb_g:'碳水',fat_g:'脂肪',fiber_g:'纖維'};
  const pc=msParts.filter(q=>Math.abs(q.x-q.x0)>=.01).map(q=>q.x?`「${q.n}」是原本估計的 ${qfmt(q.x/(m.ai?.aiK!=null?m.share||1:q.x0||1))} 倍`:`沒有吃「${q.n}」`);
  const hints=[nm&&nm!==msOrig.name?`名稱「${nm}」`:'',...pc,...(pc.length?[]:Object.keys(L).filter(k=>v[k]!=null&&v[k]!==msOrig[k]).map(k=>`${L[k]} ${v[k]}`)),useCourse()&&svChanged()?`份數 ${svTxt(svRead())}`:''].filter(Boolean).join('、');
  sheetMeta(f);closeSheet($('#msd'));busy.add(m);save();render();toast('AI 重新辨識中…');
  try{applyAI(m,await runMealAI(img,desc,items,hints))}catch(err){toast('辨識失敗：'+err.message);if(!m.ai)m.aiErr=err.message}
  busy.delete(m);save();render();
};
$('#se-ph').onclick=()=>{if(ms){attT=[ms.k,ms.id];$('#att').click()}};
$('#se-lib').onclick=()=>{const m=curMeal()?.m;if(m?.ai){closeSheet($('#msd'));saveToLibrary(m.ai)}};
$('#se-del').onclick=()=>{if(ms){closeSheet($('#msd'));deleteMeal(ms.k,ms.id)}};
$('#se-x').onclick=()=>closeSheet($('#msd'));
// 刪除餐點：先從畫面移除，5 秒內可以「復原」；時間到才真的刪照片
function deleteMeal(k,id){
  const f=findMeal(k,id);if(!f)return;const{d,i,m}=f;d.meals.splice(i,1);let sk=false;if(m.rid){(d.skip??=[]).push(m.rid);sk=true}save();render();
  toast('已刪除這筆餐點',{label:'復原',fn:()=>{const dd=day(k);dd.meals.push(m);dd.meals.sort(byT);if(sk&&dd.skip){dd.skip=dd.skip.filter(x=>x!==m.rid);if(!dd.skip.length)delete dd.skip}save();render();toast('已復原')},done:()=>{if(m.imgId)delImg(m.imgId)}});
}
var dayLock=null;
// 最近吃過的餐點：點一下照上次的份數再記一次（不用拍照、不用 AI）
function recentMeals(){const seen=new Map();for(let i=0;i<21;i++)(db.days[addD(today(),-i)]?.meals||[]).forEach(m=>{const a=m.ai;if(!a||m.aiErr||(a.kcal==null&&!a.sv)||!a.name)return;const o=seen.get(a.name);if(o)o.n++;else seen.set(a.name,{m,n:1})});
  return[...seen.values()].sort((a,b)=>b.n-a.n)}
// 新增面板的一鍵清單：那天還沒加的固定餐排前面，再接最近常吃的（同名不重複）
function quickList(k){const d=db.days[k],wd=new Date(k+'T00:00').getDay(),R=db.routines.filter(r=>!(r.days&&!r.days.includes(wd))&&!d?.meals.some(m=>m.rid===r.id)).slice(0,6),nm=new Set(R.map(r=>r.name));
  return[...R.map(r=>({r,ai:{...r.ai,name:r.name}})),...recentMeals().filter(x=>!nm.has(x.m.ai.name)).slice(0,Math.max(2,6-R.length)).map(x=>({m:x.m,ai:x.m.ai}))]}
function renderRecent(){
  let el=$('#asrec');if(!el){el=document.createElement('div');el.id='asrec';$('#asd .tiles').after(el)}
  const k=dayLock||today(),L=quickList(k);if(!L.length){el.innerHTML='';return}
  el.innerHTML=`<div class="sth" style="margin:14px 2px 6px"><b style="font-size:14px">固定餐與最近吃過，點一下就記</b></div><div class="rcm">${L.map((x,i)=>`<button class="rcmb" data-rm="${i}"><b>${esc(x.ai.name)}</b><span>${x.r?`固定・${esc(x.r.t)}・`:''}${useCourse()?(x.ai.sv?esc(svTxt(x.ai.sv)):'沒有份數資料'):x.ai.kcal!=null?x.ai.kcal+' 大卡':'沒有熱量資料'}</span></button>`).join('')}</div>`;
  el.querySelectorAll('[data-rm]').forEach(b=>b.onclick=()=>{
    const x=L[+b.dataset.rm],d=day(k),skip=d.skip&&[...d.skip];let id;
    if(x.r){if(!addRoutine(x.r.id,k))return;id=d.meals.find(m=>m.rid===x.r.id).id}
    else{const m={id:newId('m'),t:nowT(),ai:JSON.parse(JSON.stringify(x.ai))};if(isSnack(x.m))m.snack=true;delete m.ai.label;id=m.id;d.meals.push(m);d.meals.sort(byT)}
    save();closeSheet($('#asd'));render();
    toast(`已記下「${x.ai.name}」${k===today()?'':`（${k}）`}`,{label:'復原',fn:()=>{const dd=day(k);dd.meals=dd.meals.filter(m=>m.id!==id);if(x.r&&skip)dd.skip=skip;save();render()}});
  });
}
function openAddFor(k){dayLock=k;renderRecent();openSheet($('#asd'))}
function openAddSheet(){dayLock=null;renderRecent();openSheet($('#asd'))}
function shoot(lock){const c=$('#cam');if(lock)c.dataset.lock=lock;else delete c.dataset.lock;c.click()}
// ＋：點一下直接拍照；長按打開「最近吃過・其他方式」
// 長按時面板會蓋到手指底下：放開手指產生的那一下點擊要擋掉，不然會誤觸面板裡的「最近吃過」
{const f=$('#fab');let tm=0,lp=0,hold=false;
  document.addEventListener('click',e=>{if(hold){e.stopPropagation();e.preventDefault()}},true);
  document.addEventListener('pointerdown',()=>{hold=false},true);
  ['pointerup','pointercancel'].forEach(ev=>document.addEventListener(ev,()=>{if(hold)setTimeout(()=>{hold=false},350)},true));
  f.addEventListener('pointerdown',()=>{lp=0;clearTimeout(tm);tm=setTimeout(()=>{lp=1;hold=true;navigator.vibrate?.(15);openAddSheet()},450)});
  ['pointerup','pointercancel','pointerleave'].forEach(ev=>f.addEventListener(ev,()=>clearTimeout(tm)));
  f.addEventListener('contextmenu',e=>e.preventDefault());
  f.onclick=()=>{if(lp){lp=0;return}shoot()};}
$('#addmore').onclick=openAddSheet;
$('#ta-cam').onclick=()=>{closeSheet($('#asd'));const l=dayLock;dayLock=null;shoot(l)};
$('#ta-gal').onclick=()=>{closeSheet($('#asd'));openGallery(dayLock);dayLock=null};
$('#ta-txt').onclick=()=>{closeSheet($('#asd'));openMeal(null,dayLock||undefined);dayLock=null};
$('#ta-lbl').onclick=()=>{closeSheet($('#asd'));lbLock=dayLock;dayLock=null;$('#lblc').click()};
$('#ta-rt').onclick=()=>{closeSheet($('#asd'));showTab('food');setFt('rt')};

// ======================= 拍營養標示 =======================
// 直接讀包裝上的數字（不是估算），可記錄這餐並存到食物庫
var lbLock=null,lb=null;
const LB_PROMPT='這是台灣食品包裝上的「營養標示」照片。請「讀出」標示上的數字，不要估算或猜測。只回傳 JSON：'
 +'{"readable":true,"name":"商品名稱（照片裡看不到就用 null）","serving_size":每一份量的數字,"serving_unit":"公克 或 毫升","servings":本包裝含幾份（看不到用 null）,'
 +'"per_serving":{"kcal":0,"protein_g":0,"fat_g":0,"carb_g":0,"sugar_g":0,"fiber_g":null,"sodium_mg":0},"per_100":null}'
 +'\n規則：標示上有「每100公克／毫升」欄時，per_100 填同樣格式的物件；沒有就 null。標示上沒有的項目填 null。只有 kJ 時換算成大卡（除以 4.184）。照片不是營養標示或看不清楚時 readable 為 false。';
$('#lblc').onchange=e=>{const f=e.target.files[0];e.target.value='';if(f)lbFromFile(f)};
async function lbFromFile(f){
  let img;try{img=await shrink(f,1400,.85)}catch(err){return toast(err.message)}
  lb={img,st:'load'};lbRender();openSheet($('#lbd'));
  try{
    const o=parseJson(await ai([{type:'image',source:{type:'base64',media_type:'image/jpeg',data:img.split(',')[1]}},{type:'text',text:LB_PROMPT}],'你精確讀取食品營養標示的數字，絕不猜測。',800,true));
    if(o.readable===false)throw Error('看不清楚營養標示，請拍近一點、避免反光再試一次');
    const cv=x=>x&&typeof x==='object'?{k:numOrNull(x.kcal),p:numOrNull(x.protein_g),c:numOrNull(x.carb_g),f:numOrNull(x.fat_g),b:numOrNull(x.fiber_g),su:numOrNull(x.sugar_g),na:numOrNull(x.sodium_mg)}:null;
    let ps=cv(o.per_serving),p100=cv(o.per_100),size=numOrNull(o.serving_size),unit=/毫升|ml/i.test(o.serving_unit||'')?'毫升':'公克';
    if((!ps||ps.k==null)&&p100&&p100.k!=null){if(size){const r=size/100;ps=Object.fromEntries(Object.entries(p100).map(([k,v])=>[k,v==null?null:+(v*r).toFixed(1)]))}else{ps=p100;size=100}}
    if(!ps||ps.k==null)throw Error('讀不到熱量，請確認照片裡有完整的營養標示');
    const sv=numOrNull(o.servings);
    lb={img,st:'ok',name:o.name?String(o.name).slice(0,40):'',size,unit,servings:sv&&sv>0?sv:null,ps,qty:sv&&sv>0&&sv<=4?sv:1,lib:true,snack:false};
  }catch(err){lb={img,st:'err',msg:err.message}}
  lbRender();
}
function lbRender(){
  const c=$('#lbc');if(!lb)return;
  if(lb.st==='load'){c.innerHTML=`<img class="lbimg" src="${lb.img}" alt="營養標示照片"><p class="mut" style="text-align:center">讀取標示中…</p>`;return}
  if(lb.st==='err'){c.innerHTML=`<img class="lbimg" src="${lb.img}" alt=""><div class="callout warn">${esc(lb.msg)}</div><div class="row"><button style="flex:1" id="lbre">重拍</button><button class="alt" id="lbno">取消</button></div>`;
    $('#lbre').onclick=()=>{closeSheet($('#lbd'));$('#lblc').click()};$('#lbno').onclick=()=>closeSheet($('#lbd'));return}
  const P=lb.ps,q=lb.qty,r=v=>v==null?'-':Math.round(v*q*10)/10,row=(l,v,u)=>v==null?'':`<tr><td>${l}</td><td>${Math.round(v*10)/10} ${u}</td></tr>`;
  const sz=lb.size?`每份 ${lb.size} ${lb.unit}`:'每份',half=lb.servings&&lb.servings>1?lb.servings/2:null;
  c.innerHTML=`<img class="lbimg" src="${lb.img}" alt=""><label>名稱<input id="lbn" value="${esc(lb.name)}" placeholder="例如：義美小泡芙"></label>
   <p class="mut" style="margin:0 2px">${sz}${lb.servings?`・本包裝 ${qfmt(lb.servings)} 份`:''}（以下是每份的數字）</p>
   <table class="lbt">${row('熱量',P.k,'大卡')}${row('蛋白質',P.p,'g')}${row('脂肪',P.f,'g')}${row('碳水化合物',P.c,'g')}${row('　糖',P.su,'g')}${row('膳食纖維',P.b,'g')}${row('鈉',P.na,'mg')}</table>
   <span class="lb">吃了多少</span><div class="row" style="align-items:center;gap:10px"><div class="qstep"><button type="button" class="alt" id="lbm" aria-label="減少">−</button><input type="number" min="0.25" step="0.25" inputmode="decimal" id="lbq" value="${qfmt(q)}" aria-label="份數"><button type="button" class="alt" id="lbp" aria-label="增加">+</button></div><span>份</span>
   ${lb.servings?`<div class="pills" style="margin:0">${half?`<button class="pill sm" data-lq="${half}">半包</button>`:''}<button class="pill sm" data-lq="${lb.servings}">整包</button></div>`:''}</div>
   <div class="lbtot">共 <b>${r(P.k)}</b> 大卡・蛋白質 ${r(P.p)}g・碳水 ${r(P.c)}g・脂肪 ${r(P.f)}g${(()=>{const v=lbSv(P,q);return`<div style="margin-top:6px">澱粉 <b>${v.s}</b> 份・豆魚蛋肉 <b>${v.d}</b> 份・油脂 <b>${v.o}</b> 份${v.d===0&&P.p?'（蛋白質比例低，不算豆魚蛋肉）':''}</div><div class="mut" style="font-size:12px;margin-top:2px">依課程：碳水 ÷ 15 = 澱粉、蛋白質 ÷ 7 = 豆魚蛋肉、脂肪 ÷ 5 = 油脂（豆魚蛋肉本身的脂肪先扣掉）</div>`})()}</div>
   <label class="snk" style="margin:4px 0"><input type="checkbox" id="lbs" ${lb.snack?'checked':''}><span>點心零食</span></label>
   <label class="snk" style="margin:4px 0 12px"><input type="checkbox" id="lbl" ${lb.lib?'checked':''}><span>同時存到食物庫（下次直接選）</span></label>
   <div class="stk"><div class="row"><button style="flex:1" id="lbok">記錄這餐</button><button class="alt" id="lbno">取消</button></div></div>`;
  const setQ=v=>{lb.name=$('#lbn').value;lb.qty=Math.max(.25,+(+v).toFixed(2)||1);lbRender()};
  $('#lbq').onchange=e=>setQ(e.target.value);$("#lbm").onclick=()=>setQ(lb.qty-.5);$("#lbp").onclick=()=>setQ(lb.qty+.5);
  c.querySelectorAll('[data-lq]').forEach(b=>b.onclick=()=>setQ(b.dataset.lq));
  $('#lbs').onchange=e=>lb.snack=e.target.checked;$('#lbl').onchange=e=>lb.lib=e.target.checked;
  $('#lbno').onclick=()=>closeSheet($('#lbd'));$('#lbok').onclick=lbSave;
}
// 營養標示換算份數（課程筆記 3.1）：澱粉＝碳水÷15；豆魚蛋肉＝蛋白質÷7，只算蛋白質占熱量 20% 以上的食品（餅乾零食的少量蛋白質不算）
function lbSv(P,q){const r=lbSvRaw(P);return{s:hsv(r.s*q),d:hsv(r.d*q),o:hsv(r.o*q)}}
// 存到餐點時先不四捨五入（每份 0.27 份 × 4 份 = 1.07 → 1 份），總數再由 partsTotal 取到 0.5 份
function lbSvRaw(P){const k=P.k||0,p=P.p||0,c=P.c||0,f=P.f||0,d=k&&p*4/k>=.2?p/7:0;return{s:+(c/15).toFixed(3),d:+d.toFixed(3),o:+(Math.max(0,f-d*5)/5).toFixed(3)}}
async function lbSave(){
  const name=$('#lbn').value.trim()||'包裝食品',P=lb.ps,q=lb.qty,k=lbLock||today(),z=v=>v==null?0:v;
  const v1=lbSvRaw(P),part={n:name,a:lb.size?`每份 ${lb.size}${lb.unit==='毫升'?'ml':'g'}`:'1 份',g:lb.size&&lb.unit==='公克'?lb.size:null,k:z(P.k),p:z(P.p),c:z(P.c),f:z(P.f),b:z(P.b),x:q,s:v1.s,d:v1.d,v:0,fr:0,mk:0,o:v1.o,src:/豆/.test(name)?'豆':'無',kd:/泡麵|杯麵|拉麵|速食麵|快煮麵/.test(name)?'泡麵':''};
  const tot=partsTotal([part]);
  const m={id:newId('m'),t:nowT(),ai:{name:q===1?name:`${name}×${qfmt(q)}`,...tot,note:'依營養標示',label:true,parts:[part]}};if(lb.snack)m.snack=true;
  await keepImg(m,lb.img);
  day(k).meals.push(m);day(k).meals.sort(byT);
  if(lb.lib){const unit=lb.size?`1份(${lb.size}${lb.unit==='毫升'?'ml':'g'})`:'1份',rec={name,unit,kcal:Math.round(z(P.k)),protein_g:+z(P.p).toFixed(1),carb_g:P.c,fat_g:P.f,fiber_g:P.b,cat:lb.snack?'snack':guessCat(name)};
    const ex=db.foods.find(f=>f.name===name);if(ex){delete ex.sv;Object.assign(ex,rec)}else db.foods.push({id:newId('f'),used:1,...rec})}
  save();closeSheet($('#lbd'));render();toast(lb.lib?'已記錄，也存到食物庫了':'已記錄');lbLock=null;if(k!==today())jumpTo(k);
}
$('#lbx').onclick=()=>closeSheet($('#lbd'));

// ======================= 健康數據與目標計算 =======================
const RD=['steps','distance','calories','basalCalories','totalCalories','heartRate','restingHeartRate','heartRateVariability','oxygenSaturation','respiratoryRate','bodyTemperature','bloodGlucose','bloodPressure','weight','bodyFat','height','sleep','flightsClimbed','exerciseTime','workouts'];
const SPEC=[{n:'步數',t:'steps',how:'sum',top:'steps'},{n:'體重',t:'weight',how:'last',top:'weight'},
 {n:'距離',t:'distance',how:'sum',k:'distanceKm',f:v=>v/1000},{n:'爬樓',t:'flightsClimbed',how:'sum',k:'floors'},{n:'運動時間',t:'exerciseTime',how:'sum',k:'exMin'},
 {n:'平均心率',t:'heartRate',how:'avg',k:'hr'},{n:'靜息心率',t:'restingHeartRate',how:'avg',k:'rhr'},{n:'HRV',t:'heartRateVariability',how:'avg',k:'hrv'},
 {n:'血氧',t:'oxygenSaturation',how:'avg',k:'spo2',pct:1},{n:'呼吸率',t:'respiratoryRate',how:'avg',k:'resp'},{n:'體溫',t:'bodyTemperature',how:'avg',k:'temp'},
 {n:'血糖',t:'bloodGlucose',how:'avg',k:'glucose'},{n:'體脂',t:'bodyFat',how:'last',k:'fat',pct:1}];
const HL={sleep:['睡眠','小時'],distanceKm:['距離','公里'],floors:['爬樓','層'],exMin:['運動時間','分鐘'],hr:['平均心率','bpm'],rhr:['靜息心率','bpm'],hrv:['HRV','ms'],spo2:['血氧','%'],resp:['呼吸率','次/分'],temp:['體溫','°C'],glucose:['血糖',''],fat:['體脂','%'],bp:['血壓','mmHg']};
const hxItems=d=>{const h=d.h||{},p=Object.entries(h).filter(([k])=>HL[k]).map(([k,v])=>[HL[k][0],`${v}${HL[k][1]}`]);if(h.wk?.length)p.push(['運動',h.wk.map(w=>`${wkName(w.n)} ${w.min}分${w.kcal?`/${w.kcal}kcal`:''}`).join('、')]);return p};
const hxHtml=d=>{const p=hxItems(d);return p.length?`<div class="hx">${p.map(([a,b])=>`<span>${esc(a)} <b>${esc(b)}</b></span>`).join('')}</div>`:''};
const hxText=d=>{const p=hxItems(d);return p.length?p.map(([a,b])=>a+b).join('、')+'｜':''};
function targets(k){
  const p=db.p,w=curWeight(),h=p.ht,age=ageNow(),male=p.sx==='m';let r={};
  if(w&&h&&age){
    const bmr=10*w+6.25*h-5*age+(male?5:-161),pal0=+p.act||1.375,losing=!p.wt||w>p.wt,exk=k&&db.days[k]?.ex,palD=exk&&PALD[exk]?PALD[exk]:pal0;
    let rate=+p.rate||.5,autoNote='';
    if(p.rate==='auto'){const left=p.dt&&p.dt>today()?(new Date(p.dt)-Date.now())/864e5/7:0;rate=p.wt&&w>p.wt&&left>0?(w-p.wt)/left:.5;
      if(rate>1){autoNote=`依目標日期需要每週瘦 ${rate.toFixed(2)} 公斤，超過安全範圍，已限制在 1 公斤`;rate=1}else if(rate<.1)rate=.1}
    const adjv=losing?p.kadj||0:0,want=losing?rate*7700/7-adjv:0,capped=want>1000,deficitWant=Math.min(want,1000);
    const floorK=Math.ceil(Math.max(bmr,male?1500:1200)/10)*10,ref=p.wt&&p.wt<w?p.wt:w;
    const mk=pal=>{const tdee=bmr*pal,raw=tdee-deficitWant,kcal=Math.max(floorK,Math.round(raw/10)*10);return{tdee,kcal,floored:raw<floorK,deficit:Math.max(0,Math.round(tdee-kcal))}};
    const A=mk(pal0),B=exk?mk(palD):A,kcal=B.kcal;
    const mac=(kc,pIn,fIn)=>{let pr=Math.max(Math.round(.8*ref),Math.min(pIn??Math.round(1.6*ref),Math.round(.35*kc/4),Math.round(2*w))),ft=fIn==null?Math.round(.27*kc/9):Math.min(Math.max(fIn,Math.round(.2*kc/9)),Math.round(.3*kc/9)),cb=(kc-pr*4-ft*9)/4;
      if(cb<100){ft=Math.round(.2*kc/9);cb=(kc-pr*4-ft*9)/4}if(cb<100){pr=Math.max(Math.round(.8*ref),Math.floor((kc-400-ft*9)/4));cb=(kc-pr*4-ft*9)/4}return{pr,ft,cb:Math.max(0,Math.round(cb))}};
    const base=mac(A.kcal,coursePg()),M=exk?mac(kcal,base.pr,base.ft):base;
    r={kcal,p:M.pr,f:M.ft,c:M.cb,fib:Math.min(35,Math.max(25,Math.round(14*kcal/1000))),bmr:Math.round(bmr),tdee:Math.round(B.tdee),pal:palD,deficit:B.deficit,floored:B.floored,floorK,capped,autoNote,rateEff:B.deficit*7/7700,adj:adjv,losing,
       pct:{p:Math.round(M.pr*400/kcal),c:Math.round(M.cb*400/kcal),f:Math.round(M.ft*900/kcal)},auto:true,ex:exk||null,exDelta:exk?kcal-A.kcal:0,usual:A.kcal};
  }
  const o=v=>+v>0?+v:null,m={kcal:o(p.tk),p:o(p.tp),c:o(p.tc),f:o(p.tf),fib:o(p.tb)};
  Object.keys(m).forEach(f=>{if(m[f]){r[f]=m[f];r.custom=true}});
  return r.kcal||r.p||r.c||r.f||r.fib?r:null;
}
function measuredTdee(){const v=[...Array(14)].map((_,i)=>db.days[ymd(new Date(Date.now()-i*864e5))]?.kcalOut).filter(x=>x>0);return v.length>=7?Math.round(avg(v)):null}
function nutSum(days){
  const t={kcal:0,p:0,c:0,f:0,fib:0},miss={c:0,f:0},n={meals:0,days:0};
  days.forEach(d=>{let any=0;(d.meals||[]).forEach(m=>{const a=m.ai;if(!a)return;any=1;n.meals++;t.kcal+=a.kcal||0;t.p+=a.protein_g||0;t.fib+=a.fiber_g||0;
    if(a.carb_g==null)miss.c++;else t.c+=a.carb_g;if(a.fat_g==null)miss.f++;else t.f+=a.fat_g});n.days+=any});
  return{t,miss,n};
}
function nutBars(t,tg){
  return[['kcal','熱量','大卡',1],['p','蛋白質','g',0],['c','碳水','g',1],['f','脂肪','g',1],['fib','膳食纖維','g',0]].map(([k,l,u,cap])=>{
    const v=Math.round(t[k]),g=tg?.[k],pct=g?Math.min(100,v/g*100):0,over=g&&cap&&v>g*1.05;
    return`<div class="nr"><div class="nrh"><span>${l}</span><span><b>${v}</b>${g?` / ${g}`:''} ${u}${g?`<span class="mut">（${Math.round(v/g*100)}%）</span>`:''}</span></div>${g?`<div class="pbar thin"><i class="${over?'ov':''}" ${aw('n7'+k,pct)}></i></div>`:''}</div>`}).join('');
}
function nutLine(d){if(useCourse()){const{v,n}=svDay(d);return n?`<div class="hx"><span>${svTxt(v)}</span>${d.water?`<span>喝水 <b>${d.water} ml</b></span>`:''}</div>`:''}const{t,n}=nutSum([d]);if(!n.meals)return'';return`<div class="hx"><span>攝取 <b>${Math.round(t.kcal)} 大卡</b></span><span>蛋白質 <b>${Math.round(t.p)}g</b></span><span>碳水 <b>${Math.round(t.c)}g</b></span><span>脂肪 <b>${Math.round(t.f)}g</b></span><span>纖維 <b>${Math.round(t.fib)}g</b></span></div>`}
function nutDig(d){const{t,n}=nutSum([d]);return n.meals?`（蛋白質${Math.round(t.p)}g/碳水${Math.round(t.c)}g/脂肪${Math.round(t.f)}g/纖維${Math.round(t.fib)}g）`:''}
function tgLine(){if(useCourse())return svTgLine()+'\n（使用者採用份數法，不計算熱量；請不要用熱量評估或建議熱量數字。）';const t=targets();return t&&t.kcal?`\n${t.bmr?`基礎代謝${t.bmr}kcal、每日總消耗${t.tdee}kcal。`:''}每日營養目標：熱量${t.kcal}kcal、蛋白質${t.p??'-'}g、碳水${t.c??'-'}g、脂肪${t.f??'-'}g、纖維${t.fib??'-'}g。${svTgLine()}`:''}
const NEEDSET='<p class="mut" style="margin:0">到「設定 → 每日營養目標」填入性別、生日、活動量（身高、體重也要有），就能算出你每天需要的熱量與營養。</p><button class="alt sm" data-gonut="1" style="margin-top:8px">前往設定</button>';
function renderNut7(){
  if(useCourse())return renderNut7sv();
  const tg=targets(),ds=[...Array(7)].map((_,i)=>db.days[ymd(new Date(Date.now()-i*864e5))]||{meals:[]}),s7=nutSum(ds),nd=s7.n.days,el=$('#nut7');
  if(!nd)el.innerHTML='<p class="mut" style="margin:0">近 7 天還沒有飲食紀錄。</p>';
  else if(!tg)el.innerHTML=NEEDSET;
  else{const av={},tgs=[...Array(7)].map((_,i)=>ymd(new Date(Date.now()-i*864e5))).filter(k=>(db.days[k]?.meals||[]).some(m=>m.ai)).map(k=>targets(k)||tg),ta={};Object.keys(s7.t).forEach(k=>av[k]=s7.t[k]/nd);['kcal','p','c','f','fib'].forEach(f=>{const v=tgs.map(x=>x[f]).filter(Boolean);ta[f]=v.length?Math.round(avg(v)):tg[f]});el.innerHTML=`<p class="mut" style="margin:0 0 4px">近 7 天有 ${nd} 天有紀錄，平均每天：</p>`+nutBars(av,ta);animate(el)}
}
document.addEventListener('click',e=>{if(e.target.closest('[data-gonut]')){showTab('set');$('#nutgrp').open=true;setTimeout(()=>$('#nutgrp').scrollIntoView({behavior:'smooth',block:'start'}),50)}});
function renderTsug(){
  const tg=targets(),a=ageNow(),md_=measuredTdee(),kv=(l,v)=>`<div class="kv"><span>${l}</span><b>${v}</b></div>`;let h;
  if(tg&&tg.auto){
    h=`<b>每天建議吃 ${tg.kcal} 大卡</b>`+kv(`基礎代謝 BMR`,`${tg.bmr} 大卡`)+kv(`每日總消耗 TDEE（BMR × ${tg.pal}）`,`${tg.tdee} 大卡`)
      +kv('每日熱量缺口',tg.losing?`${tg.deficit} 大卡`:'0（維持體重）')+kv('預估每週變化',tg.losing?`約 -${tg.rateEff.toFixed(2)} 公斤`:'維持')
      +`<div style="margin-top:8px">蛋白質 ${tg.p}g（${tg.pct.p}%）・碳水 ${tg.c}g（${tg.pct.c}%）・脂肪 ${tg.f}g（${tg.pct.f}%）・纖維 ${tg.fib}g</div>`;
    const n=[];
    if(tg.floored)n.push(`熱量已降到下限 ${tg.floorK}（基礎代謝），想瘦快一點可以增加活動量。`);
    if(tg.capped)n.push('已限制在每天缺口 1000 大卡內。');
    if(tg.autoNote)n.push(tg.autoNote+'。');
    if(tg.adj)n.push(`已微調 ${tg.adj} 大卡。`);
    if(tg.custom)n.push('部分數值使用自訂值。');
    if(tg.kcal<tg.bmr)n.push('<b>目標低於基礎代謝，不建議長期這樣吃。</b>');
    if(md_)n.push(`手錶實測近 14 天消耗約 ${md_} 大卡（僅供參考）。`);
    h+=`<div class="mut" style="font-size:13px;margin-top:8px">${n.join('<br>')}</div>`;
  }else h=tg?'目前使用你自訂的目標。':'還缺資料：需要身高、生日（或年齡）、體重。';
  $('#tsug').innerHTML=h;
  $('#agetxt').textContent=db.p.bd?(a?`目前 ${a} 歲，之後會自動更新`:'生日不正確'):'';$('#kreset').hidden=!db.p.kadj;
}
function ageNow(){const p=db.p;if(p.bd){const b=new Date(p.bd+'T00:00'),n=new Date();let a=n.getFullYear()-b.getFullYear();const m=n.getMonth()-b.getMonth();if(m<0||(m===0&&n.getDate()<b.getDate()))a--;return a>0&&a<120?a:null}return null}
function curWeight(){
  const ws=[...Array(7)].map((_,i)=>db.days[ymd(new Date(Date.now()-i*864e5))]?.weight).filter(Boolean);
  if(ws.length)return +avg(ws).toFixed(1);
  const ks=Object.keys(db.days).filter(k=>db.days[k].weight).sort();return ks.length?db.days[ks.at(-1)].weight:(db.p.w0||null);
}
function actSug(){
  const st=[...Array(28)].map((_,i)=>db.days[ymd(new Date(Date.now()-i*864e5))]?.steps).filter(v=>v>0);
  if(st.length<14)return null;const a=avg(st);return{avg:Math.round(a),lv:a<5000?'1.2':a<7500?'1.375':a<10000?'1.55':'1.725'};
}
function plateau(){
  const tg=targets();if(!tg||!tg.auto||!tg.deficit)return null;
  if((db.p.snz||'')>today()||(db.p.kadj||0)<=-300)return null;if(db.p.kadjAt&&db.p.kadjAt>ymd(new Date(Date.now()-14*864e5)))return null;
  const win=i=>{const w=[...Array(7)].map((_,j)=>db.days[ymd(new Date(Date.now()-(i*7+j)*864e5))]?.weight).filter(Boolean);return w.length>=3?avg(w):null};
  const a=win(0),b=win(1),c=win(2);if(a==null||b==null||c==null)return null;
  const actual=(c-a)/2,planned=tg.deficit*7/7700;if(!(actual<planned*.4&&actual<.15))return null;
  let logged=0;for(let i=0;i<21;i++)if((db.days[ymd(new Date(Date.now()-i*864e5))]?.meals||[]).some(m=>m.ai))logged++;
  return{actual,planned,logged,tg};
}
function renderTip(){
  const el=$('#tip'),r=plateau();if(!r){el.hidden=true;return}
  let h=`<b>體重進度提醒</b><p style="margin:6px 0">最近 3 週平均每週體重只變化 ${Math.max(0,r.actual).toFixed(2)} 公斤，低於預期的 ${r.planned.toFixed(2)} 公斤。</p>`,btn;
  if(r.logged<10){h+=`<p style="margin:6px 0">這 3 週只有 ${r.logged} 天有記錄飲食，資料不夠完整，建議先每天都記錄，再判斷要不要調整。</p>`;btn='<button class="alt sm" id="tipno">知道了，2 週後再提醒</button>'}
  else if(!useCourse()&&(r.tg.floored||r.tg.kcal-100<r.tg.floorK)){h+='<p style="margin:6px 0">每天熱量已接近基礎代謝，不建議再減少飲食。可以試著增加活動量，或和醫師、營養師討論。</p>';btn='<button class="alt sm" id="tipno">知道了，2 週後再提醒</button>'}
  else if(useCourse()){h+='<p style="margin:6px 0">你有好好記錄，但體重沒有照預期下降。照課程可以：每餐確實照營養師設定的份數（特別是澱粉和油脂）、連續幾天整天澱粉 0–2 份，或和營養師討論調整餐盤。</p>';btn='<button class="alt sm" id="tipno">知道了，2 週後再提醒</button>'}
  else{h+='<p style="margin:6px 0">你有好好記錄，但體重沒有照預期下降。可以考慮把每天熱量再降 100 大卡，或增加活動量。</p>';btn='<button class="sm" id="tipok">每天少吃 100 大卡</button><button class="alt sm" id="tipno">先不用，2 週後再提醒</button>'}
  el.innerHTML=h+`<div class="row">${btn}</div>`;el.hidden=false;
  const n=$('#tipno');if(n)n.onclick=()=>{db.p.snz=ymd(new Date(Date.now()+14*864e5));save();render()};
  const o=$('#tipok');if(o)o.onclick=()=>{db.p.kadj=Math.max(-300,(db.p.kadj||0)-100);db.p.kadjAt=today();save();render();toast('已調整每天熱量目標')};
}
function renderAct(){
  const s=actSug(),el=$('#actsug'),cur=String(db.p.act||'1.375'),L={'1.2':'久坐','1.375':'輕度','1.55':'中度','1.725':'高度'};
  el.innerHTML=!s?'累積 14 天以上的步數資料後，會依你的平均步數建議活動量。':s.lv===cur?`最近 4 週平均每天約 ${s.avg} 步，和你選的「${L[cur]}」相符。`
    :`最近 4 週平均每天約 <b>${s.avg} 步</b>，建議選「<b>${L[s.lv]}</b>」（目前是「${L[cur]}」）。<div style="margin-top:6px"><button class="alt sm" id="actok">改成${L[s.lv]}</button></div>`;
  if(s)el.innerHTML+='<div class="mut" style="font-size:12px;margin-top:4px">步數只是粗略參考，不包含重量訓練等運動。</div>';
  const b=$('#actok');if(b)b.onclick=()=>{$('#act').value=s.lv;saveProfile();toast(`已改成「${L[s.lv]}」`)};
}
(()=>{const y=new Date().getFullYear(),o=(v,t)=>`<option value="${v}">${t}</option>`;
  $('#by').innerHTML=o('','年')+Array.from({length:y-1929},(_,i)=>o(y-i,y-i)).join('');
  $('#bm').innerHTML=o('','月')+Array.from({length:12},(_,i)=>o(i+1,(i+1)+' 月')).join('');
  $('#bd').innerHTML=o('','日')+Array.from({length:31},(_,i)=>o(i+1,(i+1)+' 日')).join('');
  $('#kreset').onclick=()=>{db.p.kadj=0;db.p.kadjAt='';save();render();toast('已取消微調')};
})();
const isSnack=m=>m.snack===true;
const hasSnack=d=>(d?.meals||[]).some(isSnack);
const IC=(n,sz=22)=>{const D={spark:'<path d="M12 4l1.8 4.6L18 10l-4.2 1.4L12 16l-1.8-4.6L6 10l4.2-1.4z"/><path d="M18 16l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',bowl:'<path d="M4 12h16a8 8 0 0 1-16 0z"/><path d="M9 8c0-1.6 1.2-1.6 1.2-3.2M14 8c0-1.6 1.2-1.6 1.2-3.2"/>',plus:'<path d="M12 5v14M5 12h14"/>',refresh:'<path d="M20 11a8 8 0 0 0-14-4L4 9"/><path d="M4 4v5h5"/><path d="M4 13a8 8 0 0 0 14 4l2-2"/><path d="M20 20v-5h-5"/>'};return`<svg viewBox="0 0 24 24" width="${sz}" height="${sz}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${D[n]||''}</svg>`};
const EXL={rest:'休息',light:'輕度',mod:'中度',high:'高強度'},PALD={rest:1.2,light:1.375,mod:1.55,high:1.725},EXH={rest:'幾乎沒活動',light:'散步、瑜珈、伸展',mod:'慢跑、騎車、游泳',high:'重訓、長跑、球賽、HIIT'};
const dateStr=()=>{const d=new Date();return`${d.getMonth()+1}月${d.getDate()}日 週${'日一二三四五六'[d.getDay()]}`};

// ======================= 「今天」分頁 =======================
function mealRow(k,m){
  const a=m.ai,b=busy.has(m),nm=a?.name||(b?'AI 辨識中…':m.aiErr?'辨識失敗':'未分析'),kc=a?.kcal;
  const cm=useCourse(),macro=a&&cm?(a.sv?svTxt(a.sv):'沒有份數資料'):a?[a.protein_g!=null?`蛋白質 ${a.protein_g}g`:'',a.carb_g!=null?`碳水 ${a.carb_g}g`:'',a.fat_g!=null?`脂肪 ${a.fat_g}g`:''].filter(Boolean).join('　'):(b?'通常 5～20 秒':m.aiErr?m.aiErr.slice(0,24):'點一下編輯');
  return`<button class="mrow${b?' busy':''}" data-mo="${k}|${m.id}">${m.imgId?`<img data-img="${m.imgId}" alt="">`:`<span class="mimg">${IC('bowl',26)}</span>`}<span class="mmain"><b>${esc(nm)}</b><span class="mut">${m.t}${m.rid?'<i class="tag g">固定</i>':''}${isSnack(m)?'<i class="tag">點心</i>':''}${m.share?`<i class="tag">吃了${SHL[String(m.share)]||''}</i>`:''}${plateTag(m)}${m.q?'<i class="tag">待確認</i>':''}　${esc(macro)}</span></span><span class="mk">${cm&&a?starchCell(m,k):`<b>${kc!=null?kc:'-'}</b><span>大卡</span>`}</span></button>`;
}
function dayCard(k){
  const d=db.days[k]||{meals:[]},rv=rvFind('day',k);
  return`<div class="card"><div class="rowh" style="margin-bottom:10px"><b style="font-size:17px">${k}</b><button class="alt sm" data-addk="${k}">${IC('plus',16)} 新增紀錄</button></div><div class="chips" style="grid-template-columns:repeat(4,1fr);margin-bottom:8px">${[['體重',d.weight??'-'],['步數',d.steps??'-'],...(useCourse()?(()=>{const{v,n}=svDay(d);return[['澱粉',n?v.s+' 份':'-'],['豆魚蛋肉',n?v.d+' 份':'-']]})():[['消耗',d.kcalOut!=null?(d.kcalEst?'≈':'')+d.kcalOut:'-'],['攝取',kin(d)||'-']])].map(([a,b])=>`<div class="chip" style="padding:10px;box-shadow:none;background:var(--tint)"><span>${a}</span><b style="font-size:15px">${b}</b></div>`).join('')}</div>`
   +(useCourse()?'':`<div style="margin:4px 0 10px">${exSeg(k,d.ex||'')}</div>`)
   +`${hxHtml(d)}${nutLine(d)}`
   +(d.meals.length?`<div class="grp" style="box-shadow:none;border:1px solid var(--ln);margin-top:8px">${d.meals.map(m=>mealRow(k,m)).join('')}</div>`:'<p class="mut">當天沒有餐點紀錄</p>')
   +tagPills(k,d)+(rv?`<p class="mut" style="margin:12px 0 4px">AI 今日總結</p><div class="md">${mdHtml(rv.text)}</div><button class="alt sm" style="margin-top:6px" data-regenk="${k}">${IC('refresh',16)} 重新產生</button>`:(k<=today()?`<button class="alt sm" style="margin-top:10px" data-regenk="${k}">${IC('refresh',16)} 產生今日總結</button>`:''))+'</div>';
}
function renderHero(){
  if(useCourse())return renderHeroSv();
  const k=today(),tg=targets(k),{t,miss}=nutSum([day(k)]),el=$('#hero');let h;
  if(!tg||!tg.kcal)h='<div class="hero-empty"><b>先設定每日目標</b><span>填寫身高、生日與活動量，這裡就會顯示今天還能吃多少。</span><button class="sm" data-gonut="1">前往設定</button></div>';
  else{
    const eaten=Math.round(t.kcal),left=tg.kcal-eaten,over=left<0,R=56,C=2*Math.PI*R,pct=Math.min(1,eaten/tg.kcal),da=`${(C*pct).toFixed(1)} ${C.toFixed(1)}`;
    const mini=[['p','蛋白質'],['c','碳水'],['f','脂肪'],['fib','纖維']].map(([f,l])=>{const v=Math.round(t[f]),g=tg[f],o=g&&(f==='c'||f==='f')&&v>g*1.05;return`<div class="mg"><span>${l}</span><b>${v}${g?`<small style="opacity:.7;font-weight:500"> /${g}</small>`:''}</b><div class="mb"><i class="${o?'ov':''}" ${aw('mb'+f,g?v/g*100:0)}></i></div></div>`}).join('');
    h=`<div class="hero-top"><div class="ringw"><svg viewBox="0 0 150 150" width="150" height="150" role="img" aria-label="今日熱量進度"><circle class="rt" cx="75" cy="75" r="${R}"/><circle class="rp${over?' ov':''}" stroke-opacity="${eaten>0?1:0}" cx="75" cy="75" r="${R}" data-ak="ring" data-ad="${da}" style="stroke-dasharray:${animLast.ring||'0 '+C.toFixed(1)}" transform="rotate(-90 75 75)"/></svg><div class="ringc"><span>${over?'已超過':'還可以吃'}</span><b>${Math.abs(left)}</b><span>大卡</span></div></div>`
     +`<div class="hero-side"><div class="hs"><span>已吃</span><b>${eaten}</b></div><div class="hs"><span>今日目標</span><b>${tg.kcal}</b></div>${tg.ex?`<span class="badge">運動${EXL[tg.ex]} ${tg.exDelta>=0?'+':''}${tg.exDelta}</span>`:''}</div></div>`
     +`<div class="mgrid">${mini}</div>${miss.c||miss.f?'<div class="hero-note">有餐點缺碳水或脂肪資料，數字可能偏低</div>':''}`;
  }
  el.innerHTML=h;animate(el);
}
// 運動強度（單選）與標記（多選）：「今天」頁和歷史的每一天共用同一種外觀
const EXO=[['','平常'],['rest','休息'],['light','輕度'],['mod','中度'],['high','高強度']];
const CHK='<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
function exSeg(k,cur){return`<div class="exseg" role="radiogroup" aria-label="運動強度">${EXO.map(([v,l])=>`<button type="button" role="radio" aria-checked="${cur===v}" class="${cur===v?'on':''}" data-ex="${v}" data-exk="${k}">${l}</button>`).join('')}</div>`}
function tagChips(k,d,withAdd){const L=db.tags||[],cur=new Set(d.tags||[]);return`<div class="tchips">${L.map(t=>{const on=cur.has(t.id);return`<button type="button" class="tchip${on?' on':''}" style="--c:${tagC(t.id)}" aria-pressed="${on}" data-tgk="${k}" data-tg="${t.id}"><span class="tdot">${on?CHK:''}</span>${esc(t.name)}</button>`}).join('')}${withAdd?`<button type="button" class="tchip add" data-tgadd="1">＋ ${L.length?'新增':'新增標記'}</button>`:''}</div>`}
function renderEx(){
  const k=today(),cur=day(k).ex||'',tg=targets(k),cm=useCourse();
  ['#exseg','#exd','#exhint'].forEach(q=>$(q).hidden=cm);$('#stcard .sth').hidden=cm;
  $('#exseg').innerHTML=exSeg(k,cur);
  $('#exd').innerHTML=cur&&tg&&tg.exDelta?`<span class="exd">目標 ${tg.exDelta>=0?'+':''}${tg.exDelta} 大卡</span>`:'';
  $('#exhint').textContent=cur?EXH[cur]:'依今天實際活動選，目標熱量會跟著調整';
}
function renderTagRow(){
  const L=db.tags||[];
  const has=!!L.length,cm=useCourse();
  $('#tagrow').innerHTML=has?tagChips(today(),day(today()),true):'';$('#tagrow').hidden=$('#tgh').hidden=!has;
  $('#tgh').style.marginTop=cm?'0':'16px';$('#stcard').hidden=cm&&!has;$('#tgq').hidden=has;
}
function goTagMgr(){showTab('set');const t=$('#tagmgr').closest('details');t.open=true;setTimeout(()=>{t.scrollIntoView({behavior:'smooth',block:'start'});$('#tgnew')?.focus()},60)}
$('#tgmg').onclick=goTagMgr;
document.addEventListener('click',e=>{if(e.target.closest('[data-tgadd]'))goTagMgr()});
function renderToday(){
  const d=day(today()),ks=Object.keys(db.days).sort(),wk=ks.filter(k=>db.days[k].weight).at(-1),lw=wk?db.days[wk].weight:db.p.w0,fk=ks.filter(k=>db.days[k].h?.fat!=null).at(-1),lf=fk?db.days[fk].h.fat:null;
  // 體重、體脂不一定每天量：顯示最近一次，不是今天量的就在下面標日期
  const ago=k=>k&&k!==today()?`<small class="mut" style="display:block;font-size:11px;font-weight:500">${+k.slice(5,7)}/${+k.slice(8)}</small>`:'';
  $('#chips').innerHTML=[['體重 kg',lw!=null?lw:'-',ago(wk)],['體脂 %',lf!=null?lf:'-',ago(fk)],['步數',d.steps!=null?d.steps.toLocaleString():'-',''],...(useCourse()?[]:[['消耗 大卡',d.kcalOut!=null?(d.kcalEst?'≈':'')+d.kcalOut.toLocaleString():'-','']])].map(([a,b,c])=>`<div class="chip"><span>${a}</span><b>${b}</b>${c}</div>`).join('');
  renderQs();renderFails();
  $('#meals').innerHTML=d.meals.length?`<div class="grp">${d.meals.map(m=>mealRow(today(),m)).join('')}</div>`:`<div class="empty">${IC('bowl',34)}<b>今天還沒有紀錄</b><span class="mut">點右下角的相機拍下第一餐，常吃的餐按「最近吃過」一下就好</span></div>`;
  {const nw=db.rvh.at(-1),fresh=nw?.pk!==renderToday.np,rv=['day','week','month'].map(k=>latestRv(k)).filter(Boolean),el=$('#reviews'),op=new Set([...el.querySelectorAll('details[open]')].map(x=>x.dataset.k));renderToday.np=nw?.pk;
  // 剛產生新總結時自動展開它；其他時候保留使用者自己展開／收合的狀態
  el.innerHTML=rv.map(r=>`<details class="card" data-k="${r.kind}" ${(fresh?r.kind===nw.kind:op.has(r.kind))?'open':''}><summary><span class="si">${IC('spark',20)}</span><span style="display:grid;line-height:1.25"><b>${KN[r.kind]}</b><span class="mut" style="font-weight:400">${r.date}</span></span></summary><div class="md">${mdHtml(r.text)}</div></details>`).join('');}
  {const p=hxItems(d).filter(([a])=>a!=='體脂');$('#hxd').innerHTML=p.length?`<div class="hx">${p.map(([a,b])=>`<span>${esc(a)} <b>${esc(b)}</b></span>`).join('')}</div>`:'<p class="mut">今天還沒有睡眠、心率等數據，同步後會顯示在這裡</p>'}
  renderHero();renderTagRow();renderEx();renderWater();renderNxt();renderWk();renderTip();
}
document.addEventListener('click',e=>{
  const ak=e.target.closest('[data-addk]');if(ak){openAddFor(ak.dataset.addk);return}
  const rk=e.target.closest('[data-regenk]');if(rk){regenDay(rk.dataset.regenk);return}
  const b=e.target.closest('[data-ex]');if(b){const k=b.dataset.exk||today(),v=b.dataset.ex,d=day(k);if(v)d.ex=v;else delete d.ex;save();render();return}
  const m=e.target.closest('[data-mo]');if(m){const[k,id]=m.dataset.mo.split('|');openMealSheet(k,id)}
});

// ======================= 營養師課程：份數、餐盤、喝水 =======================
const svTxt=v=>[['s','澱粉'],['d','豆魚蛋肉'],['v','蔬菜'],['o','油脂'],['fr','水果'],['mk','乳品']].filter(([k])=>v[k]>0||k==='s'||k==='d').map(([k,l])=>`${l} ${+(+v[k]||0).toFixed(1)}`).join('・')+' 份';
// 餐點右邊：澱粉吃了幾份／這餐計畫幾份（點心沒有計畫，只顯示份數）
function starchCell(m,k){const v=m.ai.sv,pm=v&&!isSnack(m)&&svTargets(targets(),k)?.meals[mslot(m)],pd=pm&&k===today()&&weekPlan()?.today,ov=pm&&v.s>pm.s+.25&&!(pd&&pd.type!=='N'&&svDay(day(k)).v.s<=pd.day.s);   // 低碳日看整天總量，不挑單餐
  return`<b${ov?' class="ovt"':''}>${v?v.s:'-'}${pm?`<small>/${pm.s}</small>`:''}</b><span>${ov?'澱粉超過':'澱粉份'}</span>`}
const plateTag=m=>m.ai?.sv&&!useCourse()?`<i class="tag ok">澱粉 ${m.ai.sv.s} 份</i>`:'';
function svDay(d,slot){const v={s:0,d:0,v:0,fr:0,mk:0,o:0,plant:0,white:0,red:0,proc:0,egg:0,hiF:0,lo:0,mid:0,drink:0,noodle:0};let n=0,miss=0;
  (d?.meals||[]).forEach(m=>{const a=m.ai;if(!a)return;if(slot&&(isSnack(m)||mslot(m)!==slot))return;if(!a.sv){miss++;return}n++;Object.keys(v).forEach(k=>v[k]+=a.sv[k]||0)});
  Object.keys(v).forEach(k=>v[k]=Math.round(v[k]*2)/2);return{v,n,miss}}
function svLine(d){const{v,n}=svDay(d),w=d.water;return(n?`份數：澱粉${v.s}/豆魚蛋肉${v.d}(豆${v.plant}、白肉${v.white}、紅肉${v.red}、加工肉${v.proc}、蛋${v.egg}；高脂以上${v.hiF})/蔬菜${v.v}/水果${v.fr}/乳品${v.mk}/油脂${v.o}｜`:'')+(w?`喝水${w}ml｜`:'')}
// 假日後週一體重回升：整天澱粉 0–2 份，直到回到前兩週的低點
// 今天的澱粉上限：照一週規劃，有乳品就 1：1 扣掉
function starchLim(k,T,v){return Math.max(0,T.day.s-(useCourse()?v.mk||0:0))}
function rebound(){
  if(!useCourse())return null;const t=today(),mon=addD(t,-((new Date(t+'T00:00').getDay()+6)%7)),wm=db.days[mon]?.weight;if(wm==null)return null;
  let low=null;for(let i=1;i<=14;i++){const w=db.days[addD(mon,-i)]?.weight;if(w!=null&&(low==null||w<low))low=w}
  if(low==null||wm-low<0.3)return null;
  for(let k=addD(mon,1);k<=t;k=addD(k,1)){const w=db.days[k]?.weight;if(w!=null&&w<=low)return null}
  return{mon,wm,low,up:+(wm-low).toFixed(1)};
}
// 每日、每餐需要的份數：課程模式照營養師設定的每餐份數（planOf）；沒上課程時由熱量目標換算（svTargets 後半段）
// 營養師 App 設定的每餐份數（11/28 截圖：早餐 N、午餐 A；晚餐由每天合計推算），設定裡可以改
const PLAN0={早餐:{pl:'N',d:4,lo:2,v:0,s:2,o:1},午餐:{pl:'A',d:4,lo:2,v:3,s:2,o:2},晚餐:{pl:'A',d:4,lo:2,v:3,s:2,o:2}};
const planOf=()=>{const P=db.p.plan||{};return Object.fromEntries(MSL.map(n=>[n,{...PLAN0[n],...(P[n]||{})}]))};
const wGoal=()=>db.p.wgoal||(useCourse()?3000:2000);
function coursePg(){if(!useCourse())return undefined;const P=planOf();return MSL.reduce((a,n)=>a+P[n].d*7+P[n].s*2+P[n].v,0)}
const MSL=['早餐','午餐','晚餐'],MSP={早餐:.3,午餐:.35,晚餐:.35},MSV={早餐:1,午餐:2,晚餐:2};
// 有給 k 而且是今天：用一週規劃排的份數；其他時候是一般日
function svTargets(tg,k){
  const c=useCourse(),veg=5;if(!c&&!tg?.kcal)return null;tg=tg||{};
  if(c){const p=k&&k===today()?weekPlan()?.today:null;if(p)return{day:{...p.day},meals:p.meals,plan:p};
    const meals=typeMeals('N');return{day:sumMeals(meals),meals}}
  // 沒有上課程：澱粉依碳水目標換算，豆魚蛋肉＝(蛋白質目標 − 澱粉×2 − 蔬菜×1)÷7（代換表裡澱粉 1 份含蛋白質 2g、蔬菜 1g）
  const s=Math.max(0,Math.round(((tg.c||0)-veg*5)/15*2)/2),d=Math.max(0,Math.round(((tg.p||0)-s*2-veg)/7*2)/2);
  const meals={};MSL.forEach(n=>meals[n]={s:Math.round(s*(n==='午餐'?.4:.3)*2)/2,d:Math.round(d*MSP[n]*2)/2,v:MSV[n]});
  return{day:{s,d,v:veg,o:7,fr:null,mk:null},meals};   // 油脂：份量指南每天 3–7 茶匙，取上限
}
const mslot=m=>{const s=slotOf(m);return MSL.includes(s)?s:s==='宵夜'?'晚餐':'其他'};
function svTable(k,T){
  const d=day(k),E={},add=(n,v)=>{E[n]??={s:0,d:0,v:0,o:0,n:0};E[n].s+=v.s||0;E[n].d+=v.d||0;E[n].v+=v.v||0;E[n].o+=v.o||0;E[n].n++};
  d.meals.forEach(m=>{const v=m.ai?.sv;if(v){add(mslot(m),v);add('今天',v)}});
  const f=x=>Math.round(x*2)/2,cell=(e,t,key,cap)=>{const v=e?f(e[key]):0;if(t==null)return`<td>${e?v:'-'}</td>`;const ov=cap&&v>t,ok=!cap&&e&&v>=t;return`<td class="${ov?'ov':ok?'okc':''}"><b>${e?v:0}</b><span>/${t}</span></td>`};
  const row=(n,t,lbl)=>`<tr><th>${lbl||n}</th>${cell(E[n],t?.s,'s',1)}${cell(E[n],t?.d,'d',0)}${cell(E[n],t?.v,'v',0)}${cell(E[n],t?.o,'o',1)}</tr>`;
  return`<table class="svt"><tr><th></th><th>澱粉</th><th>豆魚蛋肉</th><th>蔬菜</th><th>油脂</th></tr>${MSL.map(n=>row(n,T.meals[n],n==='晚餐'&&T.meals[n].s===0?'晚餐 P':n)).join('')}${E['其他']?row('其他',null,'點心'):''}<tr class="tot">${row('今天',{...T.day,s:starchLim(k,T,svDay(d).v)}).slice(4)}</table>`
    +`<p class="mut" style="font-size:12px;margin:4px 2px 0">已吃／需要（份）。澱粉依每日碳水目標換算、豆魚蛋肉依蛋白質目標換算；蔬菜每天 5 份、每餐至少 1 份；油脂（烹調油、醬料、堅果）每天 3–7 茶匙。<button type="button" class="lnk" data-pg="1" style="font-size:12px">一份是多少？</button>${d.meals.some(m=>m.ai&&!m.ai.sv)?'有些餐點沒有份數資料（舊紀錄），沒算進去。':''}</p>`;
}
function svTgLine(){const T=svTargets(targets());if(!T)return'';return`\n營養師設定的份數目標（一般日）：每天澱粉${T.day.s}份、豆魚蛋肉${T.day.d}份、蔬菜${T.day.v}份、油脂${T.day.o}份${T.day.fr===0?'、水果0份、乳品0份':''}；每餐：${MSL.map(n=>{const m=T.meals[n];return`${n}${m.pl?m.pl+'餐盤 ':''}澱粉${m.s}/豆魚蛋肉${m.d}${m.lo!=null?`（低脂${m.lo}、中脂${m.mid}）`:''}/蔬菜${m.v}/油脂${m.o??'-'}`}).join('，')}。每天喝水目標 ${wGoal()} ml。照這些份數評估與建議；本週規劃有另外排的日子，照規劃的份數。`}
function courseHtml(k){
  const T=svTargets(targets(k),k),d=day(k),{v}=svDay(d),W=[];if(!T)return'';
  if(!useCourse())return`<div class="crs"><b>每日每餐需要的份數</b>${svTable(k,T)}</div>`;const rb=rebound();
  if(rb&&T.plan?.code==='reb')W.push(`週一體重比前兩週低點多 ${rb.up} kg：照課程，今天整天澱粉 0–2 份，直到回到 ${rb.low} kg（今天已吃 ${v.s} 份）。`);
  d.meals.forEach(m=>{const sv=m.ai?.sv;if(!sv)return;const nm=`${m.t}「${m.ai.name}」`;
    const pm=!isSnack(m)&&T.meals[mslot(m)];
    if(pm&&sv.s>pm.s+.25&&(!T.plan||T.plan.type==='N'||v.s>T.day.s))W.push(`${nm}澱粉 ${sv.s} 份，超過${mslot(m)}的 ${pm.s} 份${pm.s===0?'（P 餐盤，無澱粉）':''}。`);
    const meat=(sv.white||0)+(sv.red||0)+(sv.proc||0);if(meat>3)W.push(`${nm}肉類約 ${meat} 份，一餐的肉不要超過一個掌心大（約 2–3 份）。`);
    if(pm&&pm.v>0&&sv.v<1)W.push(`${nm}沒有蔬菜，每餐至少 1 份（葉菜約 1/2 碗）。`)});
  const cnt=(n,f)=>{let c=0;for(let i=0;i<n;i++){const x=db.days[addD(k,-i)];if(x&&svDay(x).v[f])c++}return c};
  if(v.drink){const c=cnt(7,'drink');W.push(`今天有含糖飲料${c>1?`，近 7 天第 ${c} 次（最多一週 1 次）`:''}；糖每 15g 算 1 份澱粉，正餐澱粉要減少。`)}
  if(v.noodle){const c=cnt(14,'noodle');W.push(`今天吃了泡麵${c>1?`，近 2 週第 ${c} 次（最多 1–2 週一次）`:''}；其他餐盡量無澱粉，下次選杯麵、非油炸、水煮換水、湯包少放。`)}
  if(v.mk>0)W.push(`今天有乳品 ${v.mk} 份，照營養師建議，當天主食澱粉 1：1 減少（今天澱粉上限變成 ${starchLim(k,T,v)} 份）。`);
  if(v.hiF>0)W.push(`高脂、超高脂的肉 ${v.hiF} 份（梅花、五花、牛腩、香腸、秋刀魚等），換成低脂或中脂（雞胸、魚、蝦、蛋、豆腐）。`);
  if(v.o>T.day.o+.25)W.push(`油脂 ${v.o} 份，超過每天 ${T.day.o} 份；多選清蒸、水煮，醬料少一點。`);
  if(v.red+v.proc>2)W.push(`紅肉／加工肉 ${v.red+v.proc} 份，超過每天 2 份。`);
  if(v.fr>0){const mon=addD(k,-((new Date(k+'T00:00').getDay()+6)%7));let c=0;for(let x=mon;x<=k;x=addD(x,1)){const s2=svDay(db.days[x]).v;if(s2.fr>0)c++}
    W.push(`今天有水果 ${v.fr} 份；初期一週最多 1–2 次，這週第 ${c} 天。`)}
  if(v.d>=4&&v.plant<v.d*.3)W.push(`豆魚蛋肉 ${v.d} 份裡豆製品只有 ${v.plant} 份，建議一半來自豆製品（每天 4–6 份）。`);
  if(!W.length)return'';
  return'<div class="crs"><b>課程提醒</b>'
    +`<ul>${W.map(x=>`<li>${esc(x)}</li>`).join('')}</ul></div>`;
}
// 食物份量指南（課程 App 的份量指南，重點整理）
document.addEventListener('click',e=>{if(e.target.closest('[data-pg]'))openSheet($('#pgd'))});
$('#pgx').onclick=$('#pgok').onclick=()=>closeSheet($('#pgd'));
// 課程模式的上方主卡：不看熱量，圓環是今天的澱粉份數（每天上限 4 份、低碳日 2 份），下面是豆魚蛋肉、蔬菜、油脂、喝水
let heroTab='今天';
const CAT=[['d','豆魚蛋肉','#9b7fe0','肉'],['v','蔬菜','#4caf72','菜'],['s','全穀雜糧','#b8894a','穀'],['o','油脂堅果','#e2a92b','油'],['fr','水果','#e8737a','果'],['mk','乳品','#4f8fe0','奶']];
// 課程模式的上方主卡（參考營養師 App）：今天／早餐／午餐／晚餐分頁，六大類 已吃／目標，超過打驚嘆號
function renderHeroSv(){
  const k=today(),d=day(k),el=$('#hero'),T=svTargets(targets(k),k),meal=heroTab!=='今天'?heroTab:null,all=svDay(d),{v,miss}=meal?svDay(d,meal):all;
  const tg=meal?{...T.meals[meal],fr:0,mk:0}:{...T.day,s:starchLim(k,T,all.v)},w=d.water||0,wg=wGoal();
  const tabs=`<div class="htabs" role="tablist">${['今天',...MSL].map(t=>`<button role="tab" aria-selected="${t===heroTab}" class="${t===heroTab?'on':''}" data-htab="${t}">${t}</button>`).join('')}</div>`;
  let top;
  if(meal){const ms=d.meals.filter(m=>m.ai&&!isSnack(m)&&mslot(m)===meal);
    top=`<div class="htop"><span class="ptag">${esc(tg.pl||'')} 餐盤</span><span class="mut">${ms.length?ms.map(m=>esc(m.ai.name)).join('、'):'還沒記錄'}</span></div>`}
  else top=`<div class="htop"><span>喝水 <b>${w}</b> / ${wg} ml</span><span class="wbtn"><button class="alt sm" data-wa="250">+250</button><button class="alt sm" data-wa="500">+500</button><button class="alt sm" data-wa="-250" aria-label="減少 250 毫升">−</button></span></div><div class="pbar thin"><i class="${w>=wg?'okb':''}" ${aw('hw',Math.min(100,w/wg*100))}></i></div>`;
  const tiles=CAT.map(([f,l,c,ch])=>{const x=Math.round((v[f]||0)*2)/2,t=tg[f]??0,ov=f!=='v'&&x>t+.25,pct=t?Math.min(100,x/t*100):(x?100:0);
    const sub=f==='d'&&tg.lo!=null?`<div class="csub">低脂 <b class="${v.lo>tg.lo+.25?'ovt':''}">${half(v.lo)}</b>/${tg.lo}・中脂 <b class="${v.mid>tg.mid+.25?'ovt':''}">${half(v.mid)}</b>/${tg.mid}</div>`:'';
    return`<div class="ct"><span class="ci" style="background:${c}">${ch}</span>${ov?'<i class="cx" aria-label="超過">!</i>':''}<span class="cl">${l}</span><b class="${ov?'ovt':''}">${x} <small>/ ${t}</small></b><div class="cb"><i style="background:${ov?'var(--warn)':c}" ${aw('ct'+f,pct)}></i></div>${sub}</div>`}).join('');
  const lim=starchLim(k,T,all.v),why=!meal&&lim!==T.day.s?`<div class="hero-note">今天澱粉上限 ${lim} 份（乳品 ${all.v.mk} 份 1：1 扣掉）</div>`:'';
  const pd=!meal&&T.plan&&(T.plan.type!=='N'||T.plan.code)?`<div class="hero-note" style="opacity:.95"><b>${PT[T.plan.type]}</b>　${esc(T.plan.why)}</div>`:'';
  const TT=['今天',...MSL],dots=`<div class="hdots" aria-hidden="true">${TT.map(t=>`<i class="${t===heroTab?'on':''}"></i>`).join('')}</div>`;
  el.innerHTML=tabs+`<div class="hsw">${top}<div class="cgrid">${tiles}</div>${pd}${why}${miss?`<div class="hero-note">有 ${miss} 餐沒有份數資料（舊紀錄），沒算進去</div>`:''}${dots}</div>`;
  el.querySelectorAll('[data-htab]').forEach(b=>b.onclick=()=>heroGo(TT.indexOf(b.dataset.htab)));
  animate(el);
}
// 今天／早餐／午餐／晚餐：點分頁或左右滑動切換，內容跟著手指移動
function heroGo(n,fromDx){
  const TT=['今天',...MSL],i=TT.indexOf(heroTab);if(n<0||n>=TT.length||n===i)return false;
  heroTab=TT[n];renderHeroSv();const g=$('#hero .hsw');
  if(g&&!RM.matches)g.animate([{transform:`translateX(${n>i?48:-48}px)`,opacity:.25},{transform:'none',opacity:1}],{duration:220,easing:'cubic-bezier(.2,.8,.2,1)'});
  return true;
}
(()=>{const el=$('#hero');let x0=null,y0=0,dx=0,lock=null;
  const g=()=>el.querySelector('.hsw'),back=()=>{const w=g();if(w){w.style.transition='transform .2s,opacity .2s';w.style.transform='';w.style.opacity=''}};
  el.addEventListener('touchstart',e=>{if(!useCourse()||e.touches.length>1){x0=null;return}x0=e.touches[0].clientX;y0=e.touches[0].clientY;dx=0;lock=null},{passive:true});
  el.addEventListener('touchmove',e=>{if(x0==null)return;const t=e.touches[0],ddx=t.clientX-x0,ddy=t.clientY-y0;
    if(lock==null&&(Math.abs(ddx)>10||Math.abs(ddy)>10))lock=Math.abs(ddx)>Math.abs(ddy)*1.2?'x':'y';
    if(lock!=='x')return;dx=ddx;const w=g(),TT=['今天',...MSL],i=TT.indexOf(heroTab),edge=(dx>0&&i===0)||(dx<0&&i===TT.length-1);
    if(w){w.style.transition='none';w.style.transform=`translateX(${dx*(edge?.2:.6)}px)`;w.style.opacity=1-Math.min(.45,Math.abs(dx)/450)}},{passive:true});
  const end=()=>{if(x0==null)return;x0=null;if(lock!=='x')return;const TT=['今天',...MSL],i=TT.indexOf(heroTab);
    if(Math.abs(dx)<50||!heroGo(dx<0?i+1:i-1))back()};
  el.addEventListener('touchend',end);el.addEventListener('touchcancel',()=>{x0=null;back()});
})();
// 設定：營養師的每餐份數
function renderPlanEdit(force){
  const el=$('#planed');if(!el||(!force&&el.contains(document.activeElement)))return;   // 正在輸入就不重畫，不然每打一個字鍵盤就收起來
  const P=planOf(),F=[['d','豆魚蛋肉'],['lo','其中低脂'],['v','蔬菜'],['s','全穀雜糧'],['o','油脂']];
  el.innerHTML=`<table class="svt plt"><tr><th></th><th>餐盤</th>${F.map(([,l])=>`<th>${l}</th>`).join('')}</tr>${MSL.map(n=>`<tr><th>${n}</th><td><select data-pn="${n}" data-pf="pl">${['N','A','A+','P'].map(o=>`<option${P[n].pl===o?' selected':''}>${o}</option>`).join('')}</select></td>${F.map(([f])=>`<td><input type="number" inputmode="decimal" step="0.5" min="0" data-pn="${n}" data-pf="${f}" value="${P[n][f]}"></td>`).join('')}</tr>`).join('')}</table>
  <p class="mut" style="font-size:12px;margin:4px 2px 8px">照營養師 App「早餐／午餐／晚餐 詳細數據」的六大類目標填。水果、乳品目前都是 0。<button type="button" class="lnk" id="planrs" style="font-size:12px">恢復預設</button></p>`;
  el.oninput=e=>{const x=e.target.closest('[data-pn]');if(!x)return;const P2=db.p.plan||{};P2[x.dataset.pn]={...(P2[x.dataset.pn]||{}),[x.dataset.pf]:x.dataset.pf==='pl'?x.value:Math.max(0,+x.value||0)};db.p.plan=P2;save();render()};
  el.onchange=e=>{const x=e.target.closest('[data-pn]');if(x)x.value=planOf()[x.dataset.pn][x.dataset.pf]};
  $('#planrs').onclick=()=>{delete db.p.plan;save();renderPlanEdit(true);render();toast('已恢復預設的每餐份數')};
}

function renderWater(){
  const el=$('#wtr');if(useCourse()){el.hidden=true;return}el.hidden=false;const d=day(today()),g=wGoal(),w=d.water||0;
  el.innerHTML=`<div class="rowh" style="margin-bottom:0"><b>喝水</b><span><b>${w}</b> / ${g} ml</span></div><div class="pbar thin"><i class="${w>=g?'okb':''}" style="width:${Math.min(100,w/g*100)}%"></i></div>`
    +`<div class="row" style="margin-top:10px"><button class="alt sm" data-wa="250">+250</button><button class="alt sm" data-wa="500">+500</button><button class="alt sm" data-wa="-250" aria-label="減少 250 毫升">−250</button></div>`;
}
document.addEventListener('click',e=>{const b=e.target.closest('[data-wa]');if(!b)return;const d=day(today()),g=wGoal(),was=d.water||0;
  d.water=Math.max(0,was+(+b.dataset.wa));if(!d.water)delete d.water;save();renderWater();if(useCourse())renderHero();if(was<g&&(d.water||0)>=g)toast(`今天喝水達標 ${g} ml`)});

// ======================= 一週規劃：看這週吃了什麼，決定後面幾天怎麼吃 =======================
// 規則全部來自營養師的課程建議，不會比營養師的說法更嚴格：
// 一般日澱粉 4–5 份；低碳日 2 份、豆魚蛋肉多 2 份；無澱粉日 0 份、豆魚蛋肉多 3 份；52 輕卡日一週最多 2 天、只能自己選。
// db.wk：lab＝使用者改過的「這天算什麼」、un＝不舒服、pick＝使用者替某天選的餐盤方向。沒有存規劃結果，每次畫面更新都重算。
const PT={N:'一般日',L:'低碳日',P:'無澱粉日',V:'52 輕卡日',B:'聚餐日'},LB={norm:'一般',hi:'高碳',big:'大餐',light:'52 輕卡',low:'吃很少',part:'沒記完'};
const FEAST=/聚餐|大餐|吃到飽|喜宴|喜酒|尾牙|春酒|合菜|辦桌|buffet/i,UNWELL=/不舒服|不適|生病|感冒|發燒|頭暈|暈眩|虛弱|胃痛|拉肚子|嘔吐/;
const WK=()=>{const w=db.wk??={};w.lab??={};w.un??={};w.pick??={};return w};
const sCap=()=>+db.p.smax>0?+db.p.smax:5;
const ptn=t=>(t==='V'?' ':'')+PT[t];
const plOf=s=>s<=0?'P':s<=1?'A+':s<=2?'A':'N';
// 估算熱量只在程式內部用來判斷吃得多或少，畫面不顯示
const svK=v=>(v.s||0)*70+(v.d||0)*65+(v.v||0)*25+(v.o||0)*45+(v.fr||0)*60+(v.mk||0)*120;
const mdk=k=>`${+k.slice(5,7)}/${+k.slice(8)}`,wd1=k=>'日一二三四五六'[new Date(k+'T00:00').getDay()];
// 把一天的澱粉減到上限：先減晚餐，再減早午餐裡比較多的那一餐
function trimS(M,cap){
  let tot=MSL.reduce((a,n)=>a+M[n].s,0);const cut=n=>{const x=Math.min(.5,M[n].s);M[n].s-=x;tot-=x};
  while(tot>cap+.01)cut(M.晚餐.s>0?'晚餐':M.早餐.s>M.午餐.s?'早餐':'午餐');
  return M;
}
// 某種日子的每餐份數。N 從營養師的每餐份數表來，其他種類再從 N 調整
function typeMeals(t,cap){
  const P=planOf(),M={};MSL.forEach(n=>M[n]={s:P[n].s,d:P[n].d,v:P[n].v,o:P[n].o,lo:P[n].lo});
  const more=L=>L.forEach(n=>{M[n].d++;M[n].lo++});   // 多吃的豆魚蛋肉算低脂
  if(t==='V'){[['早餐',3,0,0],['午餐',3,1,1],['晚餐',2,1,1]].forEach(([n,d,v,o])=>M[n]={s:0,d,v,o,lo:d-1})}
  else{trimS(M,Math.min(sCap(),cap??99));
    if(t==='L'){trimS(M,2);more(['午餐','晚餐'])}
    else if(t==='P'){trimS(M,0);more(MSL)}
    else if(t==='B'){trimS(M,4);const a=MSL.reduce((x,n)=>x+M[n].s,0);M.早餐.s=Math.min(1,a);M.午餐.s=0;M.晚餐.s=Math.max(0,a-M.早餐.s)}}
  MSL.forEach(n=>{const m=M[n];m.mid=Math.max(0,m.d-m.lo);m.pl=t!=='V'&&m.s===P[n].s?P[n].pl:plOf(m.s)});
  return M;
}
function sumMeals(meals){const day={s:0,d:0,v:0,o:0,lo:0,mid:0,fr:0,mk:0};MSL.forEach(n=>['s','d','v','o','lo','mid'].forEach(f=>day[f]+=meals[n][f]));return day}
// 這一天實際吃得怎樣。沒有紀錄就是「沒紀錄」，不會當成吃很少
function dayInfo(k){
  const d=db.days[k]||{meals:[]},W=WK(),t=today(),M=(d.meals||[]).filter(m=>m.ai),{v}=svDay(d),past=k<t,r={k,v,n:M.length,past,un:!!W.un[k]||tagHit(d,UNWELL)};
  let kc=0,unk=0;const S={};
  M.forEach(m=>{const a=m.ai,x=a.sv||{},q=a.kcal??(a.sv?svK(a.sv):null);if(q==null){unk++;return}kc+=q;const n=isSnack(m)?'點心':mslot(m),b=S[n]??={s:0,d:0,o:0,k:0};b.s+=x.s||0;b.d+=x.d||0;b.o+=x.o||0;b.k+=q});
  const base=sumMeals(typeMeals('N')),carb=v.s+v.fr+v.mk;r.kc=kc;r.carb=carb;   // 水果、乳品也算進醣（乳品 1：1）
  r.hi=carb>=sCap()+1.5;
  r.big=tagHit(d,FEAST)||M.some(m=>FEAST.test((m.ai.name||'')+(m.desc||'')))||
    Object.values(S).some(b=>((b.s>=4)+(b.d>=6)+(b.o>=4)>=2||b.d>=8||b.k>=1000)&&(kc>svK(base)*1.1||b.k>=1200));
  if(past&&!r.hi&&!r.big){
    const main=Object.keys(S).filter(n=>MSL.includes(n)),chose=W.pick[k]==='V';
    if(chose&&(!M.length||(kc<=800&&v.s<=1)))r.light=true;
    else if(!M.length)r.none=true;
    else if(unk)r.part=true;
    else if(M.length>=2&&v.s<=1&&kc>=400&&kc<=800&&(main.includes('晚餐')||M.length>2))r.light=true;   // 晚餐沒記時分不出是 52 還是漏記
    else if(kc<1000){if(main.length>=2&&main.includes('晚餐'))r.low=true;else r.part=true}
  }
  if(past&&M.length&&!unk&&!r.light&&!r.low&&!r.part&&v.s<=2)r.lc=v.s<=.5?2:1;
  r.auto=lbOf(r);
  const L=W.lab[k];
  if(L){const hi=r.hi;['hi','big','light','low','none','part','lc'].forEach(f=>delete r[f]);if(L!=='norm')r[L]=true;if(L==='big'&&hi)r.hi=true;r.fix=true}
  r.lbl=lbOf(r);return r;
}
const tagHit=(d,re)=>(d?.tags||[]).some(t=>re.test(tagN(t)));
const lbOf=r=>r.big?(r.hi?'大餐・高碳':'大餐'):r.hi?'高碳':r.light?'52 輕卡':r.low?'吃很少':r.none?'沒紀錄':r.part?'沒記完':r.lc===2?'無澱粉':r.lc?'低碳':r.past?'一般':'';
var wkMemo=null;
function weekPlan(){
  if(!useCourse())return null;if(wkMemo)return wkMemo;
  const t=today(),mon=wkStart(t),W=WK(),I={};for(let i=13;i>=0;i--){const k=addD(t,-i);I[k]=dayInfo(k)}
  let end=addD(mon,6);while(end<addD(t,3))end=addD(end,1);   // 週末時多排到下週，至少看得到後面 3 天
  const S={...I},reb=rebound(),days=[],less=x=>!!(x&&(x.light||x.low)),cnt=(a,b,f)=>{let c=0;for(let k=a;k<=b;k=addD(k,1))if(S[k]&&f(S[k]))c++;return c};
  for(let k=t;k<=end;k=addD(k,1)){
    const y=addD(k,-1),p=S[y]||{},me=k===t?I[t]:{},isT=k===t,ys=isT?'昨天':'前一天',hiN=cnt(wkStart(k),y,x=>x.hi),low7=cnt(addD(k,-6),y,less),un=me.un||(p.un&&'y');
    let type='N',cap,why,code='';
    if(un){code='un';why=`${un==='y'?ys+'不舒服':'身體不舒服'}，先照一般份數吃，不安排低碳或 52`}
    else if(less(p)){code='low';if(hiN)cap=4;why=`${ys}${p.light?'是 52 輕卡日':'吃得很少'}，${isT?'今天':'這天'}回到一般份數`+(hiN?'，這週有高碳日，所以澱粉取 4 份':'')}
    else if(low7>=3){code='low7';why='最近 7 天有 3 天以上吃得很少，先回到一般份數'}
    else if(p.big){type='L';code='big';why=`${ys}${p.plan?'聚餐':'吃了大餐'}，${isT?'今天':'這天'}正常吃三餐：先吃蔬菜和蛋白質，澱粉少一點`}
    else if(hiN){type='L';code='hi';why=`這週已經有 ${hiN} 天高碳，剩下的天數維持低碳`}
    else if(p.hi){type='L';code='hi';why=`${ys}是高碳日，${isT?'今天':'這天'}澱粉少一點`}
    else if(reb&&wkStart(k)===mon){type='L';code='reb';why=`週一體重比前兩週低點多 ${reb.up} kg，澱粉 0–2 份，直到回到 ${reb.low} kg`}
    else if(p.none||p.part){code='none';why=`${ys}${p.none?'沒有紀錄':'沒有記完'}，先照一般日；補記後會自動重算`}
    else why='照營養師的一般份數，澱粉一天 4–5 份';
    // 哪些方向現在不能選，以及原因
    const no={};
    if(un)no.L=no.P=no.V='不舒服的時候先照一般份數吃';
    else if(less(p))no.L=no.P=no.V='前一天已經吃得少，這天要回到一般份數';
    else if(low7>=3)no.L=no.P=no.V='最近吃得少的天數比較多，先回到一般份數';
    if(!no.V){const wkN=cnt(wkStart(k),y,less);
      if(wkN>=2)no.V='這週 52 或吃很少的日子已經有 2 天，營養師說一週最多 2 天';else if(low7>=2)no.V='最近 7 天已經有 2 天，一週最多 2 天';
      else if(p.big)no.V='大餐隔天先正常吃，不用吃很少來補';else if(p.none||p.part)no.V='前一天沒有完整紀錄，先照一般日';
      else if(isT&&(me.hi||me.big||me.carb>1))no.V='今天已經吃到澱粉了，改天再做'}
    const pk=W.pick[k],auto=type;let note='';
    if(pk&&PT[pk]){if(no[pk])note=`原本選的${ptn(pk)}先取消：${no[pk]}`;else if(pk!==type||pk==='V'){type=pk;cap=undefined;code='pick';why={N:'你選的一般日',L:'你選的低碳日',P:'你選的無澱粉日，豆魚蛋肉多吃 3 份',V:'你選的 52 輕卡日，隔天會回到一般份數',B:'這天有聚餐：其他餐先少吃澱粉、多吃蔬菜'}[pk]}}
    const meals=typeMeals(type,cap);let now='';
    if(isT&&(me.hi||me.big))now=`今天已經${me.big?'吃了大餐':'是高碳日'}，剩下的餐先吃蔬菜和蛋白質、不加澱粉，不用刻意不吃`;
    days.push({k,type,auto,code,why:now||why,why0:why,note,no,meals,day:sumMeals(meals),pick:!!pk&&!note,isT});
    if(isT){S[t]={...I[t]};if(type==='V'&&!I[t].fix)S[t].light=true;if(type==='B'&&!S[t].big){S[t].big=true;S[t].plan=true}}
    else S[k]={k,light:type==='V',big:type==='B',plan:true};
  }
  const past=[];for(let k=mon;k<=t;k=addD(k,1))past.push(I[k]);
  const c=f=>past.filter(f).length,l7=cnt(addD(t,-6),t,x=>less(x)&&!x.plan),A=I[addD(t,-1)],B=I[addD(t,-2)],l2=less(A)&&less(B)&&(A.low||B.low);
  const st={hi:c(x=>x.hi),big:c(x=>x.big),light:c(x=>x.light),low:c(x=>x.low),none:c(x=>x.none&&x.past),part:c(x=>x.part),zero:c(x=>x.lc===2)};
  const alert=I[t].un||I[addD(t,-1)].un?'有記錄到不舒服：先照一般份數吃，把狀況告訴你的營養師。症狀明顯或一直沒好，請去看醫生。'
    :l7>=3||l2?`最近 7 天有 ${l7} 天吃得很少。接下來先回到一般份數，也跟你的營養師說一聲。`:'';
  wkMemo={mon,end,I,days,st,alert,today:days[0],opt52:!alert&&!!(reb||plateau())&&days.some(d=>!d.no.V&&d.type!=='V')};
  queueMicrotask(()=>{wkMemo=null});return wkMemo;
}
const svShort=d=>`澱粉 ${d.s}・豆魚蛋肉 ${d.d}・蔬菜 ${d.v}・油脂 ${d.o}`,plShort=m=>MSL.map(n=>n[0]+' '+m[n].pl).join('・');
function wkStat(P){const s=P.st,L=[];if(s.hi)L.push(`高碳 ${s.hi} 天`);if(s.big)L.push(`大餐 ${s.big} 天`);if(s.light)L.push(`52 輕卡 ${s.light}/2 天`);if(s.zero)L.push(`無澱粉 ${s.zero} 天`);if(s.low)L.push(`吃很少 ${s.low} 天`);if(s.none)L.push(`${s.none} 天沒紀錄`);if(s.part)L.push(`${s.part} 天沒記完`);return L.length?'這週到目前：'+L.join('、'):P.mon===today()?'新的一週開始了':'這週目前沒有高碳、大餐或 52'}
// 給 AI 的同一份規劃，讓總結、配餐和畫面說法一致
function wkText(){
  const P=weekPlan();if(!P)return'';
  return`\n本週規劃（App 依紀錄排的，建議要和它一致，不要另外提出相反的方向）：${wkStat(P)}。${P.days.map(d=>`${d.k}${d.isT?'（今天）':''}${ptn(d.type)}：${svShort(d.day)} 份${d.type==='N'&&!d.code?'':`，因為${d.why}`}`).join('；')}。`
    +`${P.st.light>=2?'這週的 52 輕卡日已經有 2 天，不要再建議 52。':'不要主動要求做 52 輕卡日，只能說可以自己選。'}沒有紀錄的日子就說沒紀錄，不要當成吃很少。吃了大餐不要建議斷食或不吃。語氣中性，不要責備。${P.alert?'重要：'+P.alert:''}`;
}
function renderWk(){
  const el=$('#wkp'),P=weekPlan();if(!P){el.hidden=true;return}el.hidden=false;
  const pd=Object.fromEntries(P.days.map(d=>[d.k,d])),t=today(),open=!!el.querySelector('details[open]');
  const strip=[...Array(7)].map((_,i)=>{const k=addD(P.mon,i),x=P.I[k],f=pd[k],lab=k<t?x.lbl:k===t&&x.lbl?x.lbl:PT[f.type].replace('日','').replace('52 ','');
    const c=k>t||(k===t&&!x.lbl)?'pl':x.big||x.hi?'hi':x.light||x.low?'lo':x.none||x.part?'no':'ok';
    return`<button type="button" class="wkc ${c}${k===t?' now':''}" data-wk="${k}" aria-label="${mdk(k)} ${lab}"><span>${wd1(k)}</span><b>${lab.replace('・','<br>').replace('52 輕卡','輕卡').replace('吃很少','偏少').replace('沒紀錄','未記').replace('沒記完','未完')}</b></button>`}).join('');
  const row=d=>`<button type="button" class="wkr" data-wk="${d.k}"><span class="wkd"><b>${d.isT?'今天':'週'+wd1(d.k)}</b><small>${mdk(d.k)}</small></span><span class="wkm"><span><i class="wkt ${d.type}">${PT[d.type]}</i><small>${plShort(d.meals)}</small></span><span class="wks">${svShort(d.day)}</span><small>${esc(d.why)}${d.note?'。'+esc(d.note):''}</small></span></button>`;
  const a=P.days.slice(0,3),b=P.days.slice(3);
  el.innerHTML=`<b>這週接下來怎麼吃</b><p class="mut" style="margin:2px 0 10px">${wkStat(P)}</p>`+(P.alert?`<div class="callout warn">${esc(P.alert)}</div>`:'')
    +`<div class="wkg">${strip}</div>${a.map(row).join('')}`+(b.length?`<details class="rcd"${open?' open':''}><summary>再看後面 ${b.length} 天</summary>${b.map(row).join('')}</details>`:'')
    +(P.opt52?`<p class="mut" style="margin:10px 2px 0">體重下降慢或回升時，營養師給的選項有：一週 3 天以上無澱粉，或找 2 天做 52 輕卡（這週 ${P.st.light}/2 天）。想做的話，點那一天自己選。</p>`:'')
    +'<p class="mut" style="margin:8px 2px 0;font-size:12px">點日期可以改「這天算什麼」或換方向。新增、修改、刪除餐點後會自動重算。</p>';
}
let wkK='';
function openWk(k){wkK=k;wkSheet();openSheet($('#wkd'))}
function wkSheet(){
  const P=weekPlan(),k=wkK,t=today(),x=k<=t?P.I[k]:null,d=P.days.find(y=>y.k===k),W=WK();if(!P||(!x&&!d))return;
  const pill=(a,v,l,on,no)=>`<button type="button" class="pill${on?' on':''}" data-${a}="${v}"${no?' disabled':''} aria-pressed="${!!on}">${l}</button>`;
  let h='';
  if(d){h+=`<p style="margin:0 0 4px"><i class="wkt ${d.type}">${PT[d.type]}</i></p><p style="margin:4px 0 8px;font-size:14px">${esc(d.why)}。${d.note?esc(d.note)+'。':''}</p>`
      +`<table class="svt"><tr><th></th><th>餐盤</th><th>澱粉</th><th>豆魚蛋肉</th><th>蔬菜</th><th>油脂</th></tr>${MSL.map(n=>{const m=d.meals[n];return`<tr><th>${n}</th><td>${m.pl}</td><td>${m.s}</td><td>${m.d}</td><td>${m.v}</td><td>${m.o}</td></tr>`}).join('')}<tr class="tot"><th>一天</th><td></td><td>${d.day.s}</td><td>${d.day.d}</td><td>${d.day.v}</td><td>${d.day.o}</td></tr></table>`
      +(d.type==='V'?'<p class="mut" style="margin:8px 0 0">營養師的例子：無糖豆漿 400 cc、雞蛋 2 顆、超商雞胸肉、毛豆 1 包、蔬菜 1–2 拳頭、堅果 5–10 顆。不舒服就停下來，照一般份數吃。</p>':d.type==='B'?'<p class="mut" style="margin:8px 0 0">先假設聚餐是晚餐，不是的話把兩餐對調。飲料選無糖茶或無糖氣泡水。</p>':d.code==='big'?'<p class="mut" style="margin:8px 0 0">三餐都要吃，不用斷食來補。水喝夠，選清蒸、水煮、少油的菜。</p>':'')
      +`<h3>換方向</h3><div class="pills wkw">${pill('wp','','自動',!d.pick)}${Object.entries(PT).map(([v,l])=>pill('wp',v,l,d.pick&&d.type===v,d.no[v])).join('')}</div>`
      +(d.no.V||d.no.P?`<p class="mut" style="margin:8px 0 0">${d.no.P?`低碳、無澱粉、52 現在不能選：${d.no.P}`:`52 現在不能選：${d.no.V}`}。</p>`:'<p class="mut" style="margin:8px 0 0">無澱粉日適合沒有運動的日子。52 是體重下降慢或連假後回升時的選項，一週最多 2 天。</p>')}
  if(x){const L=W.lab[k]||'';
    h+=`<h3>${k===t?'今天':'這天'}算什麼？</h3>`+(k<t?`<p class="mut" style="margin:0 0 8px">${x.n?`紀錄 ${x.n} 筆：${svTxt(x.v)}。`:'這天沒有紀錄。'}</p>`:'')
      +`<div class="pills wkw">${pill('wl','','自動'+(x.auto?`（${x.auto}）`:''),!L)}${(k===t?['hi','big']:Object.keys(LB)).map(v=>pill('wl',v,LB[v],L===v)).join('')}</div>`
      +`<label style="margin-top:12px"><input type="checkbox" id="wkun"${W.un[k]?' checked':''}>${k===t?'今天':'這天'}身體不舒服</label>`+(k>=addD(t,-1)&&x.un?`<div class="callout warn">${esc(P.alert)}</div>`:'')
      +(k<t?`<button type="button" class="alt sm" id="wkgo">看這天的紀錄</button>`:'')}
  $('#wkdt').textContent=`${mdk(k)} 週${wd1(k)}`;$('#wkdb').innerHTML=h;
  const done=m=>{const old=addD(t,-60);Object.values(W).forEach(o=>Object.keys(o).forEach(q=>{if(q<old)delete o[q]}));save();render();wkSheet();toast(m)};
  $('#wkdb').querySelectorAll('[data-wp]').forEach(b=>b.onclick=()=>{b.dataset.wp?W.pick[k]=b.dataset.wp:delete W.pick[k];done('已更新，後面的天數重新排好了')});
  $('#wkdb').querySelectorAll('[data-wl]').forEach(b=>b.onclick=()=>{b.dataset.wl?W.lab[k]=b.dataset.wl:delete W.lab[k];done('已更新，後面的天數重新排好了')});
  const u=$('#wkun');if(u)u.onchange=()=>{u.checked?W.un[k]=1:delete W.un[k];done(u.checked?'已記下，先照一般份數吃':'已取消')};
  const g=$('#wkgo');if(g)g.onclick=()=>{closeSheet($('#wkd'));jumpTo(k)};
}
document.addEventListener('click',e=>{const b=e.target.closest('[data-wk]');if(b)openWk(b.dataset.wk)});
$('#wkx').onclick=()=>closeSheet($('#wkd'));

// ======================= 下一餐份數建議與代換（不用 AI） =======================
// 每 1 份的份量（食物份量指南＋課程筆記）。q×份數＝份量；g＝每份大約重量
const EXCH={
  d:[{n:'嫩豆腐',q:.5,u:'盒',src:'豆'},{n:'無糖豆漿',q:190,u:'ml',src:'豆'},{n:'五香豆干',q:2,u:'塊',src:'豆'},{n:'板豆腐',q:.25,u:'盒',src:'豆'},{n:'毛豆仁',q:50,u:'g',src:'豆'},{n:'生豆包',q:2/3,u:'片',src:'豆'},
     {n:'雞蛋',q:1,u:'顆',src:'蛋'},{n:'雞胸肉',q:1/3,u:'片',g:30,src:'白肉'},{n:'白肉魚片',q:.25,u:'掌',g:35,src:'白肉'},{n:'蝦仁',q:6,u:'隻',src:'白肉'},{n:'小雞腿',q:.5,u:'支',src:'白肉'},{n:'鮭魚',q:.2,u:'片',g:35,src:'白肉'},{n:'蛤蜊',q:12,u:'個',src:'白肉'},{n:'豬牛瘦肉',q:.25,u:'掌',g:35,src:'紅肉'}],
  s:[{n:'糙米飯',q:.25,u:'碗',g:40},{n:'地瓜',q:55,u:'g'},{n:'南瓜',q:85,u:'g'},{n:'馬鈴薯',q:90,u:'g'},{n:'玉米',q:6,u:'公分'},{n:'燕麥片',q:3,u:'湯匙'},{n:'全麥薄吐司',q:1,u:'片'},{n:'山藥',q:80,u:'g'},{n:'饅頭',q:.25,u:'個'},{n:'麵（熟）',q:60,u:'g'}],
  v:[{n:'葉菜（熟）',q:.5,u:'碗'},{n:'菇類',q:1,u:'碗'},{n:'瓜類',q:1,u:'碗'},{n:'筍類、蘿蔔',q:1,u:'碗'},{n:'大番茄',q:1,u:'顆'},{n:'生菜',q:100,u:'g'}],
  o:[{n:'烹調油',q:1,u:'茶匙'},{n:'腰果或杏仁果',q:5,u:'粒'},{n:'開心果',q:15,u:'粒'},{n:'核桃',q:2,u:'粒'},{n:'酪梨',q:.25,u:'顆'}]};
const half=x=>Math.round(x*2)/2,clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
function fr(x){if(x>=100)return String(Math.round(x/10)*10);if(x>=10)return String(Math.round(x));const w=Math.floor(x+.02),r=x-w;if(r<.06)return String(w);const F=[[.2,'1/5'],[.25,'1/4'],[1/3,'1/3'],[.5,'1/2'],[2/3,'2/3'],[.75,'3/4']],m=F.reduce((a,b)=>Math.abs(b[0]-r)<Math.abs(a[0]-r)?b:a)[1];return w?`${w} 又 ${m}`:m}
const amt=(it,n)=>`${it.n} ${fr(it.q*n)} ${it.u}${it.g?`（約 ${Math.round(it.g*n)}g）`:''}`;
// 最近 14 天吃過的食物名稱：代換清單先放你常吃的
function recentNames(){const c={};for(let i=0;i<14;i++)(db.days[addD(today(),-i)]?.meals||[]).forEach(m=>(m.ai?.parts||[]).forEach(q=>{c[q.n]=(c[q.n]||0)+1}));return c}
const favScore=(it,R)=>Object.entries(R).reduce((a,[n,c])=>a+(n.includes(it.n.replace(/（.*/,'').slice(0,2))?c:0),0);
// 下一餐份數：先照這一餐的餐盤規劃（svTargets 的每餐份數），再依今天前面幾餐比規劃多吃或少吃的份數調整，最後參考前 3 天
function mealRec(){
  const k=today(),T=svTargets(targets(k),k);if(!T)return null;const N0=svTargets(targets(k)).day;   // N0＝一般日，用來和前 3 天比
  const d=day(k),{v}=svDay(d);let ns=nextSlot();
  // 這個時段的正餐已經記了，就往下一餐看
  const eatenSlot=n=>d.meals.some(m=>m.ai&&!isSnack(m)&&mslot(m)===n);
  if(MSL.includes(ns)&&eatenSlot(ns))ns=ns==='晚餐'?'宵夜':MSL[MSL.indexOf(ns)+1];
  if(ns==='下午點心'&&eatenSlot('晚餐'))ns='宵夜';
  const late=ns==='宵夜',slot=ns==='下午點心'?'晚餐':late?'宵夜':ns;
  const R3=[1,2,3].map(i=>svDay(db.days[addD(k,-i)])).filter(x=>x.n),r3=R3.length>=2?Object.fromEntries(['s','d','v','plant','red','proc','hiF'].map(f=>[f,avg(R3.map(x=>x.v[f]||0))])):null;
  const notes=T.plan&&(T.plan.type!=='N'||T.plan.code)?[`今天是${ptn(T.plan.type)}：${T.plan.why}。`]:[],adj={s:0,d:0,v:0};let base,S,D,V;
  if(late){ // 宵夜：今天的餐盤已經結束，只在還差很多時補一點
    base={s:0,d:0,v:0};const dd=T.day.d-v.d,vv=T.day.v-v.v;
    S=0;D=dd>=2?Math.min(2,half(dd)):0;V=vv>=2?1:0;if(D||V)notes.push('今天的三餐已經結束，這是補不足的小份量；不餓可以不吃。');else notes.push('今天的份數差不多了，不餓就不用再吃。');
  }else{
    base=T.meals[slot];const idx=MSL.indexOf(slot),done=MSL.slice(0,idx),rest=MSL.length-idx;
    // 前面幾餐「應該吃」的份數
    const exp={s:0,d:0,v:0};done.forEach(n=>['s','d','v'].forEach(f=>exp[f]+=T.meals[n][f]));
    const diff=f=>v[f]-exp[f];   // ＋多吃、－少吃
    // 豆魚蛋肉：少吃或多吃的份數平均分到剩下的正餐
    if(Math.abs(diff('d'))>=.5)adj.d=half(-diff('d')/rest);
    D=clamp(base.d+adj.d,Math.min(1,base.d),Math.max(4,base.d));const capD=D!==base.d+adj.d;adj.d=D-base.d;
    if(Math.abs(diff('d'))>=.5&&adj.d)notes.push(diff('d')<0?`前面少吃了豆魚蛋肉 ${-diff('d')} 份，這餐加 ${adj.d} 份${capD?`（一餐最多 ${Math.max(4,base.d)} 份，剩下的不用硬補）`:rest>1?'，其他分到之後的正餐':''}。`:`前面多吃了豆魚蛋肉 ${diff('d')} 份，這餐少 ${-adj.d} 份。`);
    // 蔬菜：少吃的平均補到剩下的正餐（多吃不用扣）
    if(diff('v')<=-1)adj.v=Math.ceil(-diff('v')/rest);const vShort=diff('v')<=-1?-diff('v'):0;
    // 澱粉：多吃的從這餐扣（少吃不用補），也不超過今天剩下的額度（喝了乳品會先扣）
    const lim=starchLim(k,T,v),room=Math.max(0,lim-v.s);
    if(diff('s')>=.5){adj.s=-Math.min(base.s,diff('s'));notes.push(`前面多吃了澱粉 ${diff('s')} 份，這餐少 ${-adj.s} 份。`)}
    S=Math.max(0,Math.min(base.s+adj.s,room));if(S<base.s+adj.s){adj.s=S-base.s;if(v.mk)notes.push(`今天有乳品 ${v.mk} 份，澱粉 1：1 扣掉。`)}
    // 前 3 天的趨勢
    const r3v=T.plan?.type!=='V'&&r3&&r3.v<T.day.v-1&&adj.v<1;if(r3v)adj.v+=1;
    V=clamp(base.v+adj.v,base.v===0?0:1,Math.max(base.v,slot==='早餐'?2:3));adj.v=V-base.v;
    if(vShort&&adj.v)notes.push(`前面少吃了蔬菜 ${vShort} 份，這餐加 ${adj.v} 份${adj.v<vShort?'（一餐最多 3 份）':''}。`);
    else if(r3v&&adj.v)notes.push(`前 3 天蔬菜平均 ${half(r3.v)} 份，這餐多加 1 份。`);
    if(r3&&r3.s>N0.s+.5)notes.push(`前 3 天澱粉平均 ${half(r3.s)} 份，超過一般日的 ${N0.s} 份，澱粉盡量吃少一點。`);
  }
  if(r3&&r3.d<N0.d-2&&!late)notes.push(`前 3 天豆魚蛋肉平均 ${half(r3.d)} 份，比一般日的 ${N0.d} 份少，這餐的蛋白質先吃。`);
  const plantFirst=v.plant<2||(r3&&r3.plant<4),noRed=v.red+v.proc>=2||(r3&&r3.red+r3.proc>=2);
  if(plantFirst&&r3&&r3.plant<4&&!late)notes.push(`前 3 天豆製品平均 ${half(r3.plant)} 份（課程建議每天 4–6），這餐先用豆製品。`);
  if(r3&&r3.hiF>0&&!late)notes.push('最近有吃到高脂肉，這餐選低脂、中脂。');
  return{slot,snack:late,base,adj,s:S,d:D,v:V,o:late?0:(base.o??1),pl:base.pl&&S<base.s?plOf(S):base.pl,notes,plantFirst,noRed,ahead:ns==='下午點心'};
}
// 份數 → 具體吃法
function recCombo(rec){
  const R=recentNames(),fav=(list,f)=>list.filter(f).sort((a,b)=>favScore(b,R)-favScore(a,R)),C={};
  // 豆魚蛋肉：早餐蛋＋豆漿；午晚餐豆製品＋白肉，一餐的肉不超過 3 份
  let left=rec.d;const parts=[];
  if(rec.d>0){
    if(rec.slot==='早餐'){parts.push([EXCH.d.find(x=>x.n==='雞蛋'),Math.min(1,left)]);left-=1;if(left>0)parts.push([EXCH.d.find(x=>x.n==='無糖豆漿'),left]);}
    else if(rec.snack){parts.push([EXCH.d.find(x=>x.n==='無糖豆漿'),left])}
    else{const pl=fav(EXCH.d,x=>x.src==='豆'&&['嫩豆腐','五香豆干','生豆包','板豆腐'].includes(x.n))[0],meat=fav(EXCH.d,x=>x.src==='白肉'&&x.g)[0]||EXCH.d.find(x=>x.n==='雞胸肉');
      const p=Math.max(rec.plantFirst?2:1,left-3);parts.push([pl,Math.min(left,p)]);left-=Math.min(left,p);if(left>0)parts.push([meat,left])}
    C.d=parts.filter(x=>x[1]>0).map(([it,q])=>amt(it,q)).join('＋');
  }
  if(rec.s>0){const a=fav(EXCH.s,x=>['糙米飯','地瓜','南瓜','燕麥片','全麥薄吐司','馬鈴薯'].includes(x.n));const s1=rec.slot==='早餐'?EXCH.s.find(x=>x.n==='全麥薄吐司'):a[0];C.s=`${amt(s1,rec.s)}，或 ${amt(a.find(x=>x!==s1&&(rec.slot==='早餐'||x!==a[0])),rec.s)}`}
  if(rec.v>0){const L=EXCH.v[0],M=EXCH.v[1];C.v=rec.v<=2?amt(L,rec.v):`${amt(L,2)}＋${amt(M,rec.v-2)}`}
  return C;
}
function swapList(f,rec){const R=recentNames();let L=EXCH[f];if(f==='d'&&rec.noRed)L=L.filter(x=>x.src!=='紅肉');return[...L].sort((a,b)=>favScore(b,R)-favScore(a,R)).map(it=>amt(it,1))}
function recHtml(){
  const rec=mealRec();if(!rec)return'';const C=recCombo(rec);
  const adj=f=>!rec.snack&&rec.adj?.[f]?`<small class="rca">${rec.adj[f]>0?'＋':'－'}${Math.abs(rec.adj[f])}</small>`:'';
  const row=(f,l,n,txt,cap)=>`<div class="rcl"><span class="rcn2">${l}<b>${cap&&n>0?'≤':''}${n}</b>${adj(f)}</span><span class="rcx">${esc(txt||'')}</span></div>`;
  const cats=[[rec.snack&&!rec.d?0:1,'d','豆魚蛋肉',rec.d,C.d],[rec.snack&&!rec.v?0:1,'v','蔬菜',rec.v,C.v],[rec.snack?0:1,'s','澱粉',rec.s,rec.s>0?C.s:'這餐無澱粉',1],[rec.o?1:0,'o','油脂',rec.o,rec.o?`烹調油 ${rec.o} 茶匙以內`:'',1]].filter(x=>x[0]);
  return`<div class="rec"><div class="rech"><b>下一餐：${esc(rec.slot)}</b>${rec.pl?`<span class="ptag">${esc(rec.pl)} 餐盤</span>`:''}<span class="mut" style="margin-left:auto;font-size:12px">份</span></div>`
    +(rec.ahead?'<div class="mut" style="font-size:12px;margin-top:2px">下午點心可選無糖豆漿或茶葉蛋（晚餐豆魚蛋肉就少 1 份）</div>':'')
    +cats.map(([,f,l,n,t,cap])=>row(f,l,n,t,cap)).join('')
    +`<details class="rcd"><summary>換別的吃法（1 份＝）</summary>${cats.filter(x=>x[3]>0).map(([,f,l])=>`<p><b>${l}</b>　${swapList(f,rec).map(esc).join('・')}</p>`).join('')}<p><button type="button" class="lnk" data-pg="1" style="font-size:12px">完整份量指南</button></p></details>`
    +(rec.notes.length?`<details class="rcd"><summary>為什麼這樣建議（${rec.notes.length}）</summary><ul class="rcn">${rec.notes.map(x=>`<li>${esc(x)}</li>`).join('')}</ul><p class="mut" style="font-size:12px">先照這一餐的餐盤，再依今天前面幾餐多吃或少吃的份數、前 3 天的紀錄調整。</p></details>`:'')
    +'</div>';
}

// ======================= 今日熱量分布、剩餘額度、下一餐建議 =======================
const SLOTS=[['早餐','var(--warn)'],['午餐','var(--ac)'],['下午','#9a7fc0'],['晚餐','var(--ok)'],['宵夜','#5f86b0'],['點心','#c07a9a']];
const slotOf=m=>isSnack(m)?'點心':(m.t||'12:00')<'10:30'?'早餐':m.t<'14:30'?'午餐':m.t<'17:00'?'下午':m.t<'21:00'?'晚餐':'宵夜';
const nextSlot=()=>{const t=nowT();return t<'10:30'?'早餐':t<'14:30'?'午餐':t<'17:00'?'下午點心':t<'21:00'?'晚餐':'宵夜'};
// 剩餘額度：蛋白質、纖維是「還差」，熱量、碳水、脂肪是「還能吃」（脂肪是上限）
function leftOf(t,tg){return{k:Math.round(tg.kcal-t.kcal),p:tg.p?Math.round(tg.p-t.p):null,c:tg.c?Math.round(tg.c-t.c):null,f:tg.f?Math.round(tg.f-t.f):null,b:tg.fib?Math.round(tg.fib-t.fib):null}}
function nxtRules(L,tg){
  const r=[];
  if(L.k<=0)r.push('今天熱量已經達到或超過目標，這餐請給最低熱量、高蛋白、高纖的選擇；也提醒使用者不需要因此不吃');
  else if(L.k<350)r.push(`剩餘熱量只有 ${L.k} 大卡，請給小份量、高飽足感的選擇`);
  if(L.c!=null&&L.c<tg.c*.2)r.push('今天碳水已經吃夠了，這餐請配成「無澱粉、純蛋白、高纖蔬菜」（不要飯、麵、麵包、地瓜、玉米、含糖飲料）');
  if(L.f!=null&&L.f<8)r.push('脂肪快到上限或已超過，請避開油炸、勾芡、肥肉、濃醬，選水煮、清蒸、烤的料理');
  if(L.p!=null&&L.p>25)r.push(`蛋白質還差 ${L.p}g，這餐請優先補足蛋白質`);
  return r;
}
function renderNxt(){
  const el=$('#nxt'),k=today(),d=day(k),tg=targets(k),cm=useCourse();
  if(!cm&&(!tg||!tg.kcal)){el.hidden=true;return}
  const{t}=nutSum([d]),L=cm?null:leftOf(t,tg),ms=d.meals.filter(m=>m.ai?.kcal>0);el.hidden=false;
  // 課程模式不算熱量：只看份數與餐盤
  let h=cm?'<b>今日份數與下一餐</b>':'<b>今日熱量分布與剩餘額度</b>';
  if(cm){const p=weekPlan().today;h+=`<p style="margin:6px 2px 0;font-size:14px"><i class="wkt ${p.type}">${PT[p.type]}</i>　${esc(p.why)}</p>`}
  else if(ms.length){
    const by={};ms.forEach(m=>{const s=slotOf(m);by[s]=(by[s]||0)+m.ai.kcal});
    const tot=Object.values(by).reduce((a,b)=>a+b,0),sc=Math.max(tot,tg.kcal);
    h+=`<div class="dist" role="img" aria-label="今天各時段熱量">${SLOTS.filter(([s])=>by[s]).map(([s,c])=>`<i style="width:${by[s]/sc*100}%;background:${c}"></i>`).join('')}<span class="tgm" style="left:calc(${tg.kcal/sc*100}% - 1px)"></span></div>`
      +`<div class="dleg">${SLOTS.filter(([s])=>by[s]).map(([s,c])=>`<span><i style="background:${c}"></i>${s} ${Math.round(by[s])}</span>`).join('')}<span>｜目標 ${tg.kcal}</span></div>`;
  }else h+='<p class="mut" style="margin:6px 0 0;font-size:14px">還沒有今天的餐點，下面是今天全部的額度。</p>';
  if(!cm){const box=(l,v,u,need)=>{if(v==null)return`<div><span>${l}</span><b>-</b><small>&nbsp;</small></div>`;
    if(need)return v>0?`<div><span>${l}</span><b>${v}</b><small>還差 ${u}</small></div>`:`<div class="ok"><span>${l}</span><b>✓</b><small>已達標</small></div>`;
    return v>=0?`<div><span>${l}</span><b>${v}</b><small>還能吃 ${u}</small></div>`:`<div class="ov"><span>${l}</span><b>${-v}</b><small>超過 ${u}</small></div>`};
  h+=`<div class="lefts">${box('熱量',L.k,'大卡')}${box('蛋白質',L.p,'g',1)}${box('碳水',L.c,'g')}${box('脂肪上限',L.f,'g')}</div>`;
  const hint=L.k<=0?'今天熱量已達目標，下一餐選低熱量、高蛋白、多蔬菜就好，不用刻意不吃。':L.c!=null&&L.c<tg.c*.2?'碳水已經吃夠了，下一餐建議無澱粉、純蛋白、高纖蔬菜。':L.f!=null&&L.f<8?'脂肪快到上限，下一餐避開油炸、勾芡和濃醬。':L.p!=null&&L.p>25?`蛋白質還差 ${L.p}g，下一餐優先補蛋白質。`:'';
  if(hint)h+=`<p style="margin:8px 2px 0;font-size:14px">${hint}</p>`;}
  h+=recHtml();
  const nx=d.nx;
  if(nx?.opts?.length){
    const stale=nx.n!=null?nx.n!==d.meals.length:Math.round(t.kcal)!==nx.eaten;
    h+=`<p class="mut" style="margin:12px 2px 0;font-size:13px">${esc(nx.slot)}建議（${nx.at} 依當時紀錄）${stale?'・紀錄有變動，可以重新配':''}</p>`+(nx.tip?`<p style="margin:4px 2px 0;font-size:14px">${esc(nx.tip)}</p>`:'')
      +nx.opts.map((o,i)=>{const T=partsTotal(o.parts);return`<div class="nxo"><b>${esc(o.title)}</b>${T.sv?`<i class="tag ok">澱粉 ${T.sv.s} 份</i>`:''}<ul>${o.parts.map(q=>`<li>${esc(q.n)} ${esc(q.a||'')}${cm?(q.s!=null?`・${svTxt(q)}`:''):`・${q.k} 大卡`}</li>`).join('')}</ul><div class="mut" style="font-size:13px">${cm?(T.sv?`共 ${svTxt(T.sv)}`:''):`共 ${T.kcal} 大卡｜蛋白質 ${T.protein_g}g｜碳水 ${T.carb_g}g｜脂肪 ${T.fat_g}g`}${o.why?`<br>${esc(o.why)}`:''}</div><div class="row"><button class="sm alt" data-nxeat="${i}">就吃這個（記下來）</button></div></div>`}).join('');
  }
  h+=courseHtml(k);
  h+=`<div class="row" style="margin-top:12px"><button class="sm" id="nxgo">${IC('spark',16)} ${nx?.opts?.length?'重新配':'幫我配'}${esc(mealRec()?.slot||nextSlot())}</button></div>`;
  el.innerHTML=h;
  $('#nxgo').onclick=planNext;
}
async function planNext(){
  const k=today(),d=day(k),tg=targets(k),cm=useCourse();if(!cm&&!tg?.kcal)return;
  const{t}=nutSum([d]),L=cm?null:leftOf(t,tg),slot=mealRec()?.slot||nextSlot(),b=$('#nxgo');b.disabled=true;b.textContent='配餐中…';
  const eatenL=d.meals.filter(m=>m.ai).map(m=>`${m.t} ${m.ai.name}${cm?(m.ai.sv?`（${svTxt(m.ai.sv)}）`:''):` ${m.ai.kcal ?? '-'}大卡`}`).join('；')||'（還沒吃）';
  const fs=foodMatch('').slice(0,20).map(f=>cm?`${f.name}（${f.unit}）蛋白質${f.protein_g||0}g、碳水${f.carb_g??'-'}g`:`${f.name}（${f.unit}）${f.kcal}kcal、蛋白質${f.protein_g||0}g`).join('；');
  const after=slot==='早餐'||slot==='午餐';
  const txt=`現在 ${nowT()}，請幫我配「${slot}」。`+(cm?`\n今天已吃：${eatenL}。\n不要計算熱量，用份數和餐盤來配；回傳的 kcal 等數字照填即可，但說明裡不要提熱量。`:`\n今天目標：熱量 ${tg.kcal} 大卡、蛋白質 ${tg.p}g、碳水 ${tg.c}g、脂肪上限 ${tg.f}g、纖維 ${tg.fib}g。`
    +`\n今天已吃：熱量 ${Math.round(t.kcal)}、蛋白質 ${Math.round(t.p)}g、碳水 ${Math.round(t.c)}g、脂肪 ${Math.round(t.f)}g、纖維 ${Math.round(t.fib)}g（${eatenL}）。`
    +`\n剩餘額度：熱量 ${L.k} 大卡、蛋白質還差 ${Math.max(0,L.p??0)}g、碳水還能 ${L.c??'-'}g、脂肪還能 ${L.f??'-'}g。`
    +(after?'\n這餐之後還有正餐，這餐用掉剩餘熱量的一半左右就好。':'\n這是今天最後一餐，盡量補齊蛋白質與纖維，熱量不要超過剩餘額度。'))
    +(()=>{const T=svTargets(tg,k),{v}=svDay(d);if(!T)return'';
      const R=mealRec();return`\n今天份數：已吃澱粉${v.s}/${T.day.s}份、豆魚蛋肉${v.d}/${T.day.d}份、蔬菜${v.v}/${T.day.v}份。`+(R?`\n這餐請照這個份數配（先照餐盤規劃，再依今天前面幾餐與前 3 天調整）：澱粉${R.s}份、豆魚蛋肉${R.d}份、蔬菜${R.v}份、油脂最多${R.o}份。${R.notes.join('')}${R.plantFirst?'豆魚蛋肉優先用豆製品。':''}${R.noRed?'這餐不要紅肉。':''}每個方案的份數要接近這個目標，並在 why 寫出各類份數。`:'')})()
    +(!cm&&nxtRules(L,tg).length?`\n特別規則：${nxtRules(L,tg).join('；')}。`:'')
    +(useCourse()?`\n今天已吃的份數：${svLine(d)||'（沒有份數資料）'}${(p=>`\n今天是${ptn(p.type)}：${p.why}。`+(p.type==='V'?'整天無澱粉、只用原型食物，豆魚蛋肉約 8 份、蔬菜 1–2 份、油 1–2 份。':''))(weekPlan().today)}${(()=>{const R=mealRec();return R&&R.pl?`\n這餐用 ${R.pl} 餐盤。`:''})()}`:'')
    +(fs?`\n我常吃的食物（可以優先用，數字以此為準）：${fs}`:'')
    +'\n\n只回傳 JSON：{"tip":"一句話說明這餐的配餐重點","options":[{"title":"例如：超商組合","items":[{"name":"舒肥雞胸","amount":"1包","kcal":120,"protein_g":25,"carb_g":2,"fat_g":2,"fiber_g":0,"starch_sv":0,"protein_sv":3.5,"veg_sv":0,"fat_sv":0,"protein_src":"白肉","protein_fat":"低脂"}],"why":"一句話說明為什麼適合"}]}'
    +'\n給 2～3 個不同方向的選項（例如超商、便當／自助餐、自己煮），每個選項 1～5 樣食物，份量寫具體，數字依台灣食品營養成分資料庫。';
  try{
    const o=parseJson(await ai([{type:'text',text:txt}],'你是台灣的減脂營養師，幫使用者配下一餐。以原型食物為主，選台灣容易買到的（超商、便當店、自助餐、早餐店、麵店、自己煮），份量寫得具體、數字務實。starch_sv／protein_sv／veg_sv 是台灣食物代換表的份數（澱粉 1 份＝碳水 15g、豆魚蛋肉 1 份＝蛋白質 7g、蔬菜 1 份＝100g），protein_src 填 豆／白肉／紅肉／加工肉／蛋／無。'+(useCourse()?COURSE:''),4000,true));
    const opts=(Array.isArray(o.options)?o.options:[]).slice(0,3).map(x=>({title:String(x.title||'建議').slice(0,30),why:x.why?String(x.why).slice(0,80):'',
      parts:(Array.isArray(x.items)?x.items:[]).filter(i=>i&&i.name).slice(0,6).map(i=>({n:String(i.name).slice(0,30),a:String(i.amount||'').slice(0,20),g:null,k:n0(i.kcal),p:n0(i.protein_g),c:n0(i.carb_g),f:n0(i.fat_g),b:n0(i.fiber_g),x:1,...svOf(i)}))})).filter(x=>x.parts.length);
    if(!opts.length)throw Error('AI 沒有給出建議，請再試一次');
    d.nx={at:nowT(),slot,eaten:Math.round(t.kcal),n:d.meals.length,tip:o.tip?String(o.tip).slice(0,100):'',opts};save();render();
  }catch(e){toast('配餐失敗：'+e.message);renderNxt()}
}
document.addEventListener('click',e=>{const b=e.target.closest('[data-nxeat]');if(!b)return;
  const k=today(),d=day(k),o=d.nx?.opts?.[+b.dataset.nxeat];if(!o)return;
  const parts=o.parts.map(q=>({...q})),T=partsTotal(parts),m={id:newId('m'),t:nowT(),ai:{name:o.title,...T,parts,note:'來自下一餐建議',aiK:T.kcal}};
  d.meals.push(m);d.meals.sort(byT);delete d.nx;save();render();mealReport(k,m);
});
// ---------- 趨勢：每日熱量＋蛋白質雙軸、三日滾動平衡 ----------
function drawKP(){
  $('#kpt').textContent=useCourse()?'每日澱粉與豆魚蛋肉份數':'每日熱量與蛋白質';$('#kpn').textContent=useCourse()?(T=>`柱＝澱粉份數（左軸，虛線＝每天 ${T.day.s} 份）；綠線＝豆魚蛋肉份數（右軸，點線＝每天 ${T.day.d} 份）。`)(svTargets(targets())):'柱＝熱量（左軸，虛線＝熱量目標）；綠線＝蛋白質（右軸，點線＝蛋白質目標）。';
  if(useCourse())return drawKPsv();
  const N=14,ks=[...Array(N)].map((_,i)=>addD(today(),i-N+1)),W=340,H=200,L=36,R=34,T=14,B=24,bw=(W-L-R)/N;
  const S=ks.map(k=>{const d=db.days[k];if(!(d?.meals||[]).some(m=>m.ai))return null;const{t}=nutSum([d]);return{k:t.kcal,p:t.p}}),tg=targets(),has=S.filter(Boolean);
  if(!has.length){$('#kpc').innerHTML='';$('#kpsum').textContent='近 14 天還沒有飲食紀錄。';return}
  const km=Math.max(500,Math.ceil(Math.max(tg?.kcal||0,...has.map(x=>x.k))*1.1/500)*500),pm=Math.max(40,Math.ceil(Math.max(tg?.p||0,...has.map(x=>x.p))*1.15/20)*20);
  const yk=v=>T+(H-T-B)*(1-v/km),yp=v=>T+(H-T-B)*(1-v/pm),cx=i=>L+i*bw+bw/2;
  let c=[0,.5,1].map(f=>`<line x1="${L}" x2="${W-R}" y1="${yk(km*f)}" y2="${yk(km*f)}" stroke="var(--ln)"/><text x="${L-4}" y="${yk(km*f)+4}" text-anchor="end" font-size="10" fill="var(--mut)">${kfmt(km*f)}</text><text x="${W-R+4}" y="${yp(pm*f)+4}" font-size="10" fill="var(--ok)">${Math.round(pm*f)}g</text>`).join('');
  S.forEach((v,i)=>{if(v){const y=yk(v.k),ov=tg?.kcal&&v.k>tg.kcal*1.05;c+=`<rect x="${cx(i)-bw*.32}" y="${y}" width="${bw*.64}" height="${Math.max(1,H-B-y)}" rx="2" fill="${ov?'var(--warn)':'var(--ac)'}" opacity=".55"/>`}
    c+=`<text x="${cx(i)}" y="${H-8}" text-anchor="middle" font-size="10" fill="var(--mut)">${+ks[i].slice(8)}</text>`});
  if(tg?.kcal)c+=`<line x1="${L}" x2="${W-R}" y1="${yk(tg.kcal)}" y2="${yk(tg.kcal)}" stroke="var(--ac)" stroke-dasharray="5 4" stroke-width="1.5"/>`;
  if(tg?.p)c+=`<line x1="${L}" x2="${W-R}" y1="${yp(tg.p)}" y2="${yp(tg.p)}" stroke="var(--ok)" stroke-dasharray="2 3" stroke-width="1.5"/>`;
  const pts=S.map((v,i)=>v&&[cx(i),yp(v.p)]).filter(Boolean);
  c+=`<polyline points="${pts.map(p=>p.join(',')).join(' ')}" fill="none" stroke="var(--ok)" stroke-width="2.2" stroke-linejoin="round"/>`+pts.map(([x,y])=>`<circle cx="${x}" cy="${y}" r="3" fill="var(--ok)"/>`).join('');
  $('#kpc').innerHTML=c;
  const ak=Math.round(avg(has.map(x=>x.k))),ap=Math.round(avg(has.map(x=>x.p))),pok=tg?.p?has.filter(x=>x.p>=tg.p*.95).length:0;
  $('#kpsum').innerHTML=`近 14 天有 ${has.length} 天有紀錄：平均熱量 <b>${ak}</b>${tg?.kcal?`（目標 ${tg.kcal}）`:''}、平均蛋白質 <b>${ap}g</b>${tg?.p?`（目標 ${tg.p}g，達標 ${pok} 天）`:''}。`;
}
function renderBal3(){
  if(useCourse())return renderBal3sv();
  const el=$('#bal3'),ks=[3,2,1].map(i=>addD(today(),-i)),R=ks.map(k=>{const d=db.days[k];if(!(d?.meals||[]).some(m=>m.ai))return null;const{t}=nutSum([d]);return{k,t,tg:targets(k)}}).filter(Boolean);
  const md=k=>`${+k.slice(5,7)}/${+k.slice(8)}`;
  if(R.length<2){el.innerHTML=`<p class="mut" style="margin:0">需要前 3 天（${md(ks[0])}–${md(ks[2])}）裡至少 2 天有飲食紀錄。</p>`;return}
  if(!R[0].tg&&!targets()){el.innerHTML=NEEDSET;return}
  const tgOf=r=>r.tg||targets(),ak=avg(R.map(r=>r.t.kcal)),at=avg(R.map(r=>tgOf(r).kcal)),bal=R.reduce((a,r)=>a+tgOf(r).kcal-r.t.kcal,0),
    ap=avg(R.map(r=>r.t.p)),pt=avg(R.map(r=>tgOf(r).p||0)),af=avg(R.map(r=>r.t.f)),ft=avg(R.map(r=>tgOf(r).f||0)),ratio=ak/at;
  const verdict=ratio>1.05?`平均比目標多 ${Math.round(ak-at)} 大卡，接下來幾天稍微收一點。`:ratio<.85?'平均吃得明顯比目標少，小心太餓反而容易暴食，也別低於基礎代謝。':'平均熱量落在目標範圍內，保持這個節奏。';
  el.innerHTML=`<p class="mut" style="margin:0">${md(R[0].k)}–${md(R.at(-1).k)}（${R.length} 天有紀錄，不含今天）</p>`
    +`<div class="b3"><div class="${ratio>1.05?'ov':''}"><span>平均熱量</span><b>${Math.round(ak)}</b><span>目標 ${Math.round(at)}</span></div><div class="${pt&&ap<pt*.9?'ov':''}"><span>平均蛋白質</span><b>${Math.round(ap)}g</b><span>目標 ${Math.round(pt)}g</span></div><div class="${ft&&af>ft*1.05?'ov':''}"><span>平均脂肪</span><b>${Math.round(af)}g</b><span>上限 ${Math.round(ft)}g</span></div></div>`
    +`<p style="margin:4px 2px 0"><b>三日累計${bal>=0?'比目標少吃':'比目標多吃'} ${Math.abs(Math.round(bal))} 大卡</b>　${verdict}</p>`
    +`<p class="mut" style="margin:4px 2px 0;font-size:13px">${R.map(r=>`${md(r.k)} ${Math.round(r.t.kcal)}`).join('・')}</p>`;
}

// ---------- 課程模式（不算熱量）的趨勢 ----------
function svDays(n,from=0){return[...Array(n)].map((_,i)=>addD(today(),-(from+n-1-i)))}
function drawKPsv(){
  const ks=svDays(14),W=340,H=200,L=36,R=34,T=14,B=24,bw=(W-L-R)/14,S=ks.map(k=>{const r=svDay(db.days[k]);return r.n?r.v:null}),has=S.filter(Boolean),tg=svTargets(targets());
  if(!has.length){$('#kpc').innerHTML='';$('#kpsum').textContent='近 14 天還沒有份數紀錄（新辨識的餐點才有份數）。';return}
  const sm=Math.max(6,Math.ceil(Math.max(...has.map(x=>x.s),tg.day.s)*1.15)),dm=Math.max(12,Math.ceil(Math.max(...has.map(x=>x.d),tg.day.d)*1.15));
  const ys=v=>T+(H-T-B)*(1-v/sm),yd=v=>T+(H-T-B)*(1-v/dm),cx=i=>L+i*bw+bw/2;
  let c=[0,.5,1].map(f=>`<line x1="${L}" x2="${W-R}" y1="${ys(sm*f)}" y2="${ys(sm*f)}" stroke="var(--ln)"/><text x="${L-4}" y="${ys(sm*f)+4}" text-anchor="end" font-size="10" fill="var(--mut)">${+(sm*f).toFixed(1)}</text><text x="${W-R+4}" y="${yd(dm*f)+4}" font-size="10" fill="var(--ok)">${+(dm*f).toFixed(1)}</text>`).join('');
  S.forEach((v,i)=>{if(v){const y=ys(v.s),ov=v.s>tg.day.s;c+=`<rect x="${cx(i)-bw*.32}" y="${y}" width="${bw*.64}" height="${Math.max(1,H-B-y)}" rx="2" fill="${ov?'var(--warn)':'var(--ac)'}" opacity=".55"/>`}
    c+=`<text x="${cx(i)}" y="${H-8}" text-anchor="middle" font-size="10" fill="var(--mut)">${+ks[i].slice(8)}</text>`});
  c+=`<line x1="${L}" x2="${W-R}" y1="${ys(tg.day.s)}" y2="${ys(tg.day.s)}" stroke="var(--ac)" stroke-dasharray="5 4" stroke-width="1.5"/><line x1="${L}" x2="${W-R}" y1="${yd(tg.day.d)}" y2="${yd(tg.day.d)}" stroke="var(--ok)" stroke-dasharray="2 3" stroke-width="1.5"/>`;
  const pts=S.map((v,i)=>v&&[cx(i),yd(v.d)]).filter(Boolean);
  c+=`<polyline points="${pts.map(p=>p.join(',')).join(' ')}" fill="none" stroke="var(--ok)" stroke-width="2.2" stroke-linejoin="round"/>`+pts.map(([x,y])=>`<circle cx="${x}" cy="${y}" r="3" fill="var(--ok)"/>`).join('');
  $('#kpc').innerHTML=c;
  const okS=has.filter(x=>x.s<=tg.day.s).length,okD=has.filter(x=>x.d>=tg.day.d-1).length;
  $('#kpsum').innerHTML=`近 14 天有 ${has.length} 天有份數紀錄：澱粉在上限內 <b>${okS}</b> 天、豆魚蛋肉接近目標（≥${tg.day.d-1} 份）<b>${okD}</b> 天。`;
}
function renderBal3sv(){
  const el=$('#bal3'),ks=svDays(3,1),R=ks.map(k=>({k,r:svDay(db.days[k]),d:db.days[k]})).filter(x=>x.r.n),T=svTargets(targets()),md=k=>`${+k.slice(5,7)}/${+k.slice(8)}`;
  if(R.length<2){el.innerHTML=`<p class="mut" style="margin:0">需要前 3 天（${md(ks[0])}–${md(ks[2])}）裡至少 2 天有份數紀錄。</p>`;return}
  const ds=T.meals.晚餐.s,dinOk=(()=>{const L=R.filter(x=>svDay(x.d,'晚餐').n),ok=L.filter(x=>svDay(x.d,'晚餐').v.s<=ds+.25).length;return!L.length?'':(ds===0?`晚餐 P 餐盤（無澱粉）<b>${ok}/${L.length}</b> 天・`:`晚餐澱粉在 ${ds} 份內 <b>${ok}/${L.length}</b> 天・`)})();
  const a=f=>Math.round(avg(R.map(x=>x.r.v[f]))*2)/2,
    wAvg=Math.round(avg(R.map(x=>x.d.water||0))),box=(l,v,t,cap)=>`<div class="${cap?(v>t?'ov':''):(v<t*.8?'ov':'')}"><span>${l}</span><b>${v}</b><span>${cap?'上限':'目標'} ${t}</span></div>`;
  el.innerHTML=`<p class="mut" style="margin:0">${md(R[0].k)}–${md(R.at(-1).k)}（${R.length} 天有紀錄，不含今天）每天平均：</p>`
    +`<div class="b3">${box('澱粉',a('s'),T.day.s,1)}${box('豆魚蛋肉',a('d'),T.day.d,0)}${box('蔬菜',a('v'),T.day.v,0)}</div>`
    +`<p style="margin:4px 2px 0">${dinOk}豆製品平均 ${a('plant')} 份・紅肉加工肉平均 ${Math.round(avg(R.map(x=>x.r.v.red+x.r.v.proc))*2)/2} 份・油脂平均 ${a('o')} 份${wAvg?`・喝水平均 ${wAvg} ml`:''}</p>`;
}
function renderNut7sv(){
  const el=$('#nut7'),R=svDays(7).map(k=>svDay(db.days[k])).filter(x=>x.n),T=svTargets(targets());
  if(!R.length){el.innerHTML='<p class="mut" style="margin:0">近 7 天還沒有份數紀錄。</p>';return}
  const a=f=>Math.round(avg(R.map(x=>x.v[f]))*10)/10;
  el.innerHTML=`<p class="mut" style="margin:0 0 4px">近 7 天有 ${R.length} 天有份數紀錄，平均每天：</p>`+[['s','澱粉',T.day.s,1],['d','豆魚蛋肉',T.day.d,0],['v','蔬菜',T.day.v,0],['o','油脂',T.day.o,1],['fr','水果',T.day.fr??2,1],['mk','乳品',T.day.mk??1.5,1]].map(([f,l,g,cap])=>{const v=a(f),over=cap&&v>g,pct=g?Math.min(100,v/g*100):(v?100:0);
    return`<div class="nr"><div class="nrh"><span>${l}</span><span><b>${v}</b> / ${g} 份</span></div><div class="pbar thin"><i class="${over?'ov':''}" ${aw('n7'+f,pct)}></i></div></div>`}).join('');
  animate(el);
}

// ======================= AI 金鑰：自動記住 =======================
const KEYSTORE='dietcoach_keys';
function keysSave(){try{localStorage.setItem(KEYSTORE,JSON.stringify({gkey:db.p.gkey||'',key:db.p.key||'',gmodel:db.p.gmodel||'',prov:db.p.prov||''}))}catch(e){}}
(()=>{try{const kv=JSON.parse(localStorage.getItem(KEYSTORE)||'{}');['gkey','key','gmodel','prov'].forEach(f=>{if(kv[f]!==undefined)db.p[f]=kv[f]})}catch(e){}})();
function aiUi(){
  const pv=db.p.prov||'gemini',k=pv==='gemini'?db.p.gkey:db.p.key;
  document.querySelectorAll('#provseg button').forEach(b=>b.classList.toggle('on',b.dataset.pv===pv));
  $('#gbox').hidden=pv!=='gemini';$('#cbox').hidden=pv!=='claude';
  $('#aist').textContent=k?`已儲存　••••${k.slice(-4)}`:'尚未設定金鑰';$('#aidot').classList.toggle('on',!!k);
  const u=db.aiUse&&db.aiUse.d===today()?db.aiUse:null,e=db.aiErr;
  $('#aiuse').innerHTML=(u?`今天已使用 AI ${u.n} 次（${Object.entries(u.m).map(([m,n])=>`${esc(m)} ${n} 次`).join('、')}）`:'今天還沒使用 AI')+(gemOut(GEMINI_DEF)?`<br>${GEMINI_DEF} 今天的免費額度已用完，暫時改用 ${GEMINI_FB}`:'')+(e?`<br>上次錯誤（${esc(e.at)}）：${esc(e.msg)}`:'');
}
var keyT=null;
function keyCommit(){clearTimeout(keyT);db.p.gkey=$('#gkey').value.trim();db.p.key=$('#key').value.trim();db.p.gmodel=$('#gmodel').value.trim();db.p.prov=$('#prov').value;keysSave();save();aiUi()}
function keyAuto(){clearTimeout(keyT);keyT=setTimeout(keyCommit,300)}
['gkey','key','gmodel'].forEach(i=>$('#'+i).addEventListener('input',keyAuto));
$('#provseg').onclick=e=>{const b=e.target.closest('button');if(!b)return;$('#prov').value=b.dataset.pv;db.p.prov=b.dataset.pv;keysSave();save();aiUi()};
$('#aitest').onclick=async()=>{keyCommit();toast('測試中…');try{await ai('只回覆 OK','你是連線測試',20);toast('連線成功，金鑰有效')}catch(e){toast('連線失敗：'+e.message)}};
$('#aiclr').onclick=async()=>{if(!await ask('清除金鑰？','清除目前這個 AI 服務的金鑰，之後要重新貼上。','清除',true))return;if((db.p.prov||'gemini')==='gemini'){db.p.gkey='';$('#gkey').value=''}else{db.p.key='';$('#key').value=''}keysSave();save();aiUi();toast('已清除')};
function mdHtml(t){
  const inl=x=>esc(x).replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>').replace(/\*\*/g,'');
  let out='',list=false;const close=()=>{if(list){out+='</ul>';list=false}};
  for(const raw of String(t||'').replace(/\r/g,'').split('\n')){
    const l=raw.replace(/\s+$/,'');if(!l.trim()){close();continue}
    let m;
    if(m=l.match(/^\s*#{1,4}\s+(.*)$/)){close();out+=`<h4 class="mdh">${inl(m[1].replace(/^\*\*|\*\*$/g,''))}</h4>`;continue}
    if(/^\s*([-*_])\1{2,}\s*$/.test(l)){close();out+='<hr>';continue}
    if(m=l.match(/^(\s*)[*\-•]\s+(.*)$/)){if(!list){out+='<ul>';list=true}out+=`<li class="${m[1].length>=2?'nest':''}">${inl(m[2])}</li>`;continue}
    if(m=l.match(/^\s*(\d+)[.)、]\s+(.*)$/)){close();out+=`<div class="mdn"><b>${m[1]}</b><span>${inl(m[2])}</span></div>`;continue}
    close();out+=`<p>${inl(l.trim())}</p>`;
  }
  close();return out;
}
const plain=t=>String(t||'').replace(/[#*>`_]/g,'').replace(/\s+/g,' ').trim();
var lastY=0;addEventListener('scroll',()=>{const y=scrollY,f=$('#fab');if(!f)return;if(y>lastY+8&&y>120)f.classList.add('hide');else if(y<lastY-8)f.classList.remove('hide');lastY=y},{passive:true});

// ======================= 消耗熱量來源 =======================
function restKcal(){const p=db.p;if(+p.rest>0)return Math.round(+p.rest);const w=curWeight(),h=p.ht,a=ageNow();return w&&h&&a?Math.round(10*w+6.25*h-5*a+(p.sx==='m'?5:-161)):0}
function restFor(k){const r=restKcal();if(!r)return 0;if(k!==today())return r;return Math.round(r*Math.max(0,Math.min(1,(Date.now()-new Date(k+'T00:00').getTime())/864e5)))}
function candKcal(d,k){const c={...(d.kcalSrc||{})};if(d.kcalAct!=null&&!d.kcalBas){const r=restFor(k);if(r)c['活動＋估算基礎代謝']=d.kcalAct+r}return c}
function applyKcal(k,d){const c=candKcal(d,k),pr=db.p.ksrc;let n=null;if(pr&&c[pr]!=null)n=pr;else{let mx=-1;for(const[a,v]of Object.entries(c))if(v>mx){mx=v;n=a}}if(n!=null){d.kcalOut=c[n];d.kcalEst=n==='活動＋估算基礎代謝'}return c}
function recalcKcal(){const seen={};Object.entries(db.days).forEach(([k,d])=>{if(d.kcalSrc){Object.keys(applyKcal(k,d)).forEach(a=>seen[a]=(seen[a]||0)+1)}});return seen}
const WKN={walking:'走路',running:'跑步',cycling:'騎單車',biking:'騎單車',swimming:'游泳',hiking:'健行',yoga:'瑜珈',strength_training:'重訓',weightlifting:'重訓',elliptical:'橢圓機',rowing:'划船',dancing:'跳舞',stair_climbing:'爬樓梯',hiit:'HIIT',pilates:'皮拉提斯',other_workout:'其他運動'},wkName=n=>WKN[String(n).toLowerCase()]||n;
function ksrcUi(){
  const el=$('#ksrc');if(!el||document.activeElement===el)return;const seen=db.kSrcSeen||{},cur=db.p.ksrc||'';el.innerHTML='';
  const add=(v,t)=>{const o=document.createElement('option');o.value=v;o.textContent=t;el.appendChild(o)};
  add('','自動（取最高）');Object.entries(seen).forEach(([a,n])=>add(a,`${a}（${n} 天）`));if(cur&&!seen[cur])add(cur,cur);el.value=cur;
  const r=$('#rest');if(r&&document.activeElement!==r){r.value=db.p.rest||'';r.placeholder=`留空＝公式估算 ${restKcal()}`}
}
$('#ksrc').onchange=()=>{db.p.ksrc=$('#ksrc').value;recalcKcal();save();render()};
$('#rest').onchange=()=>{db.p.rest=Math.max(0,+$('#rest').value||0);recalcKcal();save();render()};

// ======================= 固定餐 =======================
const RTS={breakfast:['早餐','08:00'],lunch:['午餐','12:00'],dinner:['晚餐','18:30'],snack:['點心','15:30']},WDN='日一二三四五六';
const hmin=t=>{const[a,b]=String(t||'0:0').split(':');return(+a)*60+(+b||0)};
const rtDays=r=>r.days&&r.days.length<7?r.days.map(d=>'週'+WDN[d]).join('、'):'每天';
function rtMeal(r){const a=r.ai||{},m={id:newId('m'),t:r.t,rid:r.id,ai:{name:r.name,kcal:a.kcal,protein_g:a.protein_g,carb_g:a.carb_g,fat_g:a.fat_g,fiber_g:a.fiber_g,note:'固定餐',...(a.sv?{sv:{...a.sv}}:{}),...(a.parts?{parts:a.parts.map(q=>({...q}))}:{})}};if(r.desc)m.desc=r.desc;if(r.slot==='snack')m.snack=true;if(r.items&&r.items.length)m.items=r.items.map(x=>({...x}));return m}
function addRoutine(id,k=today()){
  const r=(db.routines||[]).find(x=>x.id===id);if(!r)return false;const d=day(k);
  if(d.meals.some(m=>m.rid===id))return false;
  if(d.skip){d.skip=d.skip.filter(x=>x!==id);if(!d.skip.length)delete d.skip}
  d.meals.push(rtMeal(r));d.meals.sort(byT);return true}
function applyRoutines(){
  const L=(db.routines||[]).filter(r=>r.auto);if(!L.length)return;const now=new Date(),tk=today();let n=0;
  for(let i=0;i<3;i++){const k=addD(tk,-i),wd=new Date(k+'T00:00').getDay();
    for(const r of L){
      if(k<(r.since||'')||(r.days&&!r.days.includes(wd)))continue;
      if(i===0&&now<new Date(k+'T'+r.t+':00'))continue;
      const d=db.days[k];
      if(d){if(d.meals.some(m=>m.rid===r.id)||(d.skip||[]).includes(r.id))continue;if(d.meals.some(m=>!m.rid&&Math.abs(hmin(m.t)-hmin(r.t))<=90))continue}
      if(addRoutine(r.id,k))n++}}
  if(n){save();render();toast(`已自動加入 ${n} 筆固定餐`)}
}
function renderRtList(){
  const el=$('#rtlist');if(!el)return;const L=db.routines||[];
  el.innerHTML=L.length?L.map(r=>`<button class="li" style="grid-template-columns:1fr auto" data-rt="${r.id}"><span><b>${esc(r.name)}</b><br><span class="mut">${esc((RTS[r.slot]||[''])[0])} ${esc(r.t)}　${rtDays(r)}${r.auto?'　自動加入':''}</span></span><span style="text-align:right"><b style="font-size:17px">${(useCourse()?r.ai?.sv?.s:r.ai?.kcal)??'-'}</b><br><span class="mut">${useCourse()?'澱粉份':'大卡'}</span></span></button>`).join(''):'<div class="empty"><b>還沒有固定餐</b><span class="mut">在餐點編輯頁按「設為固定餐」，或按下面新增</span></div>';
}
function setFt(v){document.querySelectorAll('#fseg button').forEach(b=>b.classList.toggle('on',b.dataset.ft===v));$('#foodcard').hidden=v!=='food';$('#rtcard').hidden=v!=='rt'}
$('#fseg').onclick=e=>{const b=e.target.closest('button');if(b)setFt(b.dataset.ft)};setFt('food');
var rt={id:null,slot:'breakfast',days:new Set([0,1,2,3,4,5,6]),items:[]};
function openRt(src){
  const r=src||{};rt={src:r.ai&&r.ai.sv?{sv:r.ai.sv,parts:r.ai.parts,kcal:r.ai.kcal}:null,id:r.id||null,slot:r.slot||'breakfast',days:new Set(r.days&&r.days.length?r.days:[0,1,2,3,4,5,6]),items:(r.items||[]).map(x=>({...x}))};
  const a=r.ai||{},f=v=>v==null?'':v;delete $('#rt-t').dataset.touched;
  $('#rtt').textContent=r.id?'編輯固定餐':'新增固定餐';$('#rt-n').value=r.name||'';$('#rt-t').value=r.t||RTS[rt.slot][1];$('#rt-d').value=r.desc||'';$('#rt-auto').checked=r.id?!!r.auto:true;
  [['k','kcal'],['p','protein_g'],['c','carb_g'],['f','fat_g'],['b','fiber_g']].forEach(([x,y])=>$('#rt-'+x).value=f(a[y]));
  $('#rt-del').hidden=!r.id;renderRt();libReset(rLib);openSheet($('#rtd'));
}
function renderRt(){
  document.querySelectorAll('#rt-slot button').forEach(b=>b.classList.toggle('on',b.dataset.sl===rt.slot));
  document.querySelectorAll('#rt-days button').forEach(b=>b.classList.toggle('on',rt.days.has(+b.dataset.wd)));
}
function rtFill(){
  if(!rt.items.length)return;
  const t=itemsTot(rt.items);
  $('#rt-k').value=Math.round(t.k);$('#rt-p').value=Math.round(t.p);$('#rt-c').value=Math.round(t.c);$('#rt-f').value=Math.round(t.f);$('#rt-b').value=Math.round(t.b*10)/10;
  if(!$('#rt-n').value.trim())$('#rt-n').value=rt.items.map(i=>i.name).join('＋').slice(0,20);
}
$('#rtd').addEventListener('click',e=>{
  const sl=e.target.closest('[data-sl]');if(sl){rt.slot=sl.dataset.sl;if(!$('#rt-t').dataset.touched)$('#rt-t').value=RTS[rt.slot][1];renderRt();return}
  const wd=e.target.closest('[data-wd]');if(wd){const v=+wd.dataset.wd;if(rt.days.has(v))rt.days.delete(v);else rt.days.add(v);renderRt();return}
});
$('#rtd').addEventListener('input',e=>{if(e.target.id==='rt-t')e.target.dataset.touched='1'});
const rLib=libMount($('#rt-lib'),()=>rt.items,rtFill);
$('#rt-save').onclick=()=>{
  const name=$('#rt-n').value.trim();if(!name)return toast('請填名稱');
  const nv=id=>{const v=$('#'+id).value;return v===''?null:+v},k=nv('rt-k'),same=rt.src&&(k==null?rt.src.kcal==null:Math.round(k)===Math.round(rt.src.kcal)),lib=!same&&k!=null&&sameK({kcal:k},rt.items)&&itemsSv(rt.items);if(!same&&(k==null||!(k>=0)))return toast('請填熱量');if(!rt.days.size)return toast('至少選一天');
  const old=rt.id&&(db.routines||[]).find(x=>x.id===rt.id);
  const r={id:rt.id||newId('rt'),name,slot:rt.slot,t:$('#rt-t').value||RTS[rt.slot][1],days:rt.days.size===7?null:[...rt.days].sort(),auto:$('#rt-auto').checked,desc:$('#rt-d').value.trim()||undefined,
    items:rt.items.map(itemRec),
    ai:{name,kcal:k==null?null:Math.round(k),protein_g:nv('rt-p'),carb_g:nv('rt-c'),fat_g:nv('rt-f'),fiber_g:nv('rt-b'),...(same?{sv:rt.src.sv,...(rt.src.parts?{parts:rt.src.parts}:{})}:lib||{})},since:old?old.since:today()};
  if(!r.desc)delete r.desc;if(!r.items.length)delete r.items;
  db.routines=db.routines||[];const i=db.routines.findIndex(x=>x.id===r.id);if(i>=0)db.routines[i]=r;else db.routines.push(r);
  closeSheet($('#rtd'));save();applyRoutines();render();toast('已儲存固定餐');
};
$('#rt-del').onclick=()=>{
  const i=db.routines.findIndex(x=>x.id===rt.id);if(i<0)return;const r=db.routines[i];db.routines.splice(i,1);save();closeSheet($('#rtd'));render();
  toast(`已刪除固定餐「${r.name}」（已加入的餐點不受影響）`,{label:'復原',fn:()=>{db.routines.splice(Math.min(i,db.routines.length),0,r);save();render();toast('已復原')}});
};
$('#rt-x').onclick=()=>closeSheet($('#rtd'));$('#rtadd').onclick=()=>openRt();
$('#se-rt').onclick=()=>{const m=curMeal()?.m;if(!m)return;const a=m.ai||{},h=hmin(m.t),slot=isSnack(m)?'snack':h<630?'breakfast':h<930?'lunch':h<1260?'dinner':'snack';closeSheet($('#msd'));showTab('food');setFt('rt');openRt({name:a.name||'',slot,t:m.t,desc:m.desc,ai:a,items:m.items})};
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-rt]');if(b){const r=(db.routines||[]).find(x=>x.id===b.dataset.rt);if(r)openRt(r)}
});
setInterval(applyRoutines,60000);

// ======================= 標記 =======================
const TAGC=['#e4572e','#e0a92c','#2f8a5f','#2d8ab0','#5b5bd6','#b0479a','#8a6a4d','#6a7a71'];
function tagC(t){const d=db.tags||[],i=d.findIndex(x=>x.id===t);return i>=0?TAGC[d[i].c%TAGC.length]:'var(--mut)'}
function tagN(t){return(db.tags||[]).find(x=>x.id===t)?.name||t}
function toggleTag(k,id){const d=day(k);d.tags=d.tags||[];const i=d.tags.indexOf(id);if(i>=0)d.tags.splice(i,1);else d.tags.push(id);if(!d.tags.length)delete d.tags;save();render()}
function tagPills(k,d){return(db.tags||[]).length?`<h3 style="margin:14px 0 8px">標記</h3>${tagChips(k,d,false)}`:''}
document.addEventListener('click',e=>{const b=e.target.closest('[data-tg]');if(b)toggleTag(b.dataset.tgk,b.dataset.tg)});
function tagDots(d){if(!d||!d.tags||!d.tags.length)return'';const ids=d.tags.filter(t=>(db.tags||[]).some(x=>x.id===t));if(!ids.length)return'';
  return ids.slice(0,3).map(t=>`<i style="background:${tagC(t)}"></i>`).join('')+(ids.length>3?`<b class="tgmore">+${ids.length-3}</b>`:'')}
function renderTagMgr(){
  const el=$('#tagmgr');if(!el||document.activeElement?.id==='tgnew')return;const L=db.tags||[],typed=$('#tgnew')?.value||'';
  el.innerHTML=(L.length?L.map(t=>`<div class="row" style="align-items:center;margin:6px 0"><span style="width:16px;height:16px;border-radius:5px;background:${tagC(t.id)};flex:none"></span><span style="flex:1">${esc(t.name)}</span><button class="alt sm" data-tgdel="${t.id}">刪除</button></div>`).join(''):'<p class="mut" style="margin:4px 0">還沒有標記</p>')
    +'<div class="row" style="margin-top:8px"><input id="tgnew" placeholder="新增標記，例如：重訓" style="flex:1;margin:0"><button class="sm" id="tgadd">新增</button></div>';
  $('#tgnew').value=typed;
  $('#tgadd').onclick=()=>{const n=$('#tgnew').value.trim();if(!n)return;if((db.tags||[]).some(t=>t.name===n))return toast('已經有這個標記了');
    db.tags=db.tags||[];db.tags.push({id:newId('tg'),name:n,c:db.tags.length});$('#tgnew').value='';save();render();toast('已新增')};
  el.querySelectorAll('[data-tgdel]').forEach(b=>b.onclick=async()=>{const id=b.dataset.tgdel,n=Object.values(db.days).filter(d=>(d.tags||[]).includes(id)).length;
    if(!await ask(`刪除標記「${tagN(id)}」？`,n?`已經標記過的 ${n} 天會一併移除這個標記。`:'','刪除',true))return;
    db.tags=db.tags.filter(t=>t.id!==id);Object.values(db.days).forEach(d=>{if(d.tags){d.tags=d.tags.filter(t=>t!==id);if(!d.tags.length)delete d.tags}});save();render()});
}

// ======================= 分頁：只畫目前看得到的分頁，切換時有轉場 =======================
const TT={today:'今天',trend:'趨勢',hist:'歷史紀錄',food:'食物庫',set:'設定'},SUB={trend:'體重與熱量走勢',hist:'回顧每一天',food:'常吃的食物',set:'個人化與連線'};
const TABS=['today','trend','hist','food','set'],dirty=new Set(TABS),scrollMem={};let curTab='';
function render(){
  wkMemo=null;
  const d=day(today());if(d.kcalAct!=null&&!d.kcalBas)applyKcal(today(),d);
  TABS.forEach(t=>dirty.add(t));renderTab(curTab);
}
function renderTab(t){
  dirty.delete(t);
  if(t==='today')renderToday();else if(t==='trend'){drawCharts();$('#calcard').hidden=useCourse();drawKP();renderBal3();renderNut7()}else if(t==='hist')renderHist();else if(t==='food'){renderFoods();renderRtList()}else if(t==='set')renderSet();
  loadImgs();
}
function showTab(t,fromNav){
  if(t===curTab){if(fromNav)scrollTo({top:0,behavior:RM.matches?'auto':'smooth'});else if(dirty.has(t))renderTab(t);return}
  const prev=curTab;scrollMem[prev]=scrollY;
  const apply=()=>{
    curTab=t;document.querySelectorAll('.tab').forEach(e=>e.hidden=e.id!=='t-'+t);
    document.querySelectorAll('#nav button').forEach(b=>{const on=b.dataset.tab===t;b.classList.toggle('on',on);b.setAttribute('aria-current',on?'page':'false')});
    $('#ttl').textContent=TT[t];$('#subttl').textContent=t==='today'?dateStr():t==='trend'&&useCourse()?'體重與份數走勢':SUB[t]||'';
    $('#fab').hidden=t!=='today';document.body.classList.toggle('fabon',t==='today');
    if(dirty.has(t))renderTab(t);
    scrollTo(0,fromNav?(scrollMem[t]||0):0);
  };
  if(fromNav&&document.startViewTransition&&!RM.matches){document.documentElement.style.setProperty('--vd',TABS.indexOf(t)>TABS.indexOf(prev)?1:-1);document.startViewTransition(apply)}
  else apply();
}
$('#nav').onclick=e=>{const b=e.target.closest('button');if(b)showTab(b.dataset.tab,true)};
$('#sync').onclick=()=>sync(+$('#sr').value);

// ======================= 趨勢圖 =======================
var wc=null,cc=null,wMore=false;
function wkStart(k){const d=new Date(k+'T00:00');d.setDate(d.getDate()-(d.getDay()+6)%7);return ymd(d)}
function linSlope(p){const mx=avg(p.map(q=>q[0])),my=avg(p.map(q=>q[1]));let a=0,b=0;p.forEach(q=>{a+=(q[0]-mx)*(q[1]-my);b+=(q[0]-mx)**2});return b?a/b:0}
const kfmt=v=>v>=1000?(Math.round(v/100)/10).toString()+'k':String(v);
function drawCharts(){
  document.querySelectorAll('#trs button').forEach(b=>b.classList.toggle('on',b.dataset.n==String(tr)));
  const md=k=>(+k.slice(5,7))+'/'+(+k.slice(8)),N=trN(),ks=[...Array(N)].map((_,i)=>ymd(new Date(Date.now()-(N-1-i)*864e5)));
  const all=Object.keys(db.days).filter(k=>db.days[k].weight).sort(),cur=all.length?db.days[all.at(-1)].weight:null,p0=db.p.w0||(all.length?db.days[all[0]].weight:null),wt=db.p.wt;
  // ===== 目標進度 =====
  let h='';
  if(cur!=null&&p0&&wt){
    const tot=p0-wt,done=p0-cur,pct=tot>0?Math.max(0,Math.min(100,done/tot*100)):0,msg=[];
    h=`<div class="bigrow"><div><span class="mut">目前體重</span><br><span class="pu"><b class="bn">${cur}</b> kg</span></div><div style="text-align:right"><span class="mut">${done>=0?'已經瘦了':'比起點重了'}</span><br><span class="pu"><b class="bn">${Math.abs(done).toFixed(1)}</b> kg</span></div></div>
    <div class="pbar" role="progressbar" aria-valuenow="${Math.round(pct)}" aria-valuemin="0" aria-valuemax="100"><i ${aw('prog',pct)}></i></div>
    <div class="bigrow"><span class="mut">起點 ${p0}</span><span class="mut">${tot>0?`完成 ${Math.round(pct)}%`:''}</span><span class="mut">目標 ${wt}</span></div>`;
    msg.push(cur>wt?`距離目標還差 <b>${(cur-wt).toFixed(1)} 公斤</b>。`:'<b>已經達到目標體重！</b>');
    const rec=all.filter(k=>k>=ymd(new Date(Date.now()-28*864e5)));
    if(cur>wt){
      if(rec.length>=5){const t0=new Date(rec[0]),sl=linSlope(rec.map(k=>[(new Date(k)-t0)/864e5,db.days[k].weight])),wr=-sl*7;
        if(sl<-0.005){msg.push(`最近 4 週平均每週瘦 ${wr.toFixed(2)} 公斤，照這個速度大約 <b>${ymd(new Date(Date.now()+(cur-wt)/-sl*864e5))}</b> 達標（粗估）。`)}
        else msg.push('最近 4 週體重沒有明顯下降。');
        if(db.p.dt&&db.p.dt>today()){const left=(new Date(db.p.dt)-Date.now())/864e5/7,need=(cur-wt)/Math.max(left,.5);
          msg.push(`要在 ${db.p.dt} 前達標，每週需要瘦約 ${need.toFixed(2)} 公斤；`+(wr>=need?'你目前的速度跟得上。':'你目前的速度稍慢，可參考 AI 檢討的建議。'))}
      }else msg.push('最近 4 週的體重紀錄還不夠，累積後會顯示預估達標日。');
    }
    h+=`<p style="margin:10px 0 0">${msg.join('<br>')}</p>`;
  }else h='<p class="mut" style="margin:0">到「設定」填入起始體重與目標體重，並同步體重資料後，這裡會顯示你的進度。</p>';
  $('#prog').innerHTML=h;animate($('#prog'));
  // ===== 體重走勢：每天實測（淡點）＋ 7 天平均（粗線）=====
  const W=340,H=170,L=34,R=14,T=14,B=24,pts=ks.map((k,i)=>[i,db.days[k]?.weight]).filter(p=>p[1]),el=$('#chart');
  if(pts.length<2){el.innerHTML='<text x="10" y="80" font-size="13" fill="var(--mut)">需要至少 2 筆體重資料才會畫出走勢</text>';$('#wsum').textContent='';wc=null}
  else{
    const ma=pts.map(p=>{const w=pts.filter(q=>q[0]<=p[0]&&q[0]>p[0]-7);return[p[0],avg(w.map(q=>q[1]))]}),a=ma[0],z=ma.at(-1),vs=ma.map(p=>p[1]).concat(pts.map(p=>p[1]),wt||[]);
    const mn=Math.min(...vs)-.3,mx_=Math.max(...vs)+.3,stp=(mx_-mn)<=4?1:(mx_-mn)<=10?2:(mx_-mn)<=20?5:10,lo=Math.floor(mn/stp)*stp,hi=Math.ceil(mx_/stp)*stp;
    const x=i=>L+i*(W-L-R)/Math.max(N-1,1),y=v=>H-B-(v-lo)/(hi-lo)*(H-B-T);
    let g=Array.from({length:Math.round((hi-lo)/stp)+1},(_,i)=>lo+i*stp).map(v=>`<line x1="${L}" x2="${W-R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--ln)"/><text x="${L-5}" y="${y(v)+4}" text-anchor="end" font-size="11" fill="var(--mut)">${Math.round(v)}</text>`).join('');
    if(wt)g+=`<line x1="${L}" x2="${W-R}" y1="${y(wt)}" y2="${y(wt)}" stroke="var(--warn)" stroke-width="1.5" stroke-dasharray="5 4"/><text x="${L+4}" y="${y(wt)-5}" font-size="12" fill="var(--warn)" font-weight="600">目標 ${wt}</text>`;
    const pr=N>120?1.6:2.4;g+=pts.map(p=>`<circle cx="${x(p[0]).toFixed(1)}" cy="${y(p[1]).toFixed(1)}" r="${pr}" fill="var(--ac)" opacity=".28"/>`).join('');
    g+=`<path d="${ma.map((p,j)=>(j?'L':'M')+x(p[0]).toFixed(1)+' '+y(p[1]).toFixed(1)).join('')}" fill="none" stroke="var(--ac)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`
      +`<circle cx="${x(a[0])}" cy="${y(a[1])}" r="4.5" fill="var(--ac)"/><text x="${x(a[0])+4}" y="${y(a[1])-9}" font-size="13" font-weight="700" fill="var(--ink)">${a[1].toFixed(1)}</text>`
      +`<circle cx="${x(z[0])}" cy="${y(z[1])}" r="4.5" fill="var(--ac)"/><text x="${x(z[0])-4}" y="${y(z[1])-9}" text-anchor="end" font-size="13" font-weight="700" fill="var(--ink)">${z[1].toFixed(1)}</text>`
      +[[0,'start'],[Math.floor((N-1)/2),'middle'],[N-1,'end']].map(([i,an])=>`<text x="${x(i)}" y="${H-6}" text-anchor="${an}" font-size="11" fill="var(--mut)">${md(ks[i])}</text>`).join('');
    el.innerHTML=g;wc={x,ks,N,L,R,W,pts};
    $('#wsum').innerHTML=`${md(ks[0])} → ${md(ks.at(-1))}：<b>${a[1].toFixed(1)} → ${z[1].toFixed(1)} kg</b>（${chg(z[1]-a[1])}）`;
  }
  $('#wrd').textContent='點圖看當天體重';
  // ===== 每週／每月平均 =====
  const mon=N>100,G={};
  all.filter(k=>k>=ks[0]).forEach(k=>{(G[mon?k.slice(0,7):wkStart(k)]??=[]).push(db.days[k].weight)});
  const rows=Object.entries(G).sort().map(([g,v])=>({g,a:avg(v)}));rows.forEach((r,i)=>r.d=i?r.a-rows[i-1].a:null);
  $('#plt').textContent=mon?'每月平均體重':'每週平均體重';
  if(rows.length){
    const mnv=Math.min(...rows.map(r=>r.a)),mxv=Math.max(...rows.map(r=>r.a)),show=(wMore?rows:rows.slice(-6)).slice().reverse();
    $('#wlist').innerHTML=show.map(r=>`<div class="wr"><span>${mon?r.g:md(r.g)+'–'+md(addD(r.g,6))}</span><span class="wb"><i ${aw('wb'+r.g,rows.length>1?30+70*(r.a-mnv)/Math.max(mxv-mnv,.1):100)}></i></span><b>${r.a.toFixed(1)}</b><span class="${r.d==null?'':r.d<=0?'dn':'up'}">${r.d==null?'':(r.d<=0?'▼ ':'▲ ')+Math.abs(r.d).toFixed(1)}</span></div>`).join('')
      +(rows.length>6?`<button class="alt sm" id="wmore" style="margin-top:8px">${wMore?'只看最近 6 筆':`顯示全部 ${rows.length} 筆`}</button>`:'');
    animate($('#wlist'));
    const b=$('#wmore');if(b)b.onclick=()=>{wMore=!wMore;drawCharts()};
  }else $('#wlist').innerHTML='<p class="mut">還沒有體重資料</p>';
  // ===== 每天吃進與消耗的差 =====
  const k2=[...Array(14)].map((_,i)=>ymd(new Date(Date.now()-(13-i)*864e5))),dd=k2.map(k=>db.days[k]||{}),ins=dd.map(d=>kin(d)),outs=dd.map(d=>d.kcalOut||0);
  const net=ins.map((v,i)=>v&&outs[i]?outs[i]-v:null),vals=net.filter(v=>v!=null);
  const H2=206,T2=32,B2=34,df=vals.some(v=>v<0)?1:.3,ph=H2-T2-B2,upH=ph/(1+df),dnH=ph-upH,y0=T2+upH,top=Math.max(500,Math.ceil(Math.max(0,...vals.map(Math.abs))/250)*250),bw=(W-L-R)/14;
  let c=`<line x1="${L}" x2="${W-R}" y1="${y0}" y2="${y0}" stroke="var(--ink)" stroke-width="1"/><text x="${L-5}" y="${y0+4}" text-anchor="end" font-size="11" fill="var(--mut)">0</text>`
   +`<text x="${L-5}" y="${T2+4}" text-anchor="end" font-size="11" fill="var(--mut)">${kfmt(top)}</text>${df===1?`<text x="${L-5}" y="${H2-B2+4}" text-anchor="end" font-size="11" fill="var(--mut)">-${kfmt(top)}</text>`:''}`
   +`<text x="${L}" y="13" font-size="12" fill="var(--ok)" font-weight="600">▲ 吃得比消耗少（有瘦的機會）</text><text x="${L}" y="${H2-B2+17}" font-size="12" fill="var(--warn)" font-weight="600">▼ 吃得比消耗多</text>`;
  k2.forEach((k,i)=>{const x0=L+i*bw+bw*.15,w=bw*.7,v=net[i];
    if(v==null)c+=`<circle cx="${x0+w/2}" cy="${y0}" r="2.5" fill="var(--mut)" opacity=".5"/>`;
    else{const hh=Math.max(1,Math.min(Math.abs(v)/top*upH,v>=0?upH:dnH));
      c+=`<rect x="${x0}" y="${v>=0?y0-hh:y0}" width="${w}" height="${hh}" rx="2" fill="${v>=0?'var(--ok)':'var(--warn)'}"/><text x="${x0+w/2}" y="${v>=0?y0-hh-3:y0+hh+11}" text-anchor="middle" font-size="${kfmt(Math.round(Math.abs(v))).length>3?8.5:10}" fill="var(--ink)">${kfmt(Math.round(Math.abs(v)))}</text>`}
    c+=`<text x="${x0+w/2}" y="${H2-6}" text-anchor="middle" font-size="10" fill="var(--mut)">${+k.slice(8)}</text>`});
  $('#cal').innerHTML=c;
  const both=vals.length;
  if(both){const m=avg(vals),ai_=avg(k2.map((k,i)=>net[i]!=null?ins[i]:null).filter(v=>v!=null)),ao=avg(k2.map((k,i)=>net[i]!=null?outs[i]:null).filter(v=>v!=null));
    $('#csum').innerHTML=`近 14 天有 ${both} 天有完整紀錄：平均每天吃 ${Math.round(ai_)}、消耗 ${Math.round(ao)} 大卡。<br><b>平均每天${m>=0?'少吃':'多吃'} ${Math.abs(Math.round(m))} 大卡</b>，粗估每週約${m>=0?'瘦':'胖'} ${(Math.abs(m)*7/7700).toFixed(2)} 公斤。`}
  else $('#csum').textContent='記錄飲食並同步消耗熱量後，這裡會顯示你每天吃進與消耗的差距。';
  cc={k2,ins,outs,L,R,W};$('#crd').textContent='點圖看當天熱量';
}
$('#chart').onclick=e=>{if(!wc)return;const r=e.currentTarget.getBoundingClientRect(),vx=(e.clientX-r.left)/r.width*wc.W,i=Math.round((vx-wc.L)/(wc.W-wc.L-wc.R)*(wc.N-1));
  const p=wc.pts.reduce((m,q)=>Math.abs(q[0]-i)<Math.abs(m[0]-i)?q:m);$('#wrd').textContent=`${wc.ks[p[0]]}　量到的體重 ${p[1]} kg`};
$('#cal').onclick=e=>{if(!cc)return;const r=e.currentTarget.getBoundingClientRect(),vx=(e.clientX-r.left)/r.width*cc.W,i=Math.max(0,Math.min(13,Math.floor((vx-cc.L)/((cc.W-cc.L-cc.R)/14))));
  const a=cc.ins[i],o=cc.outs[i];$('#crd').textContent=a&&o?`${cc.k2[i]}　吃 ${a}、消耗 ${o} 大卡 → ${o>=a?'少吃':'多吃'} ${Math.abs(o-a)} 大卡`:`${cc.k2[i]}　缺少${a?'':'飲食'}${!a&&!o?'與':''}${o?'':'消耗'}紀錄`};

// ======================= 提醒（設定改了自動套用） =======================
var remT=null;function remindSoon(){clearTimeout(remT);remT=setTimeout(()=>remind(),800)}
// 提醒預設是勾選的：每支手機第一次開 App 時就排進系統（記在 localStorage，不跟著備份走，換手機會重新排）
function remindInit(){if(isNative()&&!lsGet('dc_reminit')&&!$('#obd').open)remind(true)}
async function remind(first){
  const L=window.Capacitor?.Plugins?.LocalNotifications;bgPush();if(!L)return;
  try{
    let r=await L.checkPermissions();if(r.display!=='granted')r=await L.requestPermissions();
    if(r.display!=='prompt')try{localStorage.setItem('dc_reminit','1')}catch(e){}
    if(r.display!=='granted')return toast('沒有通知權限，提醒不會出現（可到手機設定開啟）');
    try{Promise.resolve(BRP()?.requestPermissions({apis:['notifications']})).catch(()=>{})}catch(e){}
    const m=db.p.rm||readRm(),hm=t=>{const[hour,minute]=String(t||'20:00').split(':').map(Number);return{hour,minute}};
    const n=(id,title,body,on)=>({id,title,body,schedule:{on,allowWhileIdle:true}}),list=[];
    if(m.rd)list.push(n(1,'今日總結時間','稍後會自動產生今日總結，也可以打開 App 查看',hm(m.rdt)));
    if(m.rw)list.push(n(2,'本週檢討時間','稍後會自動產生本週檢討，也可以打開 App 查看',{weekday:+m.rwd,...hm(m.rwt)}));
    if(m.rm)list.push(n(3,'本月檢討時間','稍後會自動產生本月檢討，也記得匯出備份',{day:+m.rmd,...hm(m.rmt)}));
    await L.cancel({notifications:[{id:1},{id:2},{id:3}]}).catch(()=>{});
    if(list.length)await L.schedule({notifications:list});
    if(!first)toast(list.length?'提醒時間已更新':'已關閉所有提醒');else if(list.length)toast('已開啟提醒，時間可在「設定 → 提醒與自動總結」修改');
  }catch(e){toast('設定提醒失敗：'+e.message)}
}
window.Capacitor?.Plugins?.LocalNotifications?.addListener('localNotificationActionPerformed',e=>{showTab('today');autoCheck()});

// ======================= 背景執行（App 沒開時產生總結） =======================
const BR_LABEL='com.dietcoach.app.background';
function BRP(){return window.Capacitor?.Plugins?.BackgroundRunner}
const isNative=()=>!!(window.Capacitor?.isNativePlatform?.()||window.Capacitor?.getPlatform?.()==='android');
var bgTimer=null,bgPulling=null,bgMeta=null;
const donePks=()=>db.rvh.map(r=>r.pk);
function bgState(){
  const rm=db.p.rm||{},p=db.p,days={},prev={};
  for(let i=0;i<100;i++){const k=addD(today(),-i),d=db.days[k];if(has(d))days[k]=dline(k)}
  ['day','week','month'].forEach(k=>{const r=latestRv(k);if(r)prev[k]=r.text});
  return{enabled:rm.aut!==false&&rm.bgr!==false,prov:p.prov||'gemini',gkey:p.gkey||'',ckey:p.key||'',model:p.gmodel||'',tz:new Date().getTimezoneOffset(),
    gout:(()=>{try{return JSON.parse(localStorage.getItem('dc_gemq')||'{}')[GEMINI_DEF]||0}catch(e){return 0}})(),rm:{rd:rm.rd,rdt:rm.rdt,rw:rm.rw,rwd:rm.rwd,rwt:rm.rwt,rm:rm.rm,rmd:rm.rmd,rmt:rm.rmt},head:summaryHead(),instr:instr(),sys:coachSys(),prev,days,
    done:db.rvh.filter(r=>r.date>=addD(today(),-100)).map(r=>r.pk)};
}
function bgPush(){const B=BRP();if(!B)return;clearTimeout(bgTimer);try{Promise.resolve(B.dispatchEvent({label:BR_LABEL,event:'sync',details:{state:bgState()}})).catch(()=>{})}catch(e){}}
function bgSoon(){if(!BRP())return;clearTimeout(bgTimer);bgTimer=setTimeout(bgPush,4000)}
function bgPull(){
  const B=BRP();if(!B)return Promise.resolve();
  bgPulling=(async()=>{
    try{
      const r=await B.dispatchEvent({label:BR_LABEL,event:'pull',details:{}}),list=r?.pending||[],ack=[];
      list.forEach(x=>{if(!rvFind(x.kind,x.date))db.rvh.push({kind:x.kind,date:x.date,text:x.text,pk:x.pk,auto:true,bg:true});ack.push(x.pk)});
      if(list.length){save();render();toast(`背景已產生 ${list.length} 份 AI 總結`);await B.dispatchEvent({label:BR_LABEL,event:'pull',details:{ack}})}
      bgMeta=r?.meta||{};if(bgMeta.gout>Date.now()&&!gemOut(GEMINI_DEF))gemOutSet(GEMINI_DEF,bgMeta.gout-Date.now());   // 背景發現額度用完 → App 這邊也直接用 Flash-Lite
    }catch(e){bgMeta={err:String((e&&e.message)||e)}}
    bgStatus();
  })();return bgPulling;
}
function bgStatus(){
  const el=$('#bgst');if(!el)return;const row=$('#bgr').closest('label');
  if(!BRP()){
    row.hidden=isNative();
    el.textContent=isNative()?'這個版本沒有背景執行功能（打包時背景外掛失敗，自動改用不含背景執行的版本）。打開 App 時仍會自動補產生錯過的總結。':'背景狀態：只有安裝在手機上的 App 才能使用。';return}
  row.hidden=false;const m=bgMeta||{};
  el.textContent='背景狀態：'+(m.err?`讀取失敗（${m.err}）`:m.lastRun?`系統上次叫醒 ${new Date(m.lastRun).toLocaleString()}，當次產生 ${m.lastCount||0} 份${m.lastErr?`；上次錯誤：${m.lastErr}`:''}`:'尚未執行過（App 退到背景後，要等系統叫醒，約 15 分鐘以上才會有紀錄）');
}
if(BRP()){setTimeout(()=>bgPull().then(bgPush),700);if(!db.bgAsked){db.bgAsked=1;try{Promise.resolve(BRP().requestPermissions({apis:['notifications']})).catch(()=>{})}catch(e){}}}

// ======================= 打開 App 時補產生錯過的總結（和背景用同一份 DCJobs.planJobs） =======================
var autoBusy=false,autoFailAt=0;
async function autoCheck(){
  if(bgPulling)await bgPulling;
  const rm=db.p.rm||{};if(!window.DCJobs||autoBusy||rm.aut===false||Date.now()-autoFailAt<30*60e3)return;
  const days={};for(let i=0;i<100;i++){const k=addD(today(),-i);if(has(db.days[k]))days[k]=true}
  const now=new Date(),jobs=DCJobs.planJobs({rm,days},ymd(now)+'T'+now.toTimeString().slice(0,5),donePks());
  if(!jobs.length)return;
  autoBusy=true;
  try{
    await syncIfStale();if(sync.p)await sync.p;   // 總結要用最新的步數、體重
    for(const[kind,end]of jobs.slice(0,8)){if(!await review(kind,end,true)){autoFailAt=Date.now();break}}
  }finally{autoBusy=false}
}
setInterval(()=>{if(!document.hidden)autoCheck()},60000);setTimeout(autoCheck,2500);

// ======================= Android 返回鍵 =======================
// 有視窗開著 → 關視窗；不在「今天」→ 回「今天」；都沒有 → 把 App 退到背景（不是直接結束）
{const AppP=window.Capacitor?.Plugins?.App;
 if(AppP)try{AppP.addListener('backButton',()=>{const d=topSheet();if(d){dismissSheet(d);return}if(curTab!=='today'){showTab('today',true);return}Promise.resolve().then(()=>AppP.minimizeApp()).catch(()=>AppP.exitApp())})}catch(e){}}

// ======================= 第一次使用的設定引導 =======================
let ob=0;
const OBN=3;
function obSel(id,opts,val){return`<select id="${id}">${opts.map(([v,t])=>`<option value="${v}"${String(v)===String(val)?' selected':''}>${t}</option>`).join('')}</select>`}
function obRender(){
  const p=db.p;$('#obdots').innerHTML=[...Array(OBN)].map((_,i)=>`<i class="${i===ob?'on':''}"></i>`).join('');
  $('#obnext').textContent=ob===OBN-1?'完成':'下一步';$('#obskip').textContent=ob===0?'略過':'上一步';
  const c=$('#obc');
  if(ob===0){const pv=p.prov||'gemini';
    c.innerHTML=`<div class="sh-t">歡迎使用減重教練</div><p class="mut" style="margin-top:0">花一分鐘完成 3 個設定。<br><b style="color:var(--ink)">第 1 步：AI 連線</b>（辨識餐點照片、產生每日總結）</p>
    <div class="seg" id="obpv" style="margin-bottom:10px"><button data-pv="gemini" class="${pv==='gemini'?'on':''}">Gemini（免費額度）</button><button data-pv="claude" class="${pv==='claude'?'on':''}">Claude</button></div>
    <label><span id="obkl">${pv==='gemini'?'Gemini':'Claude'} API Key</span><input id="obkey" type="password" autocomplete="off" placeholder="貼上金鑰，之後可在設定修改" value="${esc(pv==='gemini'?p.gkey||'':p.key||'')}"></label>
    <p class="mut" style="margin:0">Gemini 金鑰可到 aistudio.google.com 免費申請。金鑰只存在這支手機上。</p>`;
    $('#obpv').onclick=e=>{const b=e.target.closest('button');if(!b)return;obSave();db.p.prov=b.dataset.pv;obRender()};
  }else if(ob===1){const[b1]=(p.bd||'').split('-');
    c.innerHTML=`<div class="sh-t">第 2 步：基本資料</div><p class="mut" style="margin-top:0">${useCourse()?'用來追蹤體重進度；每餐份數照營養師設定（之後可在設定修改）。':'用來計算每天該吃多少熱量與營養素。'}</p>
    <div class="tm"><label>目前體重 (kg)<input id="obw0" type="number" step="0.1" inputmode="decimal" value="${p.w0??''}"></label><label>目標體重 (kg)<input id="obwt" type="number" step="0.1" inputmode="decimal" value="${p.wt??''}"></label></div>
    <div class="tm"><label>身高 (cm)<input id="obht" type="number" inputmode="decimal" value="${p.ht??''}"></label><label>性別${obSel('obsx',[['f','女'],['m','男']],p.sx||'f')}</label></div>
    <label>生日<input id="obbd" type="date" max="${today()}" value="${b1?p.bd:''}"></label>
    <label>平常活動量${obSel('obact',[['1.2','久坐（幾乎不運動）'],['1.375','輕度（每週運動 1–3 天）'],['1.55','中度（每週運動 3–5 天）'],['1.725','高度（每週運動 6–7 天）']],p.act||'1.375')}</label>`;
  }else{
    const tg=targets();
    c.innerHTML=`<div class="sh-t">第 3 步：連接 Health Connect</div><p class="mut" style="margin-top:0">自動讀取步數、體重、消耗熱量、睡眠、心率等數據，不用手動輸入。系統會跳出授權畫面，請允許需要的項目。</p>
    ${useCourse()?(T=>`<div class="callout">目前照營養師設定的份數：每天澱粉 <b>${T.day.s}</b>、豆魚蛋肉 <b>${T.day.d}</b>、蔬菜 <b>${T.day.v}</b> 份。可在「設定 → 每餐份數與課程」修改。</div>`)(svTargets(tg)):tg&&tg.kcal?`<div class="callout">依你的資料，每天建議吃 <b>${tg.kcal} 大卡</b>，蛋白質 ${tg.p}g。之後可在「設定 → 每日營養目標」調整。</div>`:''}
    <button class="alt" id="obhc" style="width:100%;margin-top:6px">${db.lastSync?'已連接，再同步一次':'連接並同步'}</button>
    <p class="mut" style="margin:8px 0 0">${isNative()?'也可以之後再按右上角的同步按鈕。':'這一步只能在手機 App 裡做，可以先略過。'}</p>`;
    $('#obhc').onclick=async()=>{await sync(30);obRender()};
  }
}
function obSave(){
  const p=db.p,v=id=>$('#'+id)?.value;
  if(ob===0&&$('#obkey')){const k=v('obkey').trim();if((p.prov||'gemini')==='gemini')p.gkey=k;else p.key=k;keysSave()}
  if(ob===1&&$('#obw0')){const nn=id=>v(id)===''?null:+v(id);Object.assign(p,{w0:nn('obw0'),wt:nn('obwt'),ht:nn('obht'),sx:v('obsx'),act:v('obact')});if(v('obbd'))p.bd=v('obbd')}
  save();
}
function obFinish(){obSave();db.obDone=1;save();closeSheet($('#obd'));render();toast('設定完成！點右下角的相機拍下第一餐');setTimeout(remindInit,4000)}
function openOb(){ob=0;obRender();openSheet($('#obd'))}
$('#obnext').onclick=()=>{obSave();if(ob<OBN-1){ob++;obRender()}else obFinish()};
$('#obskip').onclick=()=>{obSave();if(ob>0){ob--;obRender()}else{db.obDone=1;save();closeSheet($('#obd'));render();setTimeout(remindInit,1500)}};
$('#obd')._onDismiss=()=>{obSave();db.obDone=1;save();render();setTimeout(remindInit,1500)};
$('#obagain').onclick=openOb;

// ======================= 線上更新（不用重裝 APK） =======================
// 每次開啟在背景比對 GitHub main 分支最新的 www；不同就整包下載存進 IndexedDB（dc_ota），提示「立即套用」。
// 開機程式（index.html 最後那段）負責套用，以及失敗自動退回／換裝新 APK 時丟掉舊的線上版。
const lsGet=k=>{try{return localStorage.getItem(k)}catch(e){return null}};
const OTA_REPO='cxzzsf0896753245657-hue/diet-coach-two';
const OTA_FILES=['index.html','app.js','runners/background.js','data-tw-foods.js'];
function otaHash(F){let t='';for(const f of OTA_FILES)t+=f+'\n'+(F[f]||'').replace(/var APK_VER="[^"]*"/,'')+'\n';let x=5381;for(let i=0;i<t.length;i++)x=(x*33+t.charCodeAt(i))|0;return t.length+':'+(x>>>0)}
const otaVer=h=>(/版本 ([^<（]+)/.exec(h)||[])[1]?.trim()||'';
async function otaRunKey(){   // 目前正在跑的版本指紋
  if(window.__OTA)return window.__OTA.key;
  if(!otaRunKey.v){const T=await Promise.all(OTA_FILES.map(f=>fetch(f,{cache:'no-store'}).then(r=>r.text())));otaRunKey.v=otaHash(Object.fromEntries(OTA_FILES.map((f,i)=>[f,T[i]])))}
  return otaRunKey.v;
}
function otaBar(ver){
  let b=$('#otabar');if(!b){b=document.createElement('div');b.id='otabar';b.setAttribute('role','status');document.body.appendChild(b)}
  b.innerHTML=`<span>新版${ver?'（'+esc(ver)+'）':''}已下載完成</span><button id="otago">立即套用</button><button class="x" id="otalater" aria-label="稍後">稍後</button>`;
  $('#otago').onclick=async()=>{$('#otago').disabled=true;try{await flush(true)}catch(e){}location.reload()};
  $('#otalater').onclick=()=>b.remove();
}
async function otaCheck(manual){
  if(!isNative()){if(manual)toast('網頁版每次開啟就是最新版');return}
  if(otaCheck.busy)return;otaCheck.busy=1;if(manual)toast('檢查更新中…');
  try{
    // 先問 GitHub 最新一次 commit，再用這個 commit 的固定網址抓檔案：每個檔案保證來自同一版，不會一半新一半舊
    const sr=await fetch(`https://api.github.com/repos/${OTA_REPO}/commits/main`,{cache:'no-store',headers:{Accept:'application/vnd.github.sha'}});
    if(!sr.ok)throw Error('GitHub '+sr.status);const sha=(await sr.text()).trim();if(!/^[0-9a-f]{40}$/.test(sha))throw Error('版本代碼不正確');
    const T=await Promise.all(OTA_FILES.map(f=>fetch(`https://raw.githubusercontent.com/${OTA_REPO}/${sha}/www/${f}`,{cache:'no-store'}).then(r=>{if(!r.ok)throw Error(f+' '+r.status);return r.text()})));
    const F=Object.fromEntries(OTA_FILES.map((f,i)=>[f,T[i]]));
    // 內容要完整才存：畫面要有結尾和必要區塊，程式要能完整解析（只檢查語法、不執行）
    const h=F['index.html'];if(h.indexOf('</html>')<0||h.indexOf('id="fatal"')<0||h.indexOf('<style>')<0)throw Error('下載的畫面不完整');
    for(const f of OTA_FILES.slice(1))try{new Function(F[f])}catch(e){throw Error(f+' 不完整')}
    const key=otaHash(F),ver=otaVer(h);
    if(key===await otaRunKey()){if(manual)toast('已經是最新版');return}
    if(key!==lsGet('ota_key')){
      const o=await new Promise((ok,no)=>{const q=indexedDB.open('dc_ota',1);q.onupgradeneeded=()=>q.result.createObjectStore('f');q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error)});
      await new Promise((ok,no)=>{const t=o.transaction('f','readwrite');t.objectStore('f').put({key,sha,ver,at:new Date().toISOString(),files:F},'pkg');t.oncomplete=ok;t.onerror=()=>no(t.error)});
      localStorage.setItem('ota_key',key);localStorage.setItem('ota_apk',window.__apkVer||'dev');localStorage.removeItem('ota_try');
    }
    otaBar(ver);
  }catch(e){if(manual)toast('檢查更新失敗，請確認網路（'+e.message+'）')}
  finally{otaCheck.busy=0}
}
function otaInfo(){const O=window.__OTA;$('#otainfo').textContent=O?`線上更新（${O.at.slice(0,10)} 下載，${O.sha.slice(0,7)}）`:`App 內建版本（${window.__apkVer||'dev'}）`}
$('#otachk').onclick=()=>otaCheck(true);
otaInfo();
// 新版正常開啟 4 秒後，才算套用成功（清掉 ota_try）；同時在背景檢查更新
setTimeout(()=>{try{localStorage.removeItem('ota_try')}catch(e){}otaCheck()},4000);

// ======================= 啟動 =======================
// 換日或回到前景時重畫：App 常常一直留在背景，不重畫的話隔天打開還是前一天的內容
let shownDay=today();
function dayTick(back){if(shownDay===today()&&!(back&&curTab==='today'))return;shownDay=today();if(curTab==='today')$('#subttl').textContent=dateStr();render()}
setInterval(()=>{if(!document.hidden)dayTick()},60000);
// App 退到背景／回到前景：全部集中在這裡，順序固定
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){flush();toastCommit();bgPush();return}
  if(lastPruneDay!==today())normalizeDb();
  dayTick(true);applyRoutines();
  syncIfStale();
  bgPull().then(bgPush);   // 先開始拉背景產生的總結（bgPulling），autoCheck 會等它拉完，避免重複產生
  autoCheck();
});
render();showTab('today');
if(upgraded)save();
normalizeDb();finishMigrate();backfillSv();applyRoutines();
if(window.Capacitor?.Plugins?.Health&&db.lastSync)sync(30,true);
setTimeout(remindInit,6000);
if(!db.obDone&&!db.p.gkey&&!db.p.key&&!targets())setTimeout(openOb,400);
if(noSave)ask('資料讀取失敗','手機裡的紀錄這次沒有完整讀出來。為了不蓋掉原本的資料，現在記錄的內容不會儲存。請先完全關閉 App 再重開；如果還是一樣，請告訴維護的人。（'+window.__loadErr+'）','知道了');
window.__appReady=true;
