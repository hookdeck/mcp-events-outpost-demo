# TanStack AI subscriber

> Needs `@tanstack/ai-mcp` 1.3.3 or later. With 1.3.1 the receiver answers `400` to every event and `onEvent` never runs. It is not part of the root scripts, type check or tests.

[TanStack AI](https://tanstack.com/ai)'s MCP client (`@tanstack/ai-mcp`) subscribing to the demo server's `order.created` events by webhook, with Outpost delivering.

It is a separate package so the demo's own dependencies stay small.

## Run it

1. Start the demo server (`npm run server`) and note a token from `MCP_TOKENS`.
2. Get a public HTTPS callback for the receiver. In Event Gateway, create a source of type `MCP_EVENTS` (only that type answers Outpost's verification challenge) with a `whsec_` signing secret, then forward it to the receiver:

   ```sh
   hookdeck listen 4000 <source-name>
   ```

   If `hookdeck listen` is logged in to a different project from the one the source is in, Event Gateway accepts the requests but forwards nothing. Pass `--hookdeck-config` for the right project.

3. Install and run:

   ```sh
   cd src/clients/tanstack-ai
   npm install
   MCP_TOKEN=<token> npm start -- --callback-url https://hkdk.events/<source-id> --secret whsec_...
   ```

   Optional: `--currency USD`, `--high-value`, `--ttl-ms 60000`. `MCP_SERVER_URL` (default `http://localhost:3000/mcp`) and `RECEIVER_PORT` (default `4000`) come from the environment or the repo's `.env`. All three examples default to `RECEIVER_PORT` 4000, so set `RECEIVER_PORT` if another example is running.

4. In the repo root, place an order: `npm run order -- --currency USD --total 100`. The subscriber prints the occurrence.

## What was observed

Against this demo on 30 Nov 2026 (managed Outpost, `Outpost/1.11.1`, Event Gateway `MCP_EVENTS` source and `hookdeck listen`):

| `@tanstack/ai-mcp` | Result |
|---|---|
| 1.3.1 | Subscribe works. Every delivery gets `400` (`Event does not match the subscription`), because the receiver requires `webhook-id` to equal `eventId`. |
| 1.3.3 | Subscribe works, and one `order.created` delivery got `204` and ran `onEvent`. Two subscriptions on one callback each got their own `webhook-id`, and both ran. |

Refresh, `gap` and `terminated` handling come from the SDK and were not run in this example.

## What to know

- **Capability key:** the client reads only `capabilities.extensions["io.modelcontextprotocol/events"]`. The demo server advertises it. A server that advertises only a flat `capabilities.events` makes `subscribe` throw `MCPEventsUnsupportedError`.
- **`Mcp-Name`:** sent on `events/subscribe` and `events/unsubscribe`.
- **Callback URL:** the client appends `?mcp_event_subscription=<key>` and the receiver 401s without it. The Event Gateway source forwards the query string. A proxy that drops it breaks delivery.
- **Secret:** pass `delivery.secret` so every subscription shares one. Without it the SDK generates one per subscription, which doesn't work with a single Event Gateway source.
- **No automatic refresh:** the SDK doesn't renew leases. `subscriber.ts` calls `events.refresh()` before the lease ends.
- **No de-duplication:** Outpost and Event Gateway retries re-send the same `webhook-id`, and `onEvent` runs again each time. `subscriber.ts` skips a `(subscription id, webhook-id)` pair it has already handled.
- **Terminated subscriptions:** after `onTerminated` the library deletes the subscription's store record, so a later `refresh()` or `unsubscribe()` for it throws. `subscriber.ts` catches both and logs the error, which is harmless; the `unsubscribe` at shutdown is the usual case.
- **No `events/poll`:** the server only offers webhook delivery, and `@tanstack/ai-mcp` sends webhook deliveries only.
