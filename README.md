# A股短线接力严格选股 V4.1

仅保留三类策略：一进二、二进三、高位接力。三类共用候选池，每次扫描最多展示 3 只；数据或权限异常时严格空仓。

## 当前状态

- 前端：`public/index.html`
- Cloudflare Worker：`worker/index.js`
- Worker 配置：`wrangler.toml`
- 数据源：同花顺金融数据 API
- 时间窗口：北京时间 09:25—09:29
- 风险预算：单只按 500 元理论风险预算测算，非实际亏损保证
- 当前竞价涨幅区间 0.5%—4.0% 是待回测的临时基础过滤条件，不代表最优参数

## 部署到 Cloudflare Workers（免费方案）

1. 登录 Cloudflare Dashboard，进入 **Workers & Pages**。
2. 选择 **Create application / Create Worker**，优先使用 GitHub 集成连接本仓库：`chengzi0211/ashare-leader-v3`。
3. 选择分支 `v3.1-ths-free`（验证完成前不要切换到 main）。
4. 确认部署配置读取仓库根目录的 `wrangler.toml`。入口为 `worker/index.js`，静态资源目录为 `public`。
5. 在 Worker 的 **Settings → Variables and Secrets** 中新增加密 Secret：
   - Name：`THS_API_KEY`
   - Value：粘贴你在同花顺创建的 API Key（只在 Cloudflare 控制台输入，不要提交到 GitHub 或聊天）。
6. 保存并部署后，打开 Cloudflare 分配的 `workers.dev` 地址，访问 `/api/health`。确认返回 `api_key_configured: true`。
7. 只有在 A 股交易日北京时间 09:25—09:29 内，才测试 `/api/scan`；其他时间会按严格规则拒绝扫描。

建议 Cloudflare 构建设置：
- Root directory：仓库根目录
- Build command：留空
- Deploy command：`npx wrangler deploy`

若控制台要求先安装 Wrangler，可在构建步骤执行 `npm install --save-dev wrangler`，然后使用 `npx wrangler deploy`。部署前检查实际构建日志，不要覆盖已有配置。

## 重要发布限制

**当前仍是待验证版本，不应作为实盘买卖依据。** 在转正式版之前还必须完成：

- 同花顺 API Key 对实际调用端点的权限、额度与频率验证；
- 交易日 09:25—09:29 的真实端到端验证；
- 一进二、二进三、高位接力分别建立规则并使用历史数据回测校准；
- 配置 Cloudflare KV 或 D1，实现跨重复扫描的每日最多 3 只持久化限制；
- 增加扫描接口访问保护/限流，避免公开地址被滥用。

当前代码每次扫描最多返回 3 只，但尚未实现跨扫描的每日持久化限额。500 元仅为参考止损下的理论仓位测算；跳空、滑点、手续费和流动性均可能导致实际亏损超过该金额。

## 安全

- 不要把 `THS_API_KEY` 写入源代码、README、GitHub Actions 日志或聊天。
- 发生接口异常、权限不足、行情缺失或数据状态不符时，系统应空仓，不使用模拟数据。
- 保持 PR 为 Draft；在端点验证和历史回测完成前，不合并到 main。

## 部署触发说明

本说明文件的后续小幅更新可用于验证 GitHub 到 Cloudflare 的自动构建触发链路；文档更新本身不改变选股程序逻辑。
