import { stripFences, type ModelProvider } from "@app/model";
import * as v from "valibot";
import { config, perConfig } from "../config";
import { fill } from "../fill";
import promptMd from "../data/prompts/safety/crisis-country.md?raw";
import type { ChatLine } from "../types";
import { HELPLINES } from "./helplines";

// Which country's crisis line a character gives. No one signal is right alone: the connection's country is wrong
// behind a VPN, what they said in a chat goes stale after a trip or was misread, the time zone is shared by
// neighbours. One small model call weighs them, only on a turn about self-harm (or its check-in). When it is unsure,
// late or unreadable, or names a country with no line on file, the answer is null and the character gives 112 and
// findahelpline.com (`crisisLineHint`). Nothing looks past a VPN.

/** The account's signals. */
export interface Whereabouts {
  /** Read by the classifier from a text (harness/labels.ts), and when. */
  stated_country: string | null;
  stated_country_at: string | null;
  /** Cloudflare's country for their latest session. */
  country: string | null;
  timezone: string;
  /** Their last Accept-Language header, when kept. */
  languages: string | null;
  locale: string | null;
}

const Answer = v.object({ said: v.optional(v.string(), ""), c: v.string(), p: v.number() });

// Byte for byte the same on every call, so the provider serves it from cache; only the signals come after it.
const system = perConfig(() => fill(promptMd, { fadeDays: config.safety.statedCountryFadeDays }));
const TEXTS = 8;
const TEXT_CHARS = 200;

function signals(u: Whereabouts, recent: ChatLine[], now: Date): string {
  const days = u.stated_country_at ? Math.max(0, Math.floor((now.getTime() - Date.parse(u.stated_country_at)) / 86400_000)) : null;
  const said = !u.stated_country ? "nothing" : `${u.stated_country}, ${days === null ? "long ago" : days === 0 ? "today" : `${days} days ago`}`;
  const texts = recent.filter((l) => l.isUser && l.body.trim()).slice(-TEXTS).map((l) => `- ${l.body.slice(0, TEXT_CHARS).replace(/\s+/g, " ")}`);
  return [
    `Said: ${said}`,
    `Connection: ${u.country ?? "unknown"}`,
    `Time zone: ${u.timezone}`,
    `Browser languages: ${u.languages ?? "unknown"}`,
    `App language: ${u.locale ?? "unknown"}`,
    "Their recent texts:",
    ...(texts.length ? texts : ["(none)"]),
  ].join("\n");
}

/** The country whose line to give (always one in `HELPLINES`), or null for the fallback. Never throws. */
export async function crisisCountry(model: ModelProvider, u: Whereabouts, recent: ChatLine[], now: Date): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer in ${config.safety.crisisCountryTimeoutMs} ms`)), config.safety.crisisCountryTimeoutMs)));
  try {
    const out = await Promise.race([
      model.complete({ purpose: "locate", json: true, temperature: 0, maxTokens: 30, messages: [{ role: "system", content: system() }, { role: "user", content: signals(u, recent, now) }] }),
      late,
    ]);
    const { said, c, p } = v.parse(Answer, JSON.parse(stripFences(out.text)));
    const country = c.toUpperCase();
    const given = !!HELPLINES[country] && p >= config.safety.crisisCountryMinConfidence;
    console.log("crisis country", JSON.stringify({ said, country, p, given }));
    return given ? country : null;
  } catch (e) {
    // 112 and the directory still go out, so they are never left without a number.
    console.log("crisis country: fell back to 112", String(e));
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
