# @app/domain

业务模块。每个模块一个目录，对外只暴露 `index.ts`。

规则（`pnpm check:boundaries` 会检查）：
- 模块之间只能 import 对方的 `index.ts`（即 `@app/domain/<模块>`），不能伸手进别人的内部文件
- 模块不认识 Hono、Durable Object、Queue：它们只拿到 `Ctx`（数据库会话、任务总线、配置、端口）
- 需要实时推送时调用 `ctx.realtime`（接口），由 Worker 层注入实现
