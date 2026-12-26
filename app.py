import os
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import tushare as ts
from flask import Flask, jsonify, render_template

app = Flask(__name__)
CN = ZoneInfo("Asia/Shanghai")
MAX_LOSS = 500.0


def pro_api():
    token = os.getenv("TUSHARE_TOKEN", "").strip()
    if not token:
        raise RuntimeError("尚未配置 TUSHARE_TOKEN")
    ts.set_token(token)
    return ts.pro_api()


def run_scan():
    now = datetime.now(CN)
    if (now.hour, now.minute) < (9, 25):
        raise RuntimeError("请在北京时间09:25集合竞价结束后运行")

    pro = pro_api()
    today = now.strftime("%Y%m%d")
    cal = pro.trade_cal(exchange="SSE",
                        start_date=(now.date() - timedelta(days=30)).strftime("%Y%m%d"),
                        end_date=today, is_open="1")
    if cal is None or cal.empty or today not in cal["cal_date"].astype(str).tolist():
        raise RuntimeError("今日非交易日或交易日历数据不可用")

    previous = sorted(x for x in cal["cal_date"].astype(str).tolist() if x < today)
    if not previous:
        raise RuntimeError("缺少上一交易日")
    prev = previous[-1]

    limits = pro.limit_list_d(trade_date=prev, limit_type="U",
        fields="ts_code,name,trade_date,close,amount,open_times")
    auction = pro.stk_auction(trade_date=today,
        fields="ts_code,trade_date,price,vol,amount,pre_close")

    if limits is None or limits.empty:
        raise RuntimeError("昨日涨停池数据为空")
    if auction is None or auction.empty:
        raise RuntimeError("今日集合竞价数据为空或接口权限不足")

    joined = limits.merge(auction, on="ts_code", how="inner", suffixes=("_prev", "_auc"))
    candidates = []
    for _, row in joined.iterrows():
        try:
            price = float(row["price"])
            pre_close = float(row["pre_close"])
            auc_amount = float(row["amount_auc"])
            open_times = int(row.get("open_times") or 0)
            if price <= 0 or pre_close <= 0 or open_times != 0:
                continue
            premium = (price / pre_close - 1) * 100
            if not 0.5 <= premium <= 4.0 or auc_amount <= 0:
                continue

            stop = round(price * 0.97, 2)
            risk_per_share = price - stop
            shares = int((MAX_LOSS / risk_per_share) // 100) * 100
            if shares < 100:
                continue
            candidates.append({
                "code": row["ts_code"], "name": row.get("name", ""),
                "auction_price": round(price, 2), "premium_pct": round(premium, 2),
                "stop_price": stop, "shares": shares,
                "estimated_loss": round(risk_per_share * shares, 2),
                "auction_amount": round(auc_amount, 2)
            })
        except (KeyError, TypeError, ValueError, ZeroDivisionError):
            continue

    candidates.sort(key=lambda x: (x["premium_pct"], x["auction_amount"]), reverse=True)
    return {
        "trade_date": today,
        "generated_at": now.isoformat(),
        "status": "有待人工复核候选" if candidates else "无合格标的，空仓",
        "candidates": candidates[:3],
        "count": min(3, len(candidates)),
        "note": "基础规则筛选结果，不是买入指令。实际亏损可能因跳空、滑点、手续费和流动性超过500元。"
    }


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/api/health")
def health():
    return jsonify({"ok": True, "token_configured": bool(os.getenv("TUSHARE_TOKEN", "").strip())})


@app.post("/api/scan")
def scan():
    try:
        return jsonify(run_scan())
    except Exception as exc:
        app.logger.exception("screening unavailable")
        return jsonify({
            "status": "严格模式：不推荐",
            "count": 0,
            "candidates": [],
            "error": str(exc),
            "note": "数据缺失、接口异常或权限不足时不使用模拟数据，直接空仓。"
        })


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.getenv("PORT", "10000")))
