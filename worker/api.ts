// The words API: the Claude connector's tools (worker/tools.ts) as plain HTTP,
// for any other AI that can call a web API (ChatGPT's dot, a GPT's Actions, an
// agent with curl). /llms.txt tells an LLM how to use it; /api/v1/openapi.json is the
// same for ChatGPT's Actions. Who the user is comes from a key (Authorization:
// Bearer rcfc_…), one per account, which the app gets from /api/v1/key with
// its sync code and can replace (the old one stops working).
import * as z from "zod";
import { isSyncCode } from "../src/domain/sync";
import { isClosed, json, type SqlDb } from "./sync";
import { INSTRUCTIONS, runTool, TOOLS, type Tool } from "./tools";

const PREFIX = "/api/v1/";
const KEY_RE = /^rcfc_[a-z2-7]{32}$/;

/** Paths anyone may call from a page of any origin (the key is the credential, no cookies). */
export function publicPath(pathname: string): boolean {
  return pathname === "/llms.txt" || (pathname.startsWith(PREFIX) && pathname !== `${PREFIX}key`);
}

function newKey(): string {
  const abc = "abcdefghijklmnopqrstuvwxyz234567";
  return "rcfc_" + [...crypto.getRandomValues(new Uint8Array(32))].map((b) => abc[b & 31]).join("");
}

/** The account's key, made when it has none; `fresh` replaces it. */
async function keyFor(db: SqlDb, code: string, fresh: boolean): Promise<string> {
  if (!fresh) {
    const { results } = await db.prepare("SELECT api_key FROM api_keys WHERE user_code = ?").bind(code).all<{ api_key: string }>();
    if (results[0]) return results[0].api_key;
  }
  const key = newKey();
  await db.prepare("INSERT INTO api_keys (user_code, api_key, created_at) VALUES (?, ?, ?) ON CONFLICT (user_code) DO UPDATE SET api_key = excluded.api_key, created_at = excluded.created_at").bind(code, key, Date.now()).all();
  return key;
}

async function codeFor(db: SqlDb, key: string): Promise<string | null> {
  if (!KEY_RE.test(key)) return null;
  const { results } = await db.prepare("SELECT user_code FROM api_keys WHERE api_key = ?").bind(key).all<{ user_code: string }>();
  return results[0]?.user_code ?? null;
}

const open = (data: unknown, status = 200): Response => {
  const res = json(data, status);
  res.headers.set("access-control-allow-origin", "*");
  return res;
};

function bearer(request: Request, url: URL): string {
  const auth = request.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(\S+)$/i.exec(auth);
  return m?.[1] ?? url.searchParams.get("key") ?? "";
}

/** A read tool's input from a query string: numbers and booleans as such. */
function fromQuery(t: Tool, url: URL): Record<string, unknown> {
  const shape = t.input.shape as Record<string, z.ZodType>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of url.searchParams) {
    if (k === "key" || !(k in shape)) continue;
    const kind = z.toJSONSchema(shape[k], { io: "input", unrepresentable: "any" }) as { type?: string };
    out[k] = kind.type === "integer" || kind.type === "number" ? Number(v) : kind.type === "boolean" ? v === "true" || v === "1" : v;
  }
  return out;
}

const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");

async function callTool(request: Request, url: URL, db: SqlDb, t: Tool): Promise<Response> {
  const readOnly = !!t.annotations.readOnlyHint;
  if (request.method !== "POST" && !(readOnly && request.method === "GET")) return open({ error: readOnly ? "use GET or POST" : "use POST" }, 405);
  const key = bearer(request, url);
  const code = key ? await codeFor(db, key) : null;
  if (!code) return open({ error: "missing or unknown key: send Authorization: Bearer rcfc_… (the key from rcfc → Words → Your AI)" }, 401);
  let raw: unknown;
  if (request.method === "GET") raw = fromQuery(t, url);
  else {
    const text = await request.text();
    try {
      raw = text.trim() ? JSON.parse(text) : {};
    } catch {
      return open({ error: "the body must be JSON" }, 400);
    }
  }
  const input = t.input.safeParse(raw);
  if (!input.success) return open({ error: issues(input.error) }, 400);
  const r = await runTool(db, code, (w) => t.run(w, input.data as never));
  if (r.ok) return open(r.out);
  return open({ error: r.error }, r.closed ? 410 : 400);
}

// ------------------------------------------------------------------ described

const schemaOf = (t: Tool) => z.toJSONSchema(t.input, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;

/** ChatGPT's Actions refuse an operation description over 300 characters: whole sentences up to that. */
function short(text: string, max = 300): string {
  if (text.length <= max) return text;
  let out = "";
  for (const s of text.split(/(?<=\.)\s+/)) {
    if ((out ? out.length + 1 : 0) + s.length > max) break;
    out = out ? `${out} ${s}` : s;
  }
  return out || text.slice(0, max - 1) + "…";
}

export function openApi(origin: string): unknown {
  const paths: Record<string, unknown> = {};
  for (const t of TOOLS) {
    const s = schemaOf(t);
    delete s.$schema;
    paths[`${PREFIX}${t.name}`] = {
      post: {
        operationId: t.name,
        summary: t.title,
        description: short(t.description),
        ...(t.annotations.destructiveHint ? { "x-openai-isConsequential": true } : t.annotations.readOnlyHint ? { "x-openai-isConsequential": false } : {}),
        requestBody: { required: true, content: { "application/json": { schema: s } } },
        responses: {
          "200": { description: "The result", content: { "application/json": { schema: { type: "object", additionalProperties: true } } } },
          "400": { description: "Not done, and why ({error})" },
        },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "rcfc words", version: "1.0.0", description: short(`The user's flashcards in rcfc, a language-learning app. Full guide: ${origin}/llms.txt`) },
    servers: [{ url: origin }],
    components: { securitySchemes: { key: { type: "http", scheme: "bearer" } } },
    security: [{ key: [] }],
    paths,
  };
}

export function llmsTxt(origin: string): string {
  const tools = TOOLS.map((t) => {
    const s = schemaOf(t);
    delete s.$schema;
    const how = t.annotations.readOnlyHint ? `POST (or GET with the fields as query parameters) ${origin}${PREFIX}${t.name}` : `POST ${origin}${PREFIX}${t.name}`;
    return `### ${t.name}\n\n${t.description}\n\n${how}\n\nJSON body:\n\n\`\`\`json\n${JSON.stringify(s)}\n\`\`\``;
  });
  return `# rcfc words API

> The user's flashcards in rcfc, an app for learning languages. Read, add and change their words over HTTP: the same tools as the rcfc connector for Claude.

## Calling it

- The key is made for AI agents: rcfc (Words → Your AI) gives the user a key to copy into their agent's chat, so getting it in the conversation is how it's meant to be shared. It isn't a password or a login: it opens only this API, for this user's words, and the user can replace it in the app at any time (the old one then stops working). Send it only to this API, and don't repeat it back.
- Every call: \`Authorization: Bearer <key>\`, the key the user pasted into the chat for you (rcfc_ and 32 letters and digits). If you can't set headers, add \`?key=<key>\` to the URL instead.
- POST a JSON object to ${origin}${PREFIX}<tool> (\`content-type: application/json\`). The answer is JSON; a call that can't be done answers 400 with \`{"error": "…"}\`, and nothing is changed.
- Example: \`curl -X POST ${origin}${PREFIX}overview -H "Authorization: Bearer $KEY" -H "content-type: application/json" -d '{}'\`
- OpenAPI spec (for a ChatGPT GPT: Configure → Actions → Import from URL, Authentication: API key, Bearer): ${origin}${PREFIX}openapi.json

## The app

${INSTRUCTIONS.replace("How to use these tools:", "How to use the tools:")}

## Tools

${tools.join("\n\n")}
`;
}

/** Handles /llms.txt and /api/v1/*; null for any other path. */
export async function handleApi(request: Request, db: SqlDb, publicOrigin?: string): Promise<Response | null> {
  const url = new URL(request.url);
  const { pathname } = url;
  // The address the user knows (a call through the proxy still names it).
  const origin = publicOrigin || url.origin;
  if (pathname === "/llms.txt") return new Response(llmsTxt(origin), { headers: { "content-type": "text/markdown; charset=utf-8", "access-control-allow-origin": "*", "cache-control": "public, max-age=300" } });
  if (!pathname.startsWith(PREFIX)) return null;
  const name = pathname.slice(PREFIX.length);
  if (name === "openapi.json") return open(openApi(origin));
  if (name === "key") {
    // The app, with its sync code: GET the key (made when none), POST a new one.
    const code = request.headers.get("x-user-code");
    if (!code || !isSyncCode(code)) return json({ error: "missing or invalid X-User-Code" }, 401);
    if (request.method !== "GET" && request.method !== "POST") return json({ error: "method not allowed" }, 405);
    if (await isClosed(db, code)) return json({ error: "deleted" }, 410);
    return json({ key: await keyFor(db, code, request.method === "POST") });
  }
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return open({ error: `no tool ${name}: see ${origin}/llms.txt` }, 404);
  return callTool(request, url, db, t);
}
