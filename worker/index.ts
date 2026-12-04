// API Worker. Static assets (the PWA) are served by the assets binding; only
// /api/*, /llms.txt and the Claude connector's paths (/mcp, /oauth/*, OAuth
// discovery) reach this code (see run_worker_first in wrangler.jsonc).
import { handleApi } from "./api";
import { preflight, withCors } from "./cors";
import { handleFill } from "./fill";
import { handleOAuth } from "./oauth";
import { handlePictures, type AiRunner } from "./pictures";
import { handleSummary } from "./summary";
import { handleSync, json } from "./sync";
import { handleTts } from "./tts";
import { night } from "./night";

async function health(env: Env): Promise<Response> {
  const checks: Record<string, string> = {};
  let ok = true;
  try {
    const row = await env.DB.prepare("SELECT count(*) AS n FROM events").first<{ n: number }>();
    checks.d1 = `ok (${row?.n ?? 0} events)`;
  } catch (e) {
    ok = false;
    checks.d1 = `error: ${(e as Error).message}`;
  }
  try {
    const key = "_health/ping";
    const stamp = String(Date.now());
    await env.MEDIA.put(key, stamp);
    const back = await (await env.MEDIA.get(key))?.text();
    if (back !== stamp) throw new Error("read-back mismatch");
    checks.r2 = "ok";
  } catch (e) {
    ok = false;
    checks.r2 = `error: ${(e as Error).message}`;
  }
  checks.ai = "AI" in env ? "bound" : "not bound";
  checks.tts = (env as { AZURE_SPEECH_KEY?: string }).AZURE_SPEECH_KEY ? "key set" : "no key (browser voice)";
  return json({ ok, env: env.APP_ENV, version: env.CF_VERSION_METADATA?.id ?? null, checks }, ok ? 200 : 500);
}

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/api/health") return health(env);
  const oauth = await handleOAuth(request, env, ctx);
  if (oauth) return oauth;
  const budget = Number(env.PICTURE_NEURONS_PER_DAY) || undefined;
  return (
    (await handleApi(request, env.DB, env.PUBLIC_ORIGIN)) ??
    (await handleSync(request, env.DB)) ??
    (await handlePictures(request, { DB: env.DB, MEDIA: env.MEDIA, AI: env.AI as AiRunner | undefined, budget, production: env.APP_ENV === "production", devDelay: env.APP_ENV === "dev" ? Number((env as { DEV_PICTURE_DELAY_MS?: string }).DEV_PICTURE_DELAY_MS ?? 900) : 0 })) ??
    (await handleFill(request, { DB: env.DB, MEDIA: env.MEDIA, AI: env.AI as AiRunner | undefined, budget, production: env.APP_ENV === "production", devDelay: env.APP_ENV === "dev" ? Number((env as { DEV_FILL_DELAY_MS?: string }).DEV_FILL_DELAY_MS ?? 900) : 0 })) ??
    (await handleSummary(request, { DB: env.DB, MEDIA: env.MEDIA, AI: env.AI as AiRunner | undefined, budget, production: env.APP_ENV === "production", devDelay: env.APP_ENV === "dev" ? Number((env as { DEV_FILL_DELAY_MS?: string }).DEV_FILL_DELAY_MS ?? 900) : 0 })) ??
    (await handleTts(request, { DB: env.DB, MEDIA: env.MEDIA, AZURE_SPEECH_KEY: (env as { AZURE_SPEECH_KEY?: string }).AZURE_SPEECH_KEY, AZURE_SPEECH_REGION: env.AZURE_SPEECH_REGION, budget: Number(env.TTS_CHARS_PER_MONTH) || undefined })) ??
    json({ error: "not found" }, 404)
  );
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    return preflight(request, env.PUBLIC_ORIGIN) ?? withCors(request, await route(request, env, ctx), env.PUBLIC_ORIGIN);
  },
  /** Production's cron (wrangler.jsonc triggers): the day's leftover free neurons on pictures and notes. */
  async scheduled(_event, env, ctx): Promise<void> {
    if (!env.AI) return;
    ctx.waitUntil(night(env.AI as AiRunner, pictureEnv(env)).then((r) => console.log("night", JSON.stringify(r))));
  },
} satisfies ExportedHandler<Env>;

function pictureEnv(env: Env) {
  return { DB: env.DB, MEDIA: env.MEDIA, budget: Number(env.PICTURE_NEURONS_PER_DAY) || undefined, production: env.APP_ENV === "production" };
}
