# MCP server

`<your instance>/api/mcp` is a Model Context Protocol server, so agents such as Claude Code and Codex can work with drafts and the publish queue using your personal API key. Generate one in **Settings → API & MCP**, where you will also find the setup below with your own URL filled in. Scheduling and publishing need a signed-in human session: an API key is refused on those tools.

## Connect a client

Give an agent a Read-only key unless it needs to change drafts, and keep the key in an environment variable. Never commit a real key. A key cannot schedule or publish, whatever its scope.

### Claude Code

Add this to `.mcp.json` and set `COGSEND_API_KEY` in your environment before starting Claude Code:

```json
{
	"mcpServers": {
		"cogsend": {
			"type": "http",
			"url": "https://cogsend.example.com/api/mcp",
			"headers": { "Authorization": "Bearer ${COGSEND_API_KEY}" }
		}
	}
}
```

### Codex

Add this to `~/.codex/config.toml`:

```toml
[mcp_servers.cogsend]
url = "https://cogsend.example.com/api/mcp"
bearer_token_env_var = "COGSEND_API_KEY"
default_tools_approval_mode = "prompt"
```

### Other clients

Point the client at the same URL over Streamable HTTP and send the key as `Authorization: Bearer <key>`. Whether a client expands an environment variable in its config varies, so check its documentation.

To try the connection, list the tools with MCP Inspector:

```sh
npx @modelcontextprotocol/inspector --cli "https://cogsend.example.com/api/mcp" \
  --transport http \
  --protocol-era modern \
  --method tools/list \
  --header "Authorization: Bearer $COGSEND_API_KEY"
```

## Tools

| Tools                                                                                                                                                                     | Key needed   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `list_connections`, `list_drafts`, `get_draft`, `list_queue`, `validate_post`, `list_media`, `get_draft_share`, `get_insights`                                            | Read-only    |
| `create_draft`, `update_draft`, `duplicate_draft`, `delete_draft`, `set_draft_variant`, `delete_draft_variant`, `reuse_media`, `create_draft_share`, `revoke_draft_share` | Read + write |

`schedule_draft`, `publish_draft`, `retry_delivery`, `reschedule_delivery` and `cancel_delivery` are listed, and each one returns a tool error for an API key. Sending a post, or changing when it goes out, needs a signed-in session in the web UI. Once a draft has a scheduled, pending, or in-flight delivery, `update_draft`, `set_draft_variant`, `delete_draft_variant`, `reuse_media` and `delete_draft` also return a tool error for an API key, so the key cannot change the text or media that delivery will send, or delete the draft and cancel it. `duplicate_draft` stays allowed and the copy has no schedule. `create_draft` and `update_draft` take an optional `proposedAt` (ISO datetime). It is stored on the draft and is not a schedule. A draft with no delivery left to send stays editable by a key.

Media uploads, settings, account and provider management, key management, scheduler administration and the internal publish endpoint are not exposed, and neither are prompts, resources or sampling. Existing media already attached to your posts can be listed with `list_media` and attached to another draft with `reuse_media`.

## Agent skill

This repository ships an agent skill at `.agents/skills/cogsend/SKILL.md` for coding agents that load skills automatically (such as Codex, Cursor, OpenCode and Gemini CLI). It documents the MCP workflows, safety rules and REST API fallback.

## Before an agent publishes

An agent cannot publish. `publish_draft`, `schedule_draft`, `retry_delivery`, `reschedule_delivery` and `cancel_delivery` answer a tool error unless the caller is a signed-in human session, and this server only accepts an API key, so those tools do not send. The person sends or schedules from the web UI. `create_draft_share` makes a draft readable without signing in to anyone with its link. Set your client to ask before it runs tools that write, and check the content before you approve one.

CogSend marks `update_draft`, `set_draft_variant`, `delete_draft`, `delete_draft_variant`, `reuse_media`, `create_draft_share`, `revoke_draft_share`, `publish_draft`, `schedule_draft`, `cancel_delivery`, `retry_delivery` and `reschedule_delivery` as destructive, and `publish_draft` and `retry_delivery` as reaching outside CogSend. Those marks are hints. The session check is what actually refuses a key.

## How requests work

- The server is stateless Streamable HTTP over `POST`, and answers JSON. `GET` and `DELETE` answer **405**.
- It accepts only a personal key as `Authorization: Bearer`. Cookies, `X-API-Key`, `API_TOKEN`, scheduler credentials and keys in the URL are refused.
- Tool results carry a text summary and structured data.
- `ping` is not implemented, so a client that sends one can get JSON-RPC `-32601` or an HTTP 404.

If Cloudflare Access protects the instance, also send `CF-Access-Client-Id` and `CF-Access-Client-Secret` from your environment. [Cloudflare Access](access.md#the-paths-it-has-to-let-through) covers clients that cannot send them.
