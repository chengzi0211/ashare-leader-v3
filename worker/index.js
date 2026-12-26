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
  const pg=first.pagination;
  if(!pg || !Number.isInteger(pg.pages) || !Number.isInteger(pg.total) ||
     !Number.isInteger(pg.page) || !Number.isInteger(pg.size) ||
     pg.page!==1 || pg.size!==200 || pg.pages<0 || pg.pages>10 || pg.total<0)
    throw new Error("涨停池分页元数据缺失或异常，严格模式停止推荐");
  if(!Array.isArray(first.item)) throw new Error("涨停池明细格式异常，严格模式停止推荐");
  if(pg.total===0) {
    if(first.item.length!==0 || pg.pages>1) throw new Error("涨停池空数据与分页元数据不一致");
    return [];
  }
  if(pg.pages<1 || first.item.length>200) throw new Error("涨停池分页数量异常，严格模式停止推荐");
  const all=[...first.item];
  for(let page=2;page<=pg.pages;page++){
    const next=await thsGet(env,"/api/a-share/special-data/limit-up-pool",{...params,page});
    const np=next.pagination;
    if(!np || np.page!==page || np.pages!==pg.pages || np.total!==pg.total ||
       !Array.isArray(next.item) || next.item.length>200)
      throw new Error("涨停池分页不连续或元数据不一致，严格模式停止推荐");
    all.push(...next.item);
  }
  if(all.length!==pg.total) throw new Error("涨停池实际记录数与分页总数不一致，严格模式停止推荐");
  const codes=all.map(x=>x?.thscode).filter(Boolean);
  if(codes.length!==all.length || new Set(codes).size!==codes.length)
    throw new Error("涨停池存在缺失或重复股票代码，严格模式停止推荐");
  return all;
}
async function getAuctionSnapshots(env,symbols,tradeDate) {
  const result=[];
  for(let i=0;i<symbols.length;i+=100){
    const batch=symbols.slice(i,i+100);
    const data=await thsGet(env,"/api/a-share/auction/snapshot",{thscodes:batch.join(","),stage:"final"});
    // 只接受文档终态；兼容此前实测的 closed/final 组合。
    const documentedFinal = data.auction_phase==="final" && data.data_status==="ready";
    const observedFinal = data.auction_phase==="closed" && data.data_status==="final";
    if(!documentedFinal && !observedFinal)
      throw new Error("集合竞价状态不属于已确认终态组合，严格模式停止推荐");
    if(!Number.isFinite(data.timestamp) || data.timestamp<=0)
      throw new Error("集合竞价缺少有效数据时间戳，严格模式停止推荐");
    const ageMs=Date.now()-data.timestamp;
    if(ageMs < -60000 || ageMs > 6*60*1000)
      throw new Error("集合竞价数据时间戳超出允许的新鲜度范围，严格模式停止推荐");
    if(ymd(shanghaiParts(new Date(data.timestamp)))!==tradeDate)
      throw new Error("集合竞价数据不属于今日交易日，严格模式停止推荐");
    if(!Array.isArray(data.item) || !Number.isInteger(data.total) || data.total!==data.item.length)
      throw new Error("集合竞价明细数量与total不一致，严格模式停止推荐");
    const returned=data.item.map(x=>x?.thscode);
    if(returned.some(x=>!x) || new Set(returned).size!==returned.length ||
       batch.some(code=>!returned.includes(code)) || returned.some(code=>!batch.includes(code)))
      throw new Error("集合竞价返回代码与请求清单不一致，严格模式停止推荐");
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
  const eligible=[], rejected=[];
  for(const x of pool){
    const code=x.thscode||"", name=x.name||"";
    let reason="";
    if(x.is_st!==false) reason="ST标记为真或字段缺失";
    else if(x.is_new!==false) reason="新股标记为真或字段缺失";
    else if(typeof x.open_times!=="number") reason="开板次数字段缺失或类型异常";
    else if(x.open_times!==0) reason="上一交易日曾开板";
    if(reason){rejected.push({code,name,strategy:"未分类",reason});continue;}
    const streak=x.continue_day_cnt;
    const strat=Number.isInteger(streak)&&streak>=1?strategyFor(streak):null;
    if(!strat){rejected.push({code,name,strategy:"未分类",reason:"连板天数字段缺失、异常或不属于三类策略"});continue;}
    eligible.push({...x,_streak:streak});
  }
  if(!eligible.length) return {trade_date:today,previous_trade_date:previous,generated_at:now,
    status:"无合格标的，空仓",count:0,candidates:[],strategy_summary:{one_to_two:0,two_to_three:0,high_board:0},
    rejected_count:rejected.length,rejected:rejected.slice(0,30),note:"上一交易日涨停池经非ST、非新股、未开板及连板天数核验后，没有符合条件的接力候选。"};
  const symbols=[...new Set(eligible.map(x=>x.thscode))];
  const auction=await getAuctionSnapshots(env,symbols,today);
  if(!auction.length) throw new Error("今日集合竞价数据为空或接口权限不足");
  const byCode=new Map(auction.map(x=>[x.thscode,x]));
  const missing=symbols.filter(code=>!byCode.has(code));
  if(missing.length) throw new Error("集合竞价缺少"+missing.length+"只候选股票的数据，严格模式停止整批推荐");
  const candidates=[];
  for(const prev of eligible){
    const a=byCode.get(prev.thscode);
    if(!a){rejected.push({code:prev.thscode,name:prev.name||"",strategy:strategyFor(prev._streak).label,reason:"集合竞价快照缺失"});continue;}
    const price=Number(a.auction_price), preClose=Number(a.pre_close_price);
    const amount=Number(a.auction_amount), premium=Number(a.auction_pct);
    if(!Number.isFinite(price)||price<=0||!Number.isFinite(preClose)||preClose<=0||
       !Number.isFinite(amount)||amount<=0||!Number.isFinite(premium)){
      rejected.push({code:prev.thscode,name:a.name||prev.name||"",strategy:strategyFor(prev._streak).label,reason:"竞价价、昨收价、竞价成交额或竞价涨幅字段无效"});continue;
    }
    // 暂沿用已写入 V3.1 的竞价涨幅基础过滤区间；策略差异化阈值须经历史回测后再启用。
    if(premium<0.5 || premium>4.0){
      rejected.push({code:prev.thscode,name:a.name||prev.name||"",strategy:strategyFor(prev._streak).label,reason:"竞价涨幅不在0.5%—4.0%区间"});continue;
    }
    const stop=Math.floor(price*0.97*100)/100;
    const risk=Math.round((price-stop)*100)/100;
    if(risk<=0){rejected.push({code:prev.thscode,name:a.name||prev.name||"",strategy:strategyFor(prev._streak).label,reason:"参考止损价与竞价价差不足"});continue;}
    const riskShares=Math.floor(500/risk/100)*100;
    const capitalShares=Math.floor(100000/price/100)*100;
    const maxShares=Math.min(riskShares,capitalShares);
    const minimumLot=prev.thscode.startsWith("688")?200:100;
    const shares=Math.floor(maxShares/minimumLot)*minimumLot;
    if(shares<minimumLot){rejected.push({code:prev.thscode,name:a.name||prev.name||"",strategy:strategyFor(prev._streak).label,reason:"按500元风险预算及10万元资金上限测算，不足最小申报单位"});continue;}
    const strat=strategyFor(prev._streak);
    candidates.push({code:prev.thscode,name:a.name||prev.name||"",strategy:strat.label,
      strategy_key:strat.key,streak_days:prev._streak,auction_price:Math.round(price*100)/100,
      premium_pct:Math.round(premium*100)/100,auction_amount:amount,
      stop_price:stop,shares,estimated_loss:Math.round(risk*shares*100)/100,
      estimated_cost:Math.round(price*shares*100)/100,
      selection_reasons:["上一交易日涨停池记录符合非ST、非新股、未开板过滤","连板天数归入"+strat.label,
        "竞价涨幅处于0.5%—4.0%临时区间","竞价价格、昨收价及成交额字段有效",
        "按3%参考止损和500元理论风险预算可计算申报数量"]});
  }
  // 跨策略统一排序；同分时优先竞价成交额更高者。不是收益预测。
  candidates.sort((a,b)=>b.premium_pct-a.premium_pct || b.auction_amount-a.auction_amount);
  for(const c of candidates.slice(3)) rejected.push({code:c.code,name:c.name,strategy:c.strategy,reason:"通过基础筛选，但按统一排序未进入全策略前三名"});
  const chosen=candidates.slice(0,3);
  const summary={one_to_two:0,two_to_three:0,high_board:0};
  for(const c of chosen) summary[c.strategy_key]++;
  return {trade_date:today,previous_trade_date:previous,generated_at:now,data_source:"同花顺金融数据 API",
    strategy:"仅包含一进二 / 二进三 / 高位接力三类策略",
    sort_rule:"先按竞价涨幅降序，再按竞价成交额降序；该顺序不是预测收益评分",
    status:chosen.length?"有待人工复核候选":"无合格标的，空仓",count:chosen.length,candidates:chosen,
    strategy_summary:summary,rejected_count:rejected.length,rejected:rejected.slice(0,30),
    note:"三策略合并后总计最多3只。暂沿用竞价涨幅0.5%至4.0%基础过滤，尚未完成分策略历史回测。风险股数按3%参考止损和500元预算估算；跳空、滑点、费用及流动性可能导致实际亏损超过500元，候选不是买入指令。"};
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
