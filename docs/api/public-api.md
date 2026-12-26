# Public API

最終更新: 2026-12-18

The `/v1` API uses bearer tokens with `read` and `write` scopes. Each token is bound to one or more active Vyline accounts (an allowlist); it cannot list or access accounts outside that list.

## Create a token

Set `VYLINE_API_ADMIN_SECRET` before starting the backend. Use HTTPS whenever the API is reachable beyond loopback, typically by placing it behind a trusted TLS reverse proxy.

```bash
curl -X POST https://vyline.example/v1/tokens \
  -H "Authorization: Bearer $VYLINE_API_ADMIN_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"name":"my-bot","accountIds":["<active-account-id>"],"scopes":["read"]}'
```

The plaintext token is returned once. Store it in a secret manager. Choose `read` unless the integration must send messages; `write` grants message sending for the bound accounts. `accountIds` accepts more than one account; list every account the integration may touch.

```bash
curl https://vyline.example/v1/accounts/<active-account-id>/getMessageBoxes \
  -H "Authorization: Bearer $VYLINE_API_TOKEN"
```

Tokens created before account binding have no account and are rejected by account routes. Create a replacement token with an explicit `accountIds` list, then revoke the old token through `DELETE /v1/tokens/{token}`.

The token store keeps only a SHA-256 digest. The administrator secret is separate from API tokens and must not be reused as an API bearer token.

## MCP over HTTP

The same read-only tools as the stdio MCP server are served over Streamable
HTTP at `/mcp`, authenticated with the same `/v1` bearer tokens. A token
needs the `read` scope, and tools can only reach the accounts bound to that
token. Requests are rate limited per token (300 requests/minute), and
browser `Origin` headers are restricted to the Vyline host itself (or
`VYLINE_CORS_ORIGIN`).

Client configuration (for example Claude Code or any MCP client with a
remote HTTP transport):

```json
{
  "mcpServers": {
    "vyline": {
      "type": "http",
      "url": "https://vyline.example/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

The stdio server (`bun run mcp`) remains available for local clients
and needs no token.
