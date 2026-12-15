# @app/domain

Business modules. One directory per module; each exposes only `index.ts`.

Rules (checked by `pnpm check:boundaries`):
- Modules may only import each other's `index.ts` (i.e. `@app/domain/<module>`), never reach into another module's internal files
- Modules know nothing about Hono, Durable Objects or Queues: they only receive a `Ctx` (database sessions, job bus, config, ports)
- When realtime push is needed, call `ctx.realtime` (an interface); the Worker layer injects the implementation
