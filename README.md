# 模拟交易实验室

CORE / MERL / STX / BABY / MMT 五个币种的规则自动回测站：欧易真实行情、20 条规则横评、5 个时间区间（7 日 / 1 月 / 3 月 / 6 月 / 12 月）统一统计与综合排名。

纯静态页面，无需服务器、无需安装包——双击 `index.html` 就能跑，部署到任何静态托管也只要拖一个文件夹。

> **线上地址（已发布）**：<https://shilei-c.github.io/crypto-lab/>
> 手机 / 电脑浏览器直接打开，无需安装任何东西。仓库：`shilei-c/crypto-lab`，托管在 GitHub Pages（免费）。
> 日常维护只有一个动作：**往 `main` 分支提交，`.github/workflows/deploy.yml` 自动重新发布**，约 1 分钟生效。

---

## 1. 它做了什么

- **行情**：直连交易所公共接口，拉取 12 个月的 1 小时 K 线和实时快照。
- **回测**：20 条规则（趋势、反转、突破、量价、网格、左侧阶梯）在同一份数据上逐 bar 撮合，含手续费与滑点，信号收盘确认、下一根开盘成交，没有未来函数。
- **统计**：每条规则在每个区间都算出收益、最大回撤、胜率、交易次数、夏普。
- **排名**：用「跨周期最稳规则」——一条参数贯穿 5 个区间，按 7 日 10% / 1 月 15% / 3 月 25% / 6 月 25% / 12 月 25% 加权，得出综合分与名次，避免「每个区间事后挑最优」的选择偏差。
- **展示**：首页是参考 `core-sim-lab` 视觉重做的单页版（`index.html` + `assets/v2.css` + `assets/v2.js`）：行情条、区间切换、持币不动 vs 区间回测、区间收益表、五币综合榜、币价归一化曲线、规则库、单币详情浮层；旧的四 Tab 版保留在 `classic.html`。
- **对比**：区间回测页顶部有「持币不动 vs 区间回测」表，把 7 日 / 1 月 / 3 月 / 6 月 / 12 月五个区间的买入持有收益与同期最优规则收益并排展示，并给出领先的百分点（5 币等权平均）。

## 2. 行情数据源

| 优先级 | 数据源 | 说明 |
|---|---|---|
| 1 | 云端采集 `data/`（本站同域） | GitHub Actions 每 15 分钟抓一次欧易官方行情写入仓库，页面直接读，纯欧易数据、国内可访问 |
| 2 | 欧易 OKX 官方 `www.okx.com/api/v5` | 页面直连，海外网络可用 |
| 3 | 欧易代理（自建 Cloudflare Worker） | 海外网络可选，行情仍是欧易官方 |
| 4 | Gate.io `api.gateio.ws` | 最后兜底，同币对价格联动，差异通常万分之几 |

国内网络下 `www.okx.com` 的 DNS 被污染（会解析到 169.254.0.2），`*.workers.dev` 也会被阻断，所以数据主线放在 **云端采集 + 同域读取**：页面不依赖任何被墙域名，拿到的仍是欧易官方行情。要看当前用的哪一路，页面顶部会写明。

## 3. 零成本上线（任选一种）

页面是纯静态文件（`index.html` + `assets/`），部署 = 把文件夹传上去。

**A. Cloudflare Pages（推荐，国内访问相对稳）**
1. 注册 Cloudflare → Workers & Pages → Create → Pages → Upload assets
2. 把整个文件夹拖进去 → Deploy
3. 得到 `https://xxx.pages.dev`，手机电脑都能直接打开

**B. GitHub Pages（永久免费）**
1. 新建仓库，把本目录推上去
2. Settings → Pages → Source 选 `Deploy from a branch` → `main` / 根目录
3. 访问 `https://用户名.github.io/仓库名/`
4. 仓库里已带 `.github/workflows/deploy.yml`，推上去即自动发布

**C. Vercel / Netlify**
1. 注册后 New Project → 导入仓库（或直接把文件夹拖进 Netlify Drop）
2. 框架选 Other，Build Command 留空，Output Directory 填 `.`

**D. 自己的服务器 / 对象存储**
任何能放静态文件的地方都行（Nginx、OSS、COS、七牛）。注意用 https 或 localhost 打开，`file://` 直接双击也能用，但部分浏览器会限制跨域请求。

## 4. 7×24 无人值守采集（已部署）

`.github/workflows/collect.yml` + `deploy/collect.mjs`：不需要你的电脑开机，也不需要打开网页，服务端自己跑。

- **每 15 分钟**：拉欧易全部现货 ticker（1 个请求），抽出 5 个币写入 `data/snapshot.json`
- **每小时第 0 分**：增量刷新最近 300 根 1H K 线，合并进 `data/k/<币种>.json`；首次或数据缺失时自动全量回补 12 个月（约 8800 根）
- **发布链路**：采集任务提交后，`deploy.yml` 监听它完成再发布到 Pages（用 `GITHUB_TOKEN` 提交不会触发 push，所以用 `workflow_run` 衔接）

为什么是 15 分钟而不是 5 分钟：GitHub Pages 官方软限制约每小时 10 次构建，采集→发布是 4 次/小时 + 1 次/小时 K 线，留有余量。想手动补一次，去 Actions → `Collect OKX market data` → Run workflow（可勾选全量回补）。

数据文件（12 个月、5 币）合计约 2.5MB，gzip 后约 750KB，首屏 6 个请求、5 秒左右；之后走浏览器本地缓存，秒开。

## 4.2 定时心跳：gh-heartbeat（已部署并验证）

GitHub 自带的 `schedule` 对新仓库经常不按时触发（本仓库实测前一天 0 次命中），所以加了一个外部心跳兜底：**Cloudflare Worker 用 cron 反向调用 GitHub 的 `workflow_dispatch`**，等于给 7×24 采集上了第二把锁。

- 源码：`deploy/heartbeat/index.js`、`deploy/heartbeat/wrangler.toml`
- 部署：Worker 名 `gh-heartbeat`，地址 `https://gh-heartbeat.shileicrypto.workers.dev`
- 节奏：`7,22,37,52 * * * *`（每 15 分钟，跟 GitHub 自带 cron 的 0/15/30/45 错开，数据最旧不超过 8 分钟）
- 密钥：`GITHUB_TOKEN`（只需 Actions: write）、`HEARTBEAT_KEY`（手动触发的口令）
- 接口：`/` 说明、`/run?key=…` 立即触发一次、`/status` 最近几次运行状态

实测：cron 每分钟试跑期间连续 4 分钟各触发一次采集且全部 success；改回 15 分钟后按 :07/:22/:37/:52 继续触发。同分钟撞车导致的 `git push` 失败已在 `collect.yml` 里用 `pull --rebase` + 重试修掉。

## 4.1 可选：Cloudflare Worker 边缘采集（海外网络）

`deploy/okx-proxy-worker.js` 是同一套逻辑的边缘版：Cron 每 5 分钟采集一次写进 KV，同时提供 `/snap`、`/candles`、`/status` 和欧易接口透明代理。

已按 `deploy/wrangler.toml` 部署过一版（账号 `shileinjpg@163.com`，子域 `shileicrypto`，地址 `https://okx-edge.shileicrypto.workers.dev`）。**注意**：`*.workers.dev` 在国内被 DNS 污染 + 443 阻断，本机实测不通，所以它只适合海外网络；国内访问走第 4 节那条链路。想改自己的域名或重新部署：

```bash
npm i -g wrangler
cd deploy && wrangler login && wrangler deploy
```

## 5. 页面内采集与免费额度

云端数据每 15 分钟更新一次；页面打开时还会在此基础上做一次刷新，节奏如下：

| 项目 | 默认 | 说明 |
|---|---|---|
| 价格快照 | 30 秒 | 读云端 `data/snapshot.json`（同域，不占交易所额度） |
| K 线增量 | 15 分钟 | 云端每小时更新一次，页面按 15 分钟检查重算 |
| 每日请求上限 | 20000 次 | 保护阈值，到顶自动停手，次日恢复 |

云端采集每天只花约 100 次请求、100 次仓库提交，跑在 GitHub 官方免费额度内（公开仓库 Actions 不计费，Pages 免费）。页面端的请求全部打自己的域名，不碰被墙的交易所接口。

## 6. 参数与口径

- **初始本金** 10000 USDT，可改。
- **手续费** 单边 0.1%，**滑点** 单边 0.05%，可改。
- **只做多**，目标仓位 0~100%，按信号调仓，不做杠杆、不做空。
- **胜率**按平仓的往返交易统计，未平仓不计；无平仓记录时显示「—」。
- **最大回撤**取区间内权益曲线峰谷最大跌幅。
- **综合分** = 各区间（收益% − 0.55 × |回撤%| + 交易次数微调）按权重加权。

## 7. 目录结构

```
index.html                  页面骨架
assets/style.css            iOS 质感视觉系统（浅色/深色自适应）
assets/data.js              四路数据源（云端采集/欧易/代理/Gate）、缓存、配额
assets/backtest.js          指标库、20 条规则、撮合引擎、多周期统计
assets/app.js               四大页面 + 详情浮层 + 自动刷新
data/snapshot.json          云端采集的行情快照（15 分钟一刷）
data/k/<币种>.json          云端采集的 12 个月 1H K 线（每小时一刷）
deploy/collect.mjs          采集脚本（GitHub Actions 运行）
deploy/okx-proxy-worker.js  Cloudflare Worker 边缘版（海外可选）
deploy/wrangler.toml        Worker 部署配置（KV + Cron）
.github/workflows/collect.yml 每 15 分钟采集
.github/workflows/deploy.yml  发布 Pages（推 main 或采集完成后）
```

## 8. 注意

- 所有收益都是历史回测的模拟结果，含策略选择偏差，不代表未来表现，不构成投资建议。
- 备线（Gate）与欧易在同一时刻的成交价可能差万分之几，回测结论的排序不会因此改变，但绝对数值会有细微差异。
- 回测使用 1 小时 K 线，日内更高频的规则（如 5 分钟级别）不在统计范围内。
