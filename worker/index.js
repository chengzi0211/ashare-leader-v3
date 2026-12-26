const THS_API = "https://fuyao.aicubes.cn";

export function classifyPreviousBoard({
  open, high, low, close, openTimes, limitUpTime, volumeRatio5
}) {
  const prices = [open, high, low, close].map(Number);
  const opens = typeof openTimes === "number" && Number.isFinite(openTimes) ? openTimes : NaN;
  const isFlatOHLC = prices.every(Number.isFinite) &&
    Math.max(...prices) - Math.min(...prices) <= 0.011;
  if (isFlatOHLC) return opens === 0 ? "oneWord" : "unclassified";
  if (Number.isFinite(opens) && opens > 0) return "weakBoard";
  const match = typeof limitUpTime === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(limitUpTime)
    ? limitUpTime.match(/^(\d{2}):(\d{2})$/) : null;
  const minutes = match ? Number(match[1]) * 60 + Number(match[2]) : null;
  const ratio = Number(volumeRatio5);
  // Provisional, auditable definition: limit-up time by 09:35 and volume <=80%
  // of the preceding five sessions. Calibrate this rule with point-in-time data.
  if (opens === 0 && minutes !== null && minutes <= 9 * 60 + 35 &&
      Number.isFinite(ratio) && ratio > 0 && ratio <= 0.8) return "fastLowVolume";
  return "unclassified";
}

// The provider historical-batch endpoint accepts at most 10 symbols per request.
export function chunkCodes(values, size = 10) {
  if (!Array.isArray(values) || !Number.isInteger(size) || size < 1) {
    throw new TypeError("chunkCodes expects an array and a positive integer size");
  }
  if (values.some(value => typeof value !== "string" || value.trim().length === 0)) {
    throw new TypeError("chunkCodes does not accept blank or non-string symbols");
  }
  const unique = [...new Set(values.map(value => value.trim()))];
  const chunks = [];
  for (let i = 0; i < unique.length; i += size) chunks.push(unique.slice(i, i + size));
  return chunks;
}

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

async function getPagedMarketPool(env,path,date,size=200) {
  const base={date_ms:shanghaiMidnightMs(date),page:1,size};
  const first=await thsGet(env,path,{...base,sort_field:"last_price",sort_dir:"desc"});
  const pg=first.pagination;
  if(!pg || !Number.isInteger(pg.pages) || !Number.isInteger(pg.total) ||
     !Number.isInteger(pg.page) || !Number.isInteger(pg.size) ||
     pg.page!==1 || pg.size!==size || pg.pages<0 || pg.pages>10 || pg.total<0 ||
     !Array.isArray(first.item)) throw new Error("昨日市场复盘分页元数据异常："+path);
  const all=[...first.item];
  for(let page=2;page<=pg.pages;page++){
    const next=await thsGet(env,path,{...base,page,sort_field:"last_price",sort_dir:"desc"});
    const np=next.pagination;
    if(!np || np.page!==page || np.pages!==pg.pages || np.total!==pg.total ||
       np.size!==size || !Array.isArray(next.item)) throw new Error("昨日市场复盘分页不连续："+path);
    all.push(...next.item);
  }
  if(all.length!==pg.total) throw new Error("昨日市场复盘记录数不一致："+path);
  return all;
}
async function getMarketReview(env,date,limitUps) {
  const [downs,breaks,stats]=await Promise.all([
    getPagedMarketPool(env,"/api/a-share/special-data/limit-down-pool",date),
    getPagedMarketPool(env,"/api/a-share/special-data/limit-break-pool",date),
    thsGet(env,"/api/a-share/special-data/limit-up-statistics",{date:date.slice(0,4)+"-"+date.slice(4,6)+"-"+date.slice(6,8)})
  ]);
  const highest=limitUps.reduce((m,x)=>Math.max(m,Number(x.continue_day_cnt)||0),0);
  const sealRate=Number.isFinite(stats.seal_rate)?stats.seal_rate:null;
  const weak=downs.length>limitUps.length || (sealRate!==null && sealRate<0.50);
  const strong=!weak && sealRate!==null && sealRate>=0.70 && limitUps.length>downs.length && breaks.length<=limitUps.length;
  const environment=weak?"偏弱":strong?"偏强":"中性";
  const expectation={min:2.0,normalMax:6.0};
  return {
    trade_date:date,limit_up_count:limitUps.length,limit_down_count:downs.length,
    limit_break_count:breaks.length,highest_board:highest,seal_rate:sealRate,
    open_stock_count:Number.isInteger(stats.open_stock_count)?stats.open_stock_count:null,
    touched_limit_up_stock_count:Number.isInteger(stats.touched_limit_up_stock_count)?stats.touched_limit_up_stock_count:null,
    page_boards:Array.isArray(stats.page_boards)?stats.page_boards:[],
    environment,auction_expectation_range:expectation,
    note:"环境分档及竞价预期区间为临时规则，尚未经过历史回测；仅把上一交易日涨跌停、炸板和封板率作为背景，不代表收益预测。"
  };
}
async function getPreviousBars(env,codes,previousDate,today) {
  if(!codes.length) return new Map();
  const start=shanghaiMidnightMs(previousDate)-20*86400000;
  const end=shanghaiMidnightMs(today)+86400000-1;
  const map=new Map();
  // Fetch every candidate in provider-compliant batches. Do not silently limit
  // structural-risk checks to the first ten auction-ranked symbols.
  for(const batch of chunkCodes(codes,10)){
    const data=await thsGet(env,"/api/a-share/prices/historical-batch",{
      thscodes:batch.join(","),interval:"1d",start,end,adjust:"none"
    });
    if(!Array.isArray(data.item)) throw new Error("候选股历史日K返回格式异常");
    const returned=data.item.map(group=>group?.thscode);
    if(returned.some(code=>!code) || new Set(returned).size!==returned.length ||
       returned.some(code=>!batch.includes(code)))
      throw new Error("批量历史K线返回代码缺失、重复或超出请求范围");
    for(const group of data.item){
      if(!Array.isArray(group.item)) throw new Error("候选股历史日K分组格式异常");
      const bars=group.item.filter(b=>Number.isFinite(b.date_ms)&&
        Number.isFinite(b.high_price)&&Number.isFinite(b.low_price)&&
        Number.isFinite(b.close_price)&&Number.isFinite(b.open_price))
        .sort((a,b)=>a.date_ms-b.date_ms);
      const previousIndex=bars.findIndex(b=>ymd(shanghaiParts(new Date(b.date_ms)))===previousDate);
      if(previousIndex>=0){
        const previousBar=bars[previousIndex];
        const priorVolumes=bars.slice(Math.max(0,previousIndex-5),previousIndex)
          .map(b=>Number(b.volume)).filter(v=>Number.isFinite(v)&&v>0);
        const previousVolume=Number(previousBar.volume);
        const volumeRatio5=priorVolumes.length===5 && Number.isFinite(previousVolume) && previousVolume>0
          ? previousVolume/(priorVolumes.reduce((sum,v)=>sum+v,0)/5) : null;
        map.set(group.thscode,{bar:previousBar,volumeRatio5});
      }
    }
  }
  return map;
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
export function isKnownOneToTwoBoardType(boardType) {
  return boardType === "oneWord" || boardType === "fastLowVolume" || boardType === "weakBoard";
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
  const marketReview=await getMarketReview(env,previous,pool);
  const eligible=[], rejected=[];
  for(const x of pool){
    const code=x.thscode||"", name=x.name||"";
    let reason="";
    if(x.is_st!==false) reason="ST标记为真或字段缺失";
    else if(x.is_new!==false) reason="新股标记为真或字段缺失";
    else if(typeof x.open_times!=="number") reason="开板次数字段缺失或类型异常";
    // 烂板不再直接淘汰，留给次日2%—6%的弱转强条件判断。
    if(reason){rejected.push({code,name,strategy:"未分类",reason});continue;}
    const streak=x.continue_day_cnt;
    const strat=Number.isInteger(streak)&&streak>=1?strategyFor(streak):null;
    if(!strat){rejected.push({code,name,strategy:"未分类",reason:"连板天数字段缺失、异常或不属于三类策略"});continue;}
    eligible.push({...x,_streak:streak,_open_times:x.open_times,_limit_up_time:x.limit_up_time});
  }
  if(!eligible.length) return {trade_date:today,previous_trade_date:previous,generated_at:now,market_review:marketReview,
    status:"无合格标的，空仓",count:0,candidates:[],strategy_summary:{one_to_two:0,two_to_three:0,high_board:0},
    rejected_count:rejected.length,rejected:rejected.slice(0,30),note:"上一交易日涨停池经非ST、非新股及连板天数核验后，没有符合条件的接力候选。"};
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
    // 先按2%下限过滤；高于6%的竞价仅暂存，后续只允许前一日一字板且今日竞价接近涨停价的例外。
    if(premium<2.0 || premium>30.0){
      rejected.push({code:prev.thscode,name:a.name||prev.name||"",strategy:strategyFor(prev._streak).label,reason:"竞价涨幅低于2%，或超过可核验的涨停溢价范围"});continue;
    }
    const expected=marketReview.auction_expectation_range;
    if(premium<2.0){
      rejected.push({code:prev.thscode,name:a.name||prev.name||"",strategy:strategyFor(prev._streak).label,
        reason:"竞价涨幅低于2%的基础下限"});continue;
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
      auction_volume_ratio:Number.isFinite(Number(a.auction_volume_ratio))?Number(a.auction_volume_ratio):null,
      auction_yesterday_ratio_pct:Number.isFinite(Number(a.auction_yesterday_ratio_pct))?Number(a.auction_yesterday_ratio_pct):null,
      stop_price:stop,shares,estimated_loss:Math.round(risk*shares*100)/100,
      estimated_cost:Math.round(price*shares*100)/100,
      previous_open_times:prev._open_times,previous_limit_up_time:prev._limit_up_time,
      selection_reasons:["上一交易日涨停池记录符合非ST、非新股过滤","连板天数归入"+strat.label,
        "竞价涨幅达到2%基础下限","竞价价格、昨收价及成交额字段有效",
        "按结构止损和500元理论风险预算可计算申报数量"]});
  }
  // 获取入选候选的上一交易日日K；缺少K线时不虚构买点。
  const historyCodes=[...new Set(candidates.map(x=>x.code))];
  const bars=await getPreviousBars(env,historyCodes,previous,today);
  for(let i=candidates.length-1;i>=0;i--){
    const c=candidates[i], history=bars.get(c.code), bar=history?.bar;
    if(!bar){
      rejected.push({code:c.code,name:c.name,strategy:c.strategy,reason:"缺少上一交易日日K，无法计算结构买点与止损，严格模式不推荐"});
      candidates.splice(i,1);continue;
    }
    const boardType=classifyPreviousBoard({
      open:bar.open_price,high:bar.high_price,low:bar.low_price,close:bar.close_price,
      openTimes:c.previous_open_times,limitUpTime:c.previous_limit_up_time,
      volumeRatio5:history.volumeRatio5
    });
    const isOneWord=boardType==="oneWord";
    const isFastLowVolume=boardType==="fastLowVolume";
    const isStrongPreviousBoard=isOneWord||isFastLowVolume;
    const isBrokenBoard=boardType==="weakBoard";
    const code=c.code;
    if(c.strategy_key==="one_to_two" && !isKnownOneToTwoBoardType(boardType)){
      rejected.push({code:c.code,name:c.name,strategy:c.strategy,reason:"一进二前日板型信息缺失或矛盾，严格模式不推荐"});
      candidates.splice(i,1);continue;
    }
    const limitPct=(code.startsWith("300")||code.startsWith("301")||code.startsWith("688")||code.startsWith("689"))?20:
      (code.startsWith("8")||code.startsWith("4")||code.startsWith("92"))?30:10;
    const atLimitUp=c.premium_pct>=limitPct-0.8;
    if(c.premium_pct>6.0 && !(isStrongPreviousBoard && atLimitUp)){
      rejected.push({code:c.code,name:c.name,strategy:c.strategy,reason:"竞价涨幅超过6%，仅前一日一字板/缩量秒板且今日竞价接近涨停价可例外"});
      candidates.splice(i,1);continue;
    }
    if(isStrongPreviousBoard && c.premium_pct<5.0){
      rejected.push({code:c.code,name:c.name,strategy:c.strategy,reason:"前一日一字板或缩量秒板，次日竞价未达到5%强溢价门槛"});
      candidates.splice(i,1);continue;
    }
    const boardPattern=isBrokenBoard?"前一日烂板：次日弱转强观察":
      isOneWord?"前一日一字板：次日强溢价":
      isFastLowVolume?"前一日缩量秒板：次日强溢价":
      "前一日未开板涨停：封板速度/缩量属性待核验";
    c.board_pattern=boardPattern;
    c.previous_volume_ratio_5=history.volumeRatio5;
    c.auction_expectation=isBrokenBoard?"弱转强候选（烂板次日竞价达到2%—6%）":
      isOneWord||isFastLowVolume?"强溢价兑现（前日一字板/缩量秒板，竞价至少5%或继续一字）":
      c.premium_pct>6?"强板型溢价例外":"符合2%—6%基础区间";
    c.selection_reasons.push(boardPattern);
    const entryRef=Math.max(c.auction_price,bar.high_price);
    const structuralStop=Math.floor(Math.min(bar.low_price,c.auction_price*0.97)*100)/100;
    const perShare=Math.round((entryRef-structuralStop)*100)/100;
    const minLot=c.code.startsWith("688")?200:100;
    const shares=Math.floor(Math.min(Math.floor(500/perShare/minLot)*minLot,
      Math.floor(100000/entryRef/minLot)*minLot)/minLot)*minLot;
    if(!Number.isFinite(perShare)||perShare<=0||shares<minLot){
      rejected.push({code:c.code,name:c.name,strategy:c.strategy,reason:"按昨日结构低点与竞价价3%保护位测算，500元风险预算下不足最小申报单位"});
      candidates.splice(i,1);continue;
    }
    c.previous_day={open:bar.open_price,high:bar.high_price,low:bar.low_price,close:bar.close_price,turnover:bar.turnover};
    c.auction_expectation=c.auction_expectation||"符合2%—6%基础区间";
    c.market_environment=marketReview.environment;
    c.expected_auction_range="2%—6%（一字板继续一字例外）";
    const entryCondition=c.strategy_key==="one_to_two"
      ?"不在集合竞价直接追买；开盘后观察首个5分钟区间，回踩竞价价附近缩量企稳，再放量突破首个5分钟高点时才考虑。"
      :c.strategy_key==="two_to_three"
      ?"不在集合竞价直接追买；先确认昨日涨停价/昨日高点附近有承接，回踩不破后再观察放量突破首个5分钟高点。"
      :"只观察高位分歧后的转强；回落至竞价价或昨日高点附近止跌、承接恢复后再观察突破，若开盘快速加速或明显偏离参考位则放弃追高。";
    c.buy_plan={
      entry_reference:Math.round(entryRef*100)/100,stop_price:structuralStop,shares,
      estimated_loss:Math.round(perShare*shares*100)/100,
      estimated_cost:Math.round(entryRef*shares*100)/100,
      entry_condition:entryCondition+" 首个5分钟高点及盘口承接需人工实时确认，当前接口未提供盘中分钟线。",
      invalidation:"开盘后持续跌破竞价价，或有效跌破昨日最低价，放弃该计划；不补仓摊平。",
      basis:"买点参考取竞价价与昨日最高价较高者；保护止损取昨日最低价与竞价价下方3%两者较低者。"
    };
    c.stop_price=structuralStop;c.shares=shares;
    c.estimated_loss=c.buy_plan.estimated_loss;c.estimated_cost=c.buy_plan.estimated_cost;
  }
  // 跨策略统一排序；同分时优先竞价成交额更高者。不是收益预测。
  candidates.sort((a,b)=>b.premium_pct-a.premium_pct || b.auction_amount-a.auction_amount);
  for(const c of candidates.slice(3)) rejected.push({code:c.code,name:c.name,strategy:c.strategy,reason:"通过基础筛选，但按统一排序未进入全策略前三名"});
  const chosen=candidates.slice(0,3);
  const summary={one_to_two:0,two_to_three:0,high_board:0};
  for(const c of chosen) summary[c.strategy_key]++;
  return {trade_date:today,previous_trade_date:previous,generated_at:now,market_review:marketReview,data_source:"同花顺金融数据 API",
    strategy:"仅包含一进二 / 二进三 / 高位接力三类策略",
    sort_rule:"先按竞价涨幅降序，再按竞价成交额降序；该顺序不是预测收益评分",
    status:chosen.length?"有待人工复核候选":"无合格标的，空仓",count:chosen.length,candidates:chosen,
    strategy_summary:summary,rejected_count:rejected.length,rejected:rejected.slice(0,30),
    note:"三策略合并后总计最多3只。竞价基础范围为2%—6%；前一日一字板要求次日竞价至少5%，若继续一字可按涨停溢价例外；前一日烂板以2%—6%作为弱转强观察范围。缩量秒板需要可靠的成交量及首次封板时间字段，当前未验证该字段，暂不自动认定。所有规则待历史回测，不构成买入指令。风险股数按昨日结构低点与竞价价下方3%保护位中较低者估算；跳空、滑点、费用及流动性可能导致实际亏损超过500元。"};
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
