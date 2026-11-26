# MCPJam subscriber and conformance check

The [MCPJam](https://www.mcpjam.com) CLI (`@mcpjam/cli` 6.4.5; the Inspector it belongs to is `@mcpjam/inspector` 3.25.3) subscribing to the demo server's `order.created` events by webhook, with Outpost delivering. Observed against this demo on 2026-11-26 for all three profiles (`beta`, `draft`, `chatgpt`): subscribe, delivery (`200` to Outpost's per-message `msg_...` `webhook-id`), refresh, `gap` and `terminated` handling and unsubscribe work.

It is a separate package so the demo's own dependencies stay small. It has no code of its own: two npm scripts call the `mcpjam` binary.

## Run it

1. Start the demo server (`npm run server`) and note a token from `MCP_TOKENS`.
2. Get a public HTTPS origin that reaches the receiver. **This example can't use Event Gateway.** `mcpjam events watch` generates a signing secret for each run and has no flag to set one, and an Event Gateway `MCP_EVENTS` source holds one secret, so the source would reject MCPJam's deliveries. Use a quick tunnel:

   ```sh
   cloudflared tunnel --url http://127.0.0.1:4000
   ```

3. Install and watch:

   ```sh
   cd src/clients/mcpjam
   npm install
   MCP_TOKEN=<token> PUBLIC_URL=https://<random>.trycloudflare.com npm run watch
   ```

   `PROFILE` is `beta` (default), `draft` or `chatgpt`. `MCP_SERVER_URL` and `RECEIVER_PORT` (default `4000`) are optional.

4. In the repo root, place an order: `npm run order -- --currency USD --total 100`. MCPJam prints each occurrence as one JSON line on stdout.

## Conformance check

```sh
MCP_TOKEN=<token> PUBLIC_URL=https://<random>.trycloudflare.com PROFILE=beta npm run conformance
```

While it waits for a delivery, place an order (`npm run order`) or run one in a loop. The demo server has no tool that publishes an event, so `--trigger-tool get_order` is a no-op and the order you place is the trigger.

Observed on 2026-11-26 against the demo server and managed Outpost:

| Profile | Outcome |
|---|---|
| `beta` | passed (18 passed, 0 failed, 4 skipped) |
| `draft` | failed: `events-webhook-id-equals-event-id` and `events-consent-failure-blocks-delivery` |
| `chatgpt` | failed: the same two checks |

The `draft` and `chatgpt` profiles require `webhook-id` to equal `eventId`, which Outpost doesn't do (it sends a per-message `msg_...` id, as the `beta` profile expects). The consent check expects the draft error code `-32015`; the server returns the Beta code `-32027`.

## What to know

- **Receiver and `webhook-id`:** MCPJam's receiver accepts Outpost's `msg_...` ids under every profile (`200`). It de-duplicates by `eventId`, so a replayed delivery gets `{"duplicate":true}`.
- **Capability key:** `beta` reads only `capabilities.extensions["io.modelcontextprotocol/events"]`; `draft` and `chatgpt` read only the top-level `capabilities.events`. The demo server advertises both.
- **`Mcp-Name`:** sent on subscribe and unsubscribe under `beta` only.
- **Refresh:** MCPJam refreshes at half of the granted lifetime.
- **Behind Event Gateway:** `mcpjam events subscribe order.created --callback-url <source url> --secret-file <file holding the source's whsec_ secret>` works with an `MCP_EVENTS` source, but it only subscribes. You run the receiver.
- **Inspector UI:** the local Inspector (`npx @mcpjam/inspector`) redirected to a MCPJam sign-in page when opened on the Events tab, so it wasn't exercised.
