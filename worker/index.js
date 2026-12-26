const API = "https://api.tushare.pro";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function shanghaiNow() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date());
  return Object.fromEntries(parts.map(p => [p.type, p.value]));
}

function ymd(p) { return p.year + p.month + p.day; }

async function tushare(token, api_name, params, fields) {
  const response = await fetch(API, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token, api_name, params, fields })
  });
  if (!response.ok) throw new Error("Tushare 网络请求失败：" + response.status);
  const payload = await response.json();
  if (payload.code !== 0) throw new Error("Tushare 接口返回错误：" + (payload.msg || payload.code));
  const d = payload.data;
  if (!d || !Array.isArray(d.fields) || !Array.isArray(d.items)) {
    throw new Error("Tushare 返回数据结构异常");
  }
  return d.items.map(item => Object.fromEntries(d.fields.map((f, i) => [f, item[i]])));
}

async function scan(env) {
  if (!env.TUSHARE_TOKEN) throw new Error("尚未配置 TUSHARE_TOKEN");
  const now = shanghaiNow();
  if (Number(now.hour) < 9 || (Number(now.hour) === 9 && Number(now.minute) < 25)) {
    throw new Error("请在北京时间09:25集合竞价结束后运行");
  }
  const today = ymd(now);
  const start = new Date(Date.UTC(Number(now.year), Number(now.month) - 1, Number(now.day) - 35));
  const startDate = start.toISOString().slice(0, 10).replaceAll("-", "");
  const calendar = await tushare(env.TUSHARE_TOKEN, "trade_cal",
    { exchange: "SSE", start_date: startDate, end_date: today, is_open: "1" },
    "cal_date,is_open");
  const openDays = calendar.map(x => String(x.cal_date)).filter(x => x < today).sort();
  if (!calendar.some(x => String(x.cal_date) === today)) {
    throw new Error("今日非交易日或交易日历数据不可用");
  }
  if (!openDays.length) throw new Error("缺少上一交易日");
  const previous = openDays[openDays.length - 1];

  const [limits, auction] = await Promise.all([
    tushare(env.TUSHARE_TOKEN, "limit_list_d",
      { trade_date: previous, limit_type: "U" },
      "ts_code,name,trade_date,close,amount,open_times"),
    tushare(env.TUSHARE_TOKEN, "stk_auction",
      { trade_date: today },
      "ts_code,trade_date,price,vol,amount,pre_close")
  ]);
  if (!limits.length) throw new Error("昨日涨停池数据为空");
  if (!auction.length) throw new Error("今日集合竞价数据为空或接口权限不足");

  const auctionByCode = new Map(auction.map(x => [x.ts_code, x]));
  const candidates = [];
  for (const prev of limits) {
    const auc = auctionByCode.get(prev.ts_code);
    if (!auc) continue;
    const price = Number(auc.price);
    const preClose = Number(auc.pre_close);
    const amount = Number(auc.amount);
    const openTimes = Number(prev.open_times ?? 0);
    if (!(price > 0 && preClose > 0 && amount > 0) || openTimes !== 0) continue;
    const premium = (price / preClose - 1) * 100;
    if (premium < 0.5 || premium > 4.0) continue;
    const stop = Math.round(price * 0.97 * 100) / 100;
    const perShareRisk = price - stop;
    const shares = Math.floor(500 / perShareRisk / 100) * 100;
    if (shares < 100) continue;
    candidates.push({
      code: prev.ts_code, name: prev.name || "",
      auction_price: Math.round(price * 100) / 100,
      premium_pct: Math.round(premium * 100) / 100,
      stop_price: stop, shares,
      estimated_loss: Math.round(perShareRisk * shares * 100) / 100,
      auction_amount: amount
    });
  }
  candidates.sort((a, b) => b.premium_pct - a.premium_pct || b.auction_amount - a.auction_amount);
  return {
    trade_date: today,
    generated_at: now,
    status: candidates.length ? "有待人工复核候选" : "无合格标的，空仓",
    count: Math.min(3, candidates.length),
    candidates: candidates.slice(0, 3),
    note: "基础规则筛选结果，不是买入指令。实际亏损可能因跳空、滑点、费用和流动性超过500元。"
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/health" && request.method === "GET") {
      return json({ ok: true, token_configured: Boolean(env.TUSHARE_TOKEN) });
    }
    if (url.pathname === "/api/scan" && request.method === "POST") {
      try {
        return json(await scan(env));
      } catch (error) {
        return json({
          status: "严格模式：不推荐", count: 0, candidates: [],
          error: String(error.message || error),
          note: "数据缺失、接口异常或权限不足时不使用模拟数据，直接空仓。"
        }, 200);
      }
    }
    return env.ASSETS.fetch(request);
  }
};
