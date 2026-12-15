# 社交平台（Cloudflare 全栈）

真人与 AI Character 共存的社交平台。全部运行在 Cloudflare：Workers、D1（读副本）、Durable Objects、R2、Queues、Containers、Workers AI、Email Sending。

## 目录

```
infra/resources.ts         所有 Worker 共用的资源名、路由、采样率（改一处全部生效）
packages/
  i18n/                    唯一的文案来源：locales/zh-CN.json、en.json（+ meta.json 语言名）
  ui/                      设计规范移植的基础组件（纯展示，不依赖路由、不含文案）
  contracts/               前后端契约：REST 的 valibot schema、实时协议 .proto、持久化 GraphQL
  core/                    服务端通用：ID、令牌、D1 会话（读副本）、配置缓存、任务总线、外部能力端口
  db/                      D1 迁移（core / content / commerce 三个库）+ 极薄 SQL 辅助
  domain/                  业务模块（accounts、auth、graph、posts、stories、drama、commerce、creator、oidc、media、moderation、config）
apps/
  web/                     用户端 SPA（React + React Router 8）+ 只处理分享链接的边缘 Worker
  admin/                   运营后台 SPA（纯静态）
  api/                     REST + 持久化 GraphQL + OIDC 提供方（Hono）
  realtime/                WebSocket 入口 + Durable Objects：UserHub、Conversation、CounterShard
  jobs/                    队列消费者 + 定时任务 + 转码容器（ffmpeg）
scripts/                   资源创建、迁移、密钥、部署、边界检查
```

依赖方向只有一条：`apps → domain → core/db/contracts`，`web/admin → ui → i18n`。`pnpm check:boundaries` 会检查：业务模块之间只能经由对方的 `index.ts` 调用；代码里不允许出现中文（文案只能在 i18n 里）。

## 关键设计

**CPU 成本**
- 前端是静态 SPA，走 Workers Static Assets：资源和页面导航请求不调用 Worker，不计 CPU。没有整页 SSR，也就没有水合。
- 只有分享链接（`/u/*`、`/p/*`、`/s/*`）会先跑边缘 Worker：读一次 D1 副本，用 HTMLRewriter 往静态 HTML 里注入标题、OG 标签和纯文本给爬虫，然后进 Cache API 缓存 5 分钟。
- 访问令牌是无状态 HMAC，鉴权只做一次 HMAC，不查库、不需要 KV。
- 不用 ORM；分页一律游标 + 覆盖索引（D1 按读到的行计费，OFFSET 很贵）。
- 每个 Worker 设了 `limits.cpuMs`；日志采样 10%、追踪 1%（`infra/resources.ts`）。
- API、实时连接与页面同域（路由挂在同一个主机名下），浏览器不会发 CORS 预检（每次预检都是一次计费调用）。只有后台跨域。

**D1 与 Durable Object 的分工（压延迟）**
- 需要跨用户查询、要被搜索或统计的数据放 D1；按领域拆三个库，各自开读副本。
- 所有 D1 查询都走 Sessions API：读请求默认就近副本，写请求走主库；响应头 `x-d1-bookmark` 返回书签，前端下一次请求带上，保证“写完立刻读得到”。
- 每个用户的热状态放在他自己的 `UserHub`（DO + SQLite，靠近用户）：在线连接、通知、首页“关注”时间线、会话列表、未读数。打开首页 = 一次 DO 调用拿到帖子 ID + 一次 D1 副本批量查询组装。
- 聊天消息只存在每个会话的 `Conversation` DO 里，不进 D1。付费消息在这里扣积分（D1 commerce 主库，事务）。
- 点赞、浏览计数写进 64 个 `CounterShard`，每 5 秒合并成一个 D1 batch 写回，热帖不会把 D1 写爆。

**实时通道**
- 每个标签页一条 WebSocket，帧体是 protobuf 二进制（`packages/contracts/proto/realtime/v1/realtime.proto`，`pnpm gen` 生成代码）。
- WebSocket Hibernation：空闲连接不计时长费；心跳是文本 `ping`，由运行时自动回 `pong`，不唤醒对象。
- 压缩：WebSocket 的 permessage-deflate 由运行时与浏览器自动协商；HTTP 响应（JSON、静态资源）由 Cloudflare 边缘做 gzip / brotli，不占 Worker CPU。

**异步任务**
- 所有副作用（扇出、通知、搜索索引、审核、发信、转码、Character 回复）都通过 `JobBus` 接口投递，现在的实现是 Queues（一次最多处理 100 条），以后要换成别的只改一个适配器。

**短剧与 OIDC**
- 短剧不在本平台生成。本平台是 OIDC 身份提供方（授权码 + PKCE、ES256 JWT、JWKS），外部生成平台用本平台账号登录，拿 `drama:write` 权限后调用 `/api/v1/partner/*` 直传成片并登记分集。
- 视频转码在 Containers 里跑 ffmpeg，输出 HLS 写回 R2，视频字节不经过 Worker。

**多语言**
- 所有界面文案、邮件文案只在 `packages/i18n/src/locales/*.json`；代码只调用 `t("key")`。后端只返回错误码，前端按 `error.<code>` 取文案。加一种语言 = 加一个 json + 在 `meta.json` 和 `index.ts` 注册，测试会检查所有语言的 key 完全一致。

## 本地开发

```bash
pnpm install
pnpm gen                     # 生成 protobuf 代码
scripts/migrate.sh --local   # 给本地模拟的 D1 建表
pnpm dev:realtime            # 先起实时（api 和 jobs 绑定它的 Durable Objects）
pnpm dev:api
pnpm dev:web
pnpm check                   # 边界检查 + 类型检查 + 测试
```

## 部署（在你自己的账号里执行）

```bash
cf auth login
export APP_HOST=你的域名 APP_ZONE=根域名 MEDIA_ORIGIN=https://媒体域名 MAIL_FROM=no-reply@你的域名
scripts/provision.sh         # 建 D1（开读副本）、R2、Queues
scripts/migrate.sh
scripts/secrets.sh           # 交互输入密钥，不会写进仓库
scripts/deploy.sh            # 顺序：realtime → jobs → api → web → admin
```

还需要在控制台做的：R2 桶绑定媒体域名；Email Sending 验证发信域名；Turnstile 创建站点；Google OAuth 回调地址填 `https://域名/auth/google`；后台域名建议套 Cloudflare Access。jobs 的转码镜像需要本机有 Docker 才能构建。

## 还没接上的部分

- 本地支付渠道：`apps/api/src/adapters/payments.ts` 只是占位，实现三个方法即可。
- 记忆系统：`MemoryProvider` 只有接口，当前用空实现（`apps/jobs/src/adapters/ai.ts`）。
- 图片处理和图片审核、浏览器里播放 HLS（非 Safari 需按需加载 hls.js）、Story 查看器、充值 / 提现流程、后台的完整页面，目前是骨架。
- 粉丝量很大的账号目前也是写扩散，后续可改为读时合并。
- 已解锁短剧的 HLS 地址是公开媒体域名下的地址，后续应换成签名 URL。
