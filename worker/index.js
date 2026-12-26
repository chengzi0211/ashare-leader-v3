const THS_API = "https://fuyao.aicubes.cn";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store"
  }});
}
function shanghaiParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone:"Asia/Shanghai",
    year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",
    second:"2-digit",hourCycle:"h23" }).formatToParts(date);
  return Object.fromEntries(parts.map(p => [p.type,p.value]));
}
function ymd(p) { return p.year+p.month+p.day; }
function shanghaiMidnightMs(s) {
  return Date.UTC(Number(s.slice(0,4)),Number(s.slice(4,6))-1,Number(s.slice(6,8)))-8*3600000;
}
async function thsGet(env,path,params={}) {
  if (!env.THS_API_KEY) throw new Error("尚未配置 THS_API_KEY");
  const url = new URL(path,THS_API);
  for (const [k,v] of Object.entries(params)) if (v!==undefined && v!==null && v!=="") url.searchParams.set(k,String(v));
  const r = await fetch(url,{headers:{"X-api-key":env.THS_API_KEY,"accept":"application/json"}});
  if (r.status===401 || r.status===403) throw new Error("同花顺 API Key 无效或当前账号没有该数据权限");
  if (r.status===429) throw new Error("同花顺接口触发频率或日额度限制");
  if (!r.ok) throw new Error("同花顺接口请求失败："+r.status);
  const p=await r.json();
  if (p.code!==0) throw new Error("同花顺接口返回错误："+(p.message||p.code));
  if (!p.data || typeof p.data!=="object") throw new Error("同花顺返回数据结构异常");
  return p.data;
}
async function getPreviousTradingDay(env,today) {
  const start=new Date(Date.UTC(Number(today.slice(0,4)),Number(today.slice(4,6))-1,Number(today.slice(6,8))-20)).toISOString().slice(0,10).replaceAll("-","");
  const cal=await thsGet(env,"/api/a-share/calendar/trading-days",{start_date:start,end_date:today});
  const dates=(Array.isArray(cal.item)?cal.item:[]).map(x=>String(x.date||"")).filter(Boolean).sort();
  if (!dates.includes(today)) throw new Error("今日不是A股交易日，或交易日历数据不可用");
  const prev=dates.filter(x=>x<today).at(-1);
  if (!prev) throw new Error("交易日历中没有上一交易日");
  return prev;
}
async function getPreviousLimitUpPool(env,date) {
  const params={date_ms:shanghaiMidnightMs(date),page:1,size:200,sort_field:"continue_day_cnt",sort_dir:"asc"};
  const first=await thsGet(env,"/api/a-share/special-data/limit-up-pool",params);
  const pages=Number(first.pagination?.pages||1);
  if(!Number.isInteger(pages) || pages<1 || pages>10) throw new Error("涨停池分页数量异常或超过安全上限，严格模式停止推荐");
  const all=Array.isArray(first.item)?[...first.item]:[];
  for(let page=2;page<=pages;page++){
    const next=await thsGet(env,"/api/a-share/special-data/limit-up-pool",{...params,page});
    if(Array.isArray(next.item)) all.push(...next.item);
  }
  if(!all.length) throw new Error("上一交易日涨停池为空，不能生成接力候选");
  return all.filter(x=>x.thscode && x.is_st===false && x.is_new===false && typeof x.open_times==="number" && x.open_times===0);
}
async function getAuctionSnapshots(env,symbols) {
  const result=[];
  for(let i=0;i<symbols.length;i+=100){
    const data=await thsGet(env,"/api/a-share/auction/snapshot",{thscodes:symbols.slice(i,i+100).join(","),stage:"final"});
    // 只接受文档示例 final/ready 或用户此前实测 closed/final 两组状态。
    const documentedFinal = data.auction_phase==="final" && data.data_status==="ready";
    const observedFinal = data.auction_phase==="closed" && data.data_status==="final";
    if(!documentedFinal && !observedFinal)
      throw new Error("集合竞价状态不属于已确认终态组合，严格模式停止推荐");
    if(!Array.isArray(data.item)) throw new Error("集合竞价明细格式异常");
    result.push(...data.item);
  }
  return result;
}
function strategyFor(streak) {
  if(streak===1) return {key:"one_to_two",label:"一进二"};
  if(streak===2) return {key:"two_to_three",label:"二进三"};
  if(streak>=3) return {key:"high_board",label:"高位接力"};
  return null;
}
async function scan(env) {
  const now=shanghaiParts(), hh=Number(now.hour), mm=Number(now.minute);
  if(hh!==9 || mm<25 || mm>29) throw new Error("严格模式仅允许北京时间09:25至09:29运行，错过集合竞价窗口不追补推荐");
  const today=ymd(now), previous=await getPreviousTradingDay(env,today);
  const pool=await getPreviousLimitUpPool(env,previous);
  const eligible=pool.map(x=>({...x,_streak:Number(x.continue_day_cnt)}))
    .filter(x=>Number.isFinite(x._streak) && x._streak>=1 && strategyFor(x._streak));
  const brokenBoard={enabled:false,reason:"当前已验证的接口只提供涨停池，无法可靠识别断板股及其反包形态；数据源验证前不启用，避免误报。"};
  if(!eligible.length) return {trade_date:today,previous_trade_date:previous,generated_at:now,
    status:"无合格标的，空仓",count:0,candidates:[],strategy_summary:{one_to_two:0,two_to_three:0,high_board:0,broken_rebound:0},
    disabled_strategies:{broken_rebound:brokenBoard},note:"上一交易日没有符合条件的接力候选。"};
  const symbols=[...new Set(eligible.map(x=>x.thscode))];
  const auction=await getAuctionSnapshots(env,symbols);
  if(!auction.length) throw new Error("今日集合竞价数据为空或接口权限不足");
  const byCode=new Map(auction.map(x=>[x.thscode,x]));
  const missing=symbols.filter(code=>!byCode.has(code));
  if(missing.length) throw new Error("集合竞价缺少"+missing.length+"只候选股票的数据，严格模式停止整批推荐");
  const candidates=[];
  for(const prev of eligible){
    const a=byCode.get(prev.thscode); if(!a) continue;
    const price=Number(a.auction_price), preClose=Number(a.pre_close_price);
    const amount=Number(a.auction_amount), premium=Number(a.auction_pct);
    if(!Number.isFinite(price)||price<=0||!Number.isFinite(preClose)||preClose<=0||
       !Number.isFinite(amount)||amount<=0||!Number.isFinite(premium)) continue;
    // 暂沿用已写入 V3.1 的竞价涨幅基础过滤区间；策略差异化阈值须经历史回测后再启用。
    if(premium<0.5 || premium>4.0) continue;
    const stop=Math.floor(price*0.97*100)/100;
    const risk=Math.round((price-stop)*100)/100;
    if(risk<=0) continue;
    const riskShares=Math.floor(500/risk/100)*100;
    const capitalShares=Math.floor(100000/price/100)*100;
    const maxShares=Math.min(riskShares,capitalShares);
    const minimumLot=prev.thscode.startsWith("688")?200:100;
    const shares=Math.floor(maxShares/100)*100;
    if(shares<minimumLot) continue;
    const strat=strategyFor(prev._streak);
    candidates.push({code:prev.thscode,name:a.name||prev.name||"",strategy:strat.label,
      strategy_key:strat.key,streak_days:prev._streak,auction_price:Math.round(price*100)/100,
      premium_pct:Math.round(premium*100)/100,auction_amount:amount,
      stop_price:stop,shares,estimated_loss:Math.round(risk*shares*100)/100,
      estimated_cost:Math.round(price*shares*100)/100});
  }
  // 跨策略统一排序；同分时优先竞价成交额更高者。不是收益预测。
  candidates.sort((a,b)=>b.premium_pct-a.premium_pct || b.auction_amount-a.auction_amount);
  const chosen=candidates.slice(0,3);
  const summary={one_to_two:0,two_to_three:0,high_board:0,broken_rebound:0};
  for(const c of chosen) summary[c.strategy_key]++;
  return {trade_date:today,previous_trade_date:previous,generated_at:now,data_source:"同花顺金融数据 API",
    strategy:"一进二 / 二进三 / 高位接力统一候选池；断板反包暂未启用",
    sort_rule:"先按竞价涨幅降序，再按竞价成交额降序；该顺序不是预测收益评分",
    status:chosen.length?"有待人工复核候选":"无合格标的，空仓",count:chosen.length,candidates:chosen,
    strategy_summary:summary,disabled_strategies:{broken_rebound:brokenBoard},
    note:"四策略总计最多3只。当前仅对已验证数据可覆盖的前三类做初筛，暂沿用竞价涨幅0.5%至4.0%基础过滤，尚未完成分策略历史回测。风险股数按3%参考止损和500元预算估算；跳空、滑点、费用及流动性可能导致实际亏损超过500元，候选不是买入指令。"};
}
export default {async fetch(request,env){
  const u=new URL(request.url);
  if(u.pathname==="/api/health"&&request.method==="GET") return json({ok:true,provider:"同花顺金融数据 API",api_key_configured:Boolean(env.THS_API_KEY),version:"4.0"});
  if(u.pathname==="/api/scan"&&request.method==="POST"){
    try{return json(await scan(env));}
    catch(e){return json({status:"严格模式：不推荐",count:0,candidates:[],error:String(e.message||e),
      note:"数据缺失、权限不足、接口异常或竞价未就绪时不使用模拟数据，直接空仓。"});}
  }
  return env.ASSETS.fetch(request);
}};
