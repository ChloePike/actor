// Fails when a domain module reaches into another module's internals, or when code or Markdown docs contain
// CJK text outside the i18n catalogs and the zh-CN legal texts (all user-facing copy must live in packages/i18n; docs are
// English).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const errors = [];

function* walk(dir, skip = ["design"]) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".") || name === "gen" || name === "dist" || skip.includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p, skip);
    else yield p;
  }
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
// Model-facing data: prompts and word lists the Character reply harness reads. They hold CJK on purpose (examples of
// how people text in those languages, helpline names, stop words); nothing in there is shown to users.
const MODEL_DATA = "packages/harness/src/data/";
// Legal texts shown to users, one Markdown file per document and locale; only the zh-CN ones are Chinese.
const LEGAL_ZH = "packages/i18n/src/legal/zh-CN/";
// design/ boards (*.dc.html) carry the original copy; only its Markdown docs are checked
for (const file of walk(root, [])) {
  const rel = relative(root, file);
  if (rel.startsWith(MODEL_DATA) || rel.startsWith(LEGAL_ZH)) continue;
  if (rel.endsWith(".md") && CJK.test(readFileSync(file, "utf8"))) errors.push(`${rel}: CJK text in docs (docs are English)`);
}
for (const file of walk(root)) {
  const rel = relative(root, file);
  if (!/\.(ts|tsx|mjs|sql|proto|css)$/.test(rel)) continue;
  const src = readFileSync(file, "utf8");
  if (CJK.test(src)) errors.push(`${rel}: CJK text outside packages/i18n/src/locales`);
  if (rel.startsWith("apps/admin/src/")) {
    for (const [, spec] of src.matchAll(/(?:from|import)\s+"(@app\/ui[^"]*)"/g)) {
      if (spec !== "@app/ui/tokens.css") errors.push(`${rel}: imports ${spec} (the console has its own components in apps/admin/src/ui)`);
    }
  }
  const m = rel.match(/^packages\/domain\/src\/([^/]+)\//);
  if (m) {
    for (const [, spec] of src.matchAll(/from "(\.\.\/[^"]+)"/g)) {
      const target = spec.split("/")[1];
      if (target !== m[1] && !spec.endsWith("/index.ts") && !spec.startsWith("../context.ts")) errors.push(`${rel}: imports ${spec} (use the module's index.ts)`);
    }
  }
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("boundaries ok");
