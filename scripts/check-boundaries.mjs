// Fails when a domain module reaches into another module's internals, or when code contains CJK text
// outside the i18n catalogs (all user-facing copy must live in packages/i18n).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const errors = [];

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".") || name === "gen" || name === "dist" || name === "design") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
for (const file of walk(root)) {
  const rel = relative(root, file);
  if (!/\.(ts|tsx|mjs|sql|proto|css)$/.test(rel)) continue;
  const src = readFileSync(file, "utf8");
  if (CJK.test(src)) errors.push(`${rel}: CJK text outside packages/i18n/src/locales`);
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
