// The Claude connector: an MCP server over the user's words (docs/design.md
// "Claude connector"). Stateless: each call runs one of the words tools
// (worker/tools.ts, shared with the words API) on the user's events in D1.
// Who the user is comes from the OAuth token (worker/oauth.ts): its props hold
// the sync code.
import { createMcpHandler, McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import type { SqlDb } from "./sync";
import { INSTRUCTIONS, runTool, TOOLS } from "./tools";

export { MCP_DEVICE } from "./tools";

/** The MCP server for one request, acting for the user with this sync code. */
export function wordsServer(db: SqlDb, code: string): McpServer {
  const server = new McpServer({ name: "rcfc", title: "rcfc words", version: "1.0.0" }, { instructions: INSTRUCTIONS });
  for (const t of TOOLS) {
    server.registerTool(t.name, { title: t.title, description: t.description, inputSchema: t.input, annotations: t.annotations }, async (input: unknown): Promise<CallToolResult> => {
      const r = await runTool(db, code, (w) => t.run(w, input as never));
      return r.ok ? { content: [{ type: "text", text: JSON.stringify(r.out) }] } : { isError: true, content: [{ type: "text", text: r.error }] };
    });
  }
  return server;
}

/** Serve one MCP request for the user with this sync code (stateless: a fresh server per request). */
export function serveMcp(request: Request, db: SqlDb, code: string): Promise<Response> {
  return createMcpHandler(() => wordsServer(db, code)).fetch(request);
}
