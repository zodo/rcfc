import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** Every key the app asks for: t("…"), tn(n, "…"), tx("…"), as written in src/. */
export function sourceKeys(dir = "src"): Map<string, { plural: boolean }> {
  const out = new Map<string, { plural: boolean }>();
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) {
        if (!p.includes("rwkv/pkg") && !p.endsWith("i18n")) walk(p);
      } else if (p.endsWith(".ts")) {
        const s = readFileSync(p, "utf8");
        const str = String.raw`"((?:[^"\\]|\\.)*)"`;
        for (const m of s.matchAll(new RegExp(String.raw`\b(t|tx)\(` + str, "g"))) out.set(JSON.parse(`"${m[2]}"`), { plural: out.get(JSON.parse(`"${m[2]}"`))?.plural ?? false });
        for (const m of s.matchAll(new RegExp(String.raw`\btn\([^,()]+(?:\([^()]*\))?[^,()]*, ` + str, "g"))) out.set(JSON.parse(`"${m[1]}"`), { plural: true });
      }
    }
  };
  walk(dir);
  return out;
}

