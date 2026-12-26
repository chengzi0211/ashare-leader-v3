const THS_API = "https://fuyao.aicubes.cn";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

function shanghaiParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  return Object.fromEntries(parts.map(p => [p.type, p.value]));
}

function ymd(p) { return p.year + p.month + p.day; }

function shanghaiMidnightMs(yyyymmdd) {
  const y = Number(yyyymmdd.slice(0, 4));
  const m = Number(yyyymmdd.slice(4, 6));
  const d = Number(yyyymmdd.slice(6, 8));
  return Date.UTC(y, m - 1, d) - 8 * 60 * 60 * 1000;
}

async function thsGet(env, path, params = {}) {
  if (!env.THS_API_KEY) throw new Error("尚未配置 THS_API_KEY");
  const url = new URL(path, THS_API);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }
  const response = await fetch(url, {
    method: "GET",
    headers: { "X-api-key": env.THS_API_KEY, "accept": "application/json" }
  });
  if (response.status === 401 || response.status === 403) {
    throw new Error("同花顺 API Key 无效或当前账号没有该数据权限");
  }
  if (response.status === 429) {
    throw new Error("同花顺接口触发调用频率或日额度限制，请稍后再试");
  }
  if (!response.ok) throw new Error("同花顺接口网络请求失败：" + response.status);
  const payload = await response.json();
  if (payload.code !== 0) {
    const code = payload.code;
    if (code === 2001) throw new Error("同花顺 API Key 缺失或无效");
    if (code === 2003) throw new Error("API Key 暂无权访问该数据接口，请核实免费权限");
    throw new Error("同花顺接口返回错误：" + (payload.message || code));
  }
  if (!payload.data || typeof payload.data !== "object") {
    throw new Error("同花顺返回数据结构异常");
  }
  return payload.data;
}

async function getPreviousTradingDay(env, today) {
  const start = new Date(Date.UTC(
    Number(today.slice(0, 4)), Number(today.slice(4, 6)) - 1,
    Number(today.slice(6, 8)) - 20
  )).toISOString().slice(0, 10).replaceAll("-", "");
  const calendar = await thsGet(env, "/api/a-share/calendar/trading-days", {
    start_date: start,
    end_date: today
  });
  const days = Array.isArray(calendar.item) ? calendar.item : [];
  const dates = days.map(x => String(x.date || "")).filter(Boolean).sort();
  if (!dates.includes(today)) throw new Error("今日不是 A 股交易日，或交易日历数据不可用");
  const previous = dates.filter(x => x < today).at(-1);
  if (!previous) throw new Error("交易日历中没有找到上一交易日");
  return previous;
}

async function getYesterdayFirstBoardPool(env, previousDate) {
  const dateMs = shanghaiMidnightMs(previousDate);
  const first = await thsGet(env, "/api/a-share/special-data/limit-up-pool", {
    date_ms: dateMs, page: 1, size: 200,
    sort_field: "continue_day_cnt", sort_dir: "asc"
  });
  const pagination = first.pagination || {};
  const pages = Math.max(1, Math.min(Number(pagination.pages || 1), 10));
  const all = Array.isArray(first.item) ? [...first.item] : [];
  for (let page = 2; page <= pages; page++) {
    const next = await thsGet(env, "/api/a-share/special-data/limit-up-pool", {
      date_ms: dateMs, page, size: 200,
      sort_field: "continue_day_cnt", sort_dir: "asc"
    });
    if (Array.isArray(next.item)) all.push(...next.item);
  }
  if (!all.length) throw new Error("上一交易日涨停池为空，不能生成一进二候选");
  return all.filter(x =>
    x.thscode &&
    Number(x.continue_day_cnt) === 1 &&
    x.is_st !== true &&
    x.is_new !== true &&
    Number(x.open_times ?? 0) === 0
  );
}

async function getAuctionSnapshots(env, symbols) {
  const result = [];
  for (let i = 0; i < symbols.length; i += 100) {
    const batch = symbols.slice(i, i + 100);
    const data = await thsGet(env, "/api/a-share/auction/snapshot", {
      thscodes: batch.join(","),
      stage: "final"
    });
    if (data.auction_phase !== "final" || data.data_status !== "ready") {
      throw new Error("集合竞价数据尚未达到 final/ready 状态，严格模式停止推荐");
    }
    if (!Array.isArray(data.item)) throw new Error("集合竞价明细格式异常");
    result.push(...data.item);
  }
  return result;
}

async function scan(env) {
  if (!env.THS_API_KEY) throw new Error("尚未配置 THS_API_KEY");
  const now = shanghaiParts();
  const hour = Number(now.hour);
  const minute = Number(now.minute);
  if (hour < 9 || (hour === 9 && minute < 25)) {
    throw new Error("请在北京时间09:25集合竞价结束后运行");
  }
  const today = ymd(now);
  const previous = await getPreviousTradingDay(env, today);
  const yesterdayPool = await getYesterdayFirstBoardPool(env, previous);
  if (!yesterdayPool.length) {
    return {
      trade_date: today, previous_trade_date: previous,
      generated_at: now, status: "无合格标的，空仓",
      count: 0, candidates: [],
      note: "上一交易日没有符合条件的一板涨停股。"
    };
  }

  const symbols = [...new Set(yesterdayPool.map(x => x.thscode))];
  const auction = await getAuctionSnapshots(env, symbols);
  if (!auction.length) throw new Error("今日集合竞价数据为空或接口权限不足");
  const auctionByCode = new Map(auction.map(x => [x.thscode, x]));
  const candidates = [];

  for (const prev of yesterdayPool) {
    const auc = auctionByCode.get(prev.thscode);
    if (!auc) continue;
    const price = Number(auc.auction_price);
    const preClose = Number(auc.pre_close_price);
    const amount = Number(auc.auction_amount);
    const premium = Number(auc.auction_pct);
    if (
      !Number.isFinite(price) || price <= 0 ||
      !Number.isFinite(preClose) || preClose <= 0 ||
      !Number.isFinite(amount) || amount <= 0 ||
      !Number.isFinite(premium)
    ) continue;
    if (premium < 0.5 || premium > 4.0) continue;

    const stop = Math.round(price * 0.97 * 100) / 100;
    const perShareRisk = Math.round((price - stop) * 100) / 100;
    if (perShareRisk <= 0) continue;
    const riskShares = Math.floor(500 / perShareRisk / 100) * 100;
    const capitalShares = Math.floor(100000 / price / 100) * 100;
    const shares = Math.min(riskShares, capitalShares);
    if (shares < 100) continue;

    candidates.push({
      code: prev.thscode,
      name: auc.name || prev.name || "",
      auction_price: Math.round(price * 100) / 100,
      premium_pct: Math.round(premium * 100) / 100,
      auction_amount: amount,
      auction_volume: auc.auction_volume ?? null,
      auction_unmatched: auc.auction_unmatched ?? null,
      stop_price: stop,
      shares,
      estimated_loss: Math.round(perShareRisk * shares * 100) / 100,
      estimated_cost: Math.round(price * shares * 100) / 100
    });
  }

  candidates.sort((a, b) =>
    b.premium_pct - a.premium_pct || b.auction_amount - a.auction_amount
  );
  return {
    trade_date: today,
    previous_trade_date: previous,
    generated_at: now,
    data_source: "同花顺金融数据 API",
    strategy: "昨日一板且未开板 + 今日09:25终态竞价",
    status: candidates.length ? "有待人工复核候选" : "无合格标的，空仓",
    count: Math.min(3, candidates.length),
    candidates: candidates.slice(0, 3),
    note: "仅为基础规则筛选结果，不是买入指令。止损价是测算参考，跳空、滑点、费用和流动性可能使实际亏损超过500元；竞价数据权限和稳定性须持续验证。"
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/health" && request.method === "GET") {
      return json({
        ok: true,
        provider: "同花顺金融数据 API",
        api_key_configured: Boolean(env.THS_API_KEY)
      });
    }
    if (url.pathname === "/api/scan" && request.method === "POST") {
      try {
        return json(await scan(env));
      } catch (error) {
        return json({
          status: "严格模式：不推荐",
          count: 0,
          candidates: [],
          error: String(error.message || error),
          note: "数据缺失、权限不足、接口异常或竞价未就绪时不使用模拟数据，直接空仓。"
        });
      }
    }
    return env.ASSETS.fetch(request);
  }
};
