// A word's notes. POST /api/summary {from, to, word, translation} answers a
// Summary (src/domain/summary.ts). With `stream: true` it answers NDJSON
// (`SummaryLine`): the notes so far, a whole line at a time, then all of them;
// streamed, the model runs without a JSON mode (with one the reply comes
// whole), and a reply that doesn't parse is asked once more with it. Kept in R2 by language pair and words, so
// the same word costs nothing the second time, for anyone. LLM calls share the
// pictures' daily neuron cap (ai_budget): past it 429, never a bill. Without
// an AI binding (local dev) it answers a recognisable placeholder.
import { clean } from "../src/domain/fill";
import { budgetDay, DEFAULT_DAILY_NEURONS, secondsToReset } from "../src/domain/pictures";
import { devSummary, fitSummary, neuronsFor, parseSummary, SUMMARY_MODEL, SUMMARY_SCHEMA, summaryKey, summaryMessages, summaryRequestOk, summarySoFar, summarySteps, type Summary, type SummaryLine, type SummaryRequest } from "../src/domain/summary";
import { isSyncCode } from "../src/domain/sync";
import { isCloze } from "../src/domain/cloze";
import { streamChat, type FillEnv } from "./fill";
import { reserve, type AiRunner } from "./pictures";
import { json } from "./sync";

const LANG_RE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;

function parseRequest(body: unknown): SummaryRequest | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const r: SummaryRequest = {
    from: typeof b.from === "string" ? b.from : "",
    to: typeof b.to === "string" ? b.to : "",
    word: typeof b.word === "string" ? clean(b.word) : "",
    translation: typeof b.translation === "string" ? clean(b.translation) : "",
    in: typeof b.in === "string" ? b.in : typeof b.from === "string" ? b.from : "",
  };
  return LANG_RE.test(r.from) && LANG_RE.test(r.to) && summaryRequestOk(r) ? r : null;
}

function chatInput(model: string, r: SummaryRequest, stream: boolean): Record<string, unknown> {
  // A sentence card's explanation thinks first: without, DeepSeek wrote wrong
  // rules and ungrammatical examples for 3 of 4 test sentences; with, none
  // (15-35 s, mostly downloaded ahead).
  const think = isCloze(r.word);
  const input: Record<string, unknown> = {
    messages: summaryMessages(r),
    max_tokens: !think && (model.includes("deepseek") || model.includes("gemma-4")) ? 1200 : 6000, // models that think spend tokens before answering
    temperature: 0.2,
  };
  if (stream) input.stream = true;
  else input.response_format = { type: "json_schema", json_schema: { name: "notes", schema: SUMMARY_SCHEMA } };
  if (think) return input;
  // Thinking off where it can be: slower, and no better at a dictionary entry.
  if (model.includes("gemma-4") || model.includes("deepseek")) input.chat_template_kwargs = { enable_thinking: false, thinking: false };
  else if (model.includes("gpt-oss")) input.reasoning = { effort: "low" };
  return input;
}

async function ask(ai: AiRunner, model: string, r: SummaryRequest): Promise<Summary | null> {
  const res = (await ai.run(model, chatInput(model, r, false))) as { response?: unknown; choices?: { message?: { content?: unknown } }[] };
  return fitSummary(parseSummary(res.response ?? res.choices?.[0]?.message?.content), r);
}

/** NDJSON answer: `run` writes lines with `send`; whatever it throws ends the answer with an error line. */
function ndjson(run: (send: (line: SummaryLine) => Promise<void>) => Promise<void>): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  const send = (line: SummaryLine) => writer.write(enc.encode(JSON.stringify(line) + "\n"));
  void (async () => {
    try {
      await run(send);
    } catch (e) {
      await send({ error: `summary failed: ${e instanceof Error ? e.message : String(e)}` }).catch(() => {});
    } finally {
      await writer.close().catch(() => {});
    }
  })();
  return new Response(readable, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
}

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

/**
 * A word's notes kept in R2 (shared by everyone asking for the same word,
 * languages and model), made now if not there yet and today's spending allows
 * under `cap`: the nightly job's way (worker/night.ts). False when not made.
 */
export async function makeSummary(ai: AiRunner, r: SummaryRequest, env: FillEnv, cap: number): Promise<"kept" | "made" | "limit" | "failed"> {
  const key = await summaryKey(r);
  if (await env.MEDIA.get(key)) return "kept";
  if (!(await reserve(env.DB, budgetDay((env.now ?? Date.now)()), neuronsFor(r), cap))) return "limit";
  const summary = await ask(ai, SUMMARY_MODEL, r).catch(() => null);
  if (!summary) return "failed";
  await env.MEDIA.put(key, JSON.stringify(summary), { httpMetadata: { contentType: "application/json" } });
  return "made";
}

/** Handles /api/summary; null for any other path. Same environment as fills. */
export async function handleSummary(request: Request, env: FillEnv): Promise<Response | null> {
  if (new URL(request.url).pathname !== "/api/summary") return null;
  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
  const code = request.headers.get("x-user-code");
  if (!code || !isSyncCode(code)) return json({ error: "missing or invalid X-User-Code" }, 401);
  const body = await request.json().catch(() => null);
  const r = parseRequest(body);
  if (!r) return json({ error: "from, to, word and translation (≤120 characters) are required" }, 400);
  const stream = (body as { stream?: unknown }).stream === true;
  if (!env.AI) {
    const dev = devSummary(r);
    if (!stream) {
      if (env.devDelay) await sleep(env.devDelay);
      return json(dev);
    }
    // Streamed like a real one: a line at a time.
    return ndjson(async (send) => {
      await sleep((env.devDelay ?? 0) * 0.6);
      for (const part of summarySteps(dev)) {
        await send({ part });
        await sleep((env.devDelay ?? 0) * 0.12);
      }
      await send({ summary: dev });
    });
  }

  const asked = (body as { model?: unknown }).model;
  const model = !env.production && typeof asked === "string" && asked.startsWith("@cf/") ? asked : SUMMARY_MODEL;
  const key = await summaryKey(r, model);
  const kept = await env.MEDIA.get(key);
  if (kept) {
    const summary = (await new Response(kept.body).json()) as Summary;
    return stream ? ndjson((send) => send({ summary })) : json(summary);
  }

  const now = (env.now ?? Date.now)();
  if (!(await reserve(env.DB, budgetDay(now), neuronsFor(r), env.budget ?? DEFAULT_DAILY_NEURONS))) {
    const wait = secondsToReset(now);
    return new Response(JSON.stringify({ error: "daily AI limit reached", retry_after: wait }), {
      status: 429,
      headers: { "content-type": "application/json", "cache-control": "no-store", "retry-after": String(wait) },
    });
  }
  if (stream)
    return ndjson(async (send) => {
      let sent = "";
      const text = await streamChat(env.AI!, model, chatInput(model, r, true), (t) => {
        const part = fitSummary(summarySoFar(t), r);
        const k = part ? JSON.stringify(part) : "";
        if (part && k !== sent) {
          sent = k;
          void send({ part });
        }
      });
      const summary = fitSummary(parseSummary(text), r) ?? (await ask(env.AI!, model, r)); // once more, in JSON mode
      if (!summary) return send({ error: "summary failed: empty reply" });
      await env.MEDIA.put(key, JSON.stringify(summary), { httpMetadata: { contentType: "application/json" } });
      await send({ summary });
    });
  let summary: Summary | null;
  try {
    summary = await ask(env.AI, model, r);
  } catch (e) {
    return json({ error: `summary failed: ${e instanceof Error ? e.message : String(e)}` }, 502);
  }
  // Nothing usable is not kept: next time may do better.
  if (!summary) return json({ error: "summary failed: empty reply" }, 502);
  await env.MEDIA.put(key, JSON.stringify(summary), { httpMetadata: { contentType: "application/json" } });
  return json(summary);
}
