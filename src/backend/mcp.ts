import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { closeVylineMcpSessions, createVylineMcpServer } from "./mcp/server.js";

// Keep application logs on stderr; stdout belongs exclusively to MCP JSON-RPC.
process.env.VYLINE_MCP = "1";

const handle = serveStdio(() => createVylineMcpServer({ closeOnServerClose: true }), {
  onerror: (error) => console.error("Vyline MCP transport error:", error.message),
});

process.once("SIGINT", () => {
  void handle.close().then(closeVylineMcpSessions);
});
process.once("SIGTERM", () => {
  void handle.close().then(closeVylineMcpSessions);
});
