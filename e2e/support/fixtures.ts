import { test as base, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { account, type AccountSpec, type Session, staffSession } from "./auth.ts";
import { clientIp, PREFIX, RUN } from "./env.ts";

/** Turnstile is not reachable offline; the dev keys always pass, so a stub that hands out a token is equivalent. */
const TURNSTILE_STUB = "window.turnstile={render:(el,o)=>{window.turnstile.reset=()=>setTimeout(()=>o.callback('XXXX.DUMMY.TOKEN.XXXX'),50);window.turnstile.reset();return 'w'},remove(){}};";

export async function newContext(browser: Browser, opts: { locale?: string; viewport?: { width: number; height: number } } = {}): Promise<BrowserContext> {
  const context = await browser.newContext({ locale: opts.locale ?? "en-US", viewport: opts.viewport ?? { width: 1280, height: 860 }, extraHTTPHeaders: clientIp() });
  await context.route("https://challenges.cloudflare.com/**", (r) => r.fulfill({ contentType: "text/javascript", body: TURNSTILE_STUB }));
  // Media URLs point at a host nothing serves locally; answer at once instead of waiting for DNS.
  await context.route(/^https?:\/\/media\.example\.com\//, (r) => r.fulfill({ status: 404, body: "" }));
  await context.addInitScript((l) => {
    if (!localStorage.getItem("locale")) localStorage.setItem("locale", l);
  }, opts.locale === "zh-CN" ? "zh-CN" : "en");
  return context;
}

type As = (who: Session, opts?: { locale?: string; viewport?: { width: number; height: number } }) => Promise<Page>;

interface Fixtures {
  /** A page in a new context signed in as `who` (app or, for a staff session, admin console). */
  as: As;
  /** A stable account by key, created on first use. */
  user: (key: string, spec?: Omit<AccountSpec, "key">) => Promise<Session>;
  staff: () => Promise<Session>;
  /** Unique name for things a test creates. */
  uniq: (label: string) => string;
}

let n = 0;

export const test = base.extend<Fixtures>({
  // The default `page` is signed out, with the same stubs as the signed-in ones.
  context: async ({ browser }, use) => {
    const ctx = await newContext(browser);
    await use(ctx);
    await ctx.close();
  },
  as: async ({ browser }, use) => {
    const opened: { ctx: BrowserContext; who: Session }[] = [];
    await use(async (who, opts) => {
      const ctx = await newContext(browser, opts);
      await who.attach(ctx);
      opened.push({ ctx, who });
      return ctx.newPage();
    });
    for (const { ctx, who } of opened) {
      await who.capture(ctx);
      await ctx.close();
    }
  },
  user: async ({}, use) => {
    await use((key, spec) => account({ key, ...spec }));
  },
  staff: async ({}, use) => {
    await use(() => staffSession());
  },
  uniq: async ({}, use) => {
    await use((label) => `${label}${RUN}${(n++).toString(36)}`.toLowerCase());
  },
});

export { expect, PREFIX };
