// Historical auction-opportunity adapter. This endpoint returns opportunity events,
// not a complete point-in-time market-wide 09:25 auction snapshot.
const DATE_RE = /^\\d{4}-\\d{2}-\\d{2}$/;

function isValidDate(value) {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function validateAvailableDates(data) {
  if (!data || !Array.isArray(data.dates) || typeof data.latest_date !== "string" ||
      !Number.isFinite(data.timestamp) || data.timestamp <= 0 ||
      (data.source_updated_at !== null && data.source_updated_at !== undefined &&
       (!Number.isFinite(data.source_updated_at) || data.source_updated_at <= 0))) {
    throw new TypeError("历史竞价日期响应缺少有效时间戳、dates 或 latest_date");
  }
  const dates = data.dates;
  if (dates.some(d => !isValidDate(d))) {
    throw new TypeError("历史竞价日期包含无效日期");
  }
  if (new Set(dates).size !== dates.length ||
      dates.some((d, i) => i > 0 && dates[i - 1] >= d)) {
    throw new TypeError("历史竞价日期必须严格升序且不能重复");
  }
  if (!dates.length || dates.at(-1) !== data.latest_date || !isValidDate(data.latest_date)) {
    throw new TypeError("历史竞价日期列表为空或 latest_date 与末项不一致");
  }
  return {
    timestamp: data.timestamp,
    source_updated_at: data.source_updated_at ?? null,
    dates: [...dates],
    latest_date: data.latest_date
  };
}

export function validateOpportunityPage(data, expectedDate, expectedPage, expectedSize) {
  if (!data || data.mode !== "history" || data.trade_date !== expectedDate ||
      !Number.isFinite(data.timestamp) || data.timestamp <= 0 ||
      !Array.isArray(data.item) || !data.pagination) {
    throw new TypeError("历史竞价机会响应模式、日期、时间戳或明细结构无效");
  }
  const p = data.pagination;
  if (p.page !== expectedPage || p.size !== expectedSize ||
      !Number.isInteger(p.page) || !Number.isInteger(p.size) ||
      typeof p.has_next !== "boolean" ||
      (p.total !== null && (!Number.isInteger(p.total) || p.total < 0))) {
    throw new TypeError("历史竞价机会分页元数据异常");
  }
  for (const item of data.item) {
    if (!item || typeof item.thscode !== "string" || !item.thscode ||
        typeof item.warn_type !== "string" || !item.warn_type ||
        !Number.isFinite(item.warn_timestamp) || item.warn_timestamp <= 0) {
      throw new TypeError("历史竞价机会记录缺少股票代码、异动类型或有效时间戳");
    }
    // bid_change_ratio is a decimal ratio on this endpoint; preserve raw value.
    // Never convert it to percentage or coerce null to zero in the ingestion layer.
    if (item.bid_change_ratio !== null && item.bid_change_ratio !== undefined &&
        !Number.isFinite(item.bid_change_ratio)) {
      throw new TypeError("历史竞价机会涨幅字段不是数值或 null");
    }
  }
  if (!p.has_next && p.total !== null && p.total < data.item.length) {
    throw new TypeError("历史竞价机会 total 小于当前页记录数");
  }
  return data;
}

export async function collectHistoricalOpportunities(fetchPage, date, { pageSize = 20, maxPages = 500 } = {}) {
  if (typeof fetchPage !== "function" || typeof date !== "string" || !DATE_RE.test(date) ||
      !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 20 ||
      !Number.isInteger(maxPages) || maxPages < 1) {
    throw new TypeError("历史竞价采集参数无效");
  }
  const all = [];
  const seen = new Set();
  let expectedTotal = null;
  for (let page = 1; page <= maxPages; page++) {
    const data = validateOpportunityPage(await fetchPage(date, page, pageSize), date, page, pageSize);
    const p = data.pagination;
    if (p.total !== null) {
      if (expectedTotal !== null && expectedTotal !== p.total) {
        throw new TypeError("历史竞价机会分页 total 前后不一致");
      }
      expectedTotal = p.total;
    }
    for (const item of data.item) {
      const key = item.thscode + "|" + item.warn_type + "|" + item.warn_timestamp;
      if (seen.has(key)) throw new TypeError("历史竞价机会存在重复事件，停止采集");
      seen.add(key);
      all.push(item);
    }
    if (!p.has_next) {
      if (expectedTotal !== null && all.length !== expectedTotal) {
        throw new TypeError("历史竞价机会采集记录数与 total 不一致");
      }
      return {
        trade_date: date,
        mode: "history",
        completeness: "opportunity_events_only",
        total: all.length,
        items: all
      };
    }
  }
  throw new TypeError("历史竞价机会超过最大分页数，拒绝返回不完整样本");
}


const DATES_ENDPOINT = "/api/a-share/special-data/auction-opportunity-dates";
const OPPORTUNITIES_ENDPOINT = "/api/a-share/special-data/auction-stock-opportunities";

// fetchData(path, params) must perform authenticated HTTPS and return the
// unwrapped ApiResponse.data object. Credentials stay in the server environment.
export async function loadHistoricalAuctionOpportunities(fetchData, date, options = {}) {
  if (typeof fetchData !== "function" || !isValidDate(date)) {
    throw new TypeError("历史竞价日期加载参数无效");
  }
  const available = validateAvailableDates(await fetchData(DATES_ENDPOINT, {}));
  if (!available.dates.includes(date)) {
    throw new RangeError("所选日期不在同花顺实际可用历史日期集合中");
  }
  const opportunities = await collectHistoricalOpportunities(
    (requestedDate, page, size) => fetchData(OPPORTUNITIES_ENDPOINT, {
      date: requestedDate,
      market: "a_share",
      exclude_st: true,
      sort_by: "warn_time",
      sort_order: "asc",
      page,
      size
    }),
    date,
    options
  );
  return {
    availability: available,
    dataset: opportunities,
    research_warning: "该数据集是历史竞价机会事件样本，不是全市场完整09:25竞价快照，不可据此宣称全市场策略胜率。"
  };
}
