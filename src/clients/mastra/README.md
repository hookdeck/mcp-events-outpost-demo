# Mastra subscriber

[Mastra](https://mastra.ai)'s `MCPClient` (`@mastra/mcp`) subscribing to the demo server's `order.created` events by webhook, with Outpost delivering. Mastra refreshes the lease and drops repeated `eventId`s itself, so `subscriber.ts` doesn't do either.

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
   cd src/clients/mastra
   npm install
   MCP_TOKEN=<token> npm start -- --callback-url https://hkdk.events/<source-id> --secret whsec_...
   ```

   Optional: `--currency USD`, `--high-value`, `--ttl-ms 60000`. `MCP_SERVER_URL` (default `http://localhost:3000/mcp`) and `RECEIVER_PORT` (default `4000`) come from the environment or the repo's `.env`. All three examples default to `RECEIVER_PORT` 4000, so set `RECEIVER_PORT` if another example is running.

4. In the repo root, place an order: `npm run order -- --currency USD --total 100`. The subscriber prints the occurrence.

## What was observed

Against this demo on 9 Dec 2026 with `@mastra/mcp` 2.13.0 (managed Outpost, `Outpost/1.11.1`, Event Gateway `MCP_EVENTS` source and `hookdeck listen`):

| Check | Result |
|---|---|
| Subscribe | `events/list`, then `events/subscribe`. Works. |
| Delivery | `200` to Outpost's per-message `msg_...` `webhook-id`, routed by `X-MCP-Subscription-Id`. The callback URL has no query string. |
| Repeated delivery | Retrying the same delivery from Event Gateway got `200`, and the loop didn't see it again. |
| Refresh | Automatic. A 2-minute lease was refreshed 23 s before it ended and a 1-minute lease 12 s before, and orders placed after the first lease would have ended were delivered. |
| Unsubscribe | Ctrl+C sends `events/unsubscribe`. An order placed afterwards wasn't delivered. |
| Subscribe again | Gets the same subscription ID back, because the callback URL and arguments are the same. |
| Unlisted event name | `subscribe` rejects with `MCP_EVENTS_UNKNOWN_EVENT` and sends no `events/subscribe`. |
| No shared secret | `subscribe` succeeded, because Outpost had already verified that URL for the tenant. Every delivery was then rejected by the source (`VERIFICATION_FAILED`), and nothing arrived. |
| `deliveryStatus`, `cursor` | `cursor` is `null`. The first subscribe has no `deliveryStatus`, and a renewal returns it with only `active` (observed 10 Dec 2026), never `lastError`. |

`gap` and `terminated` handling, a failed refresh and a restart while deliveries are in flight were not run.

## What to know

- **Capability key:** Mastra reads only `capabilities.extensions["io.modelcontextprotocol/events"]`. The demo server advertises it.
- **`events/list` first:** Mastra subscribes only to a name that `events/list` returns with `webhook` in its `delivery` array. It caches the list and fetches it again when a name is missing.
- **`Mcp-Name`:** Mastra doesn't send it on `events/subscribe` or `events/unsubscribe`. The demo server accepts that.
- **Callback URL:** the same URL for every subscription, with no query string. The receiver routes by the `X-MCP-Subscription-Id` header, and answers `503` for an ID it doesn't know yet, which Outpost retries.
- **Secret:** `webhook.secret` is shared by every subscription. Without it Mastra generates one per subscription, which doesn't work with a single Event Gateway source. Outpost caches a passed verification per tenant and callback URL for 24 hours, so a subscription with a new secret on an already-verified URL isn't challenged: `subscribe` succeeds and the source then rejects every delivery.
- **Refresh:** automatic, the smaller of 60 seconds and 20% of the lease before `refreshBefore` (`webhook.refreshMarginMs` changes it). A failed refresh goes to `onError` and is retried with backoff, with no limit by default (`retry.maxAttempts`). Only an error Mastra doesn't retry ends the `for await` loop.
- **De-duplication:** by `eventId`, per subscription, over the last 1,000 IDs (`dedupWindow`). In memory only.
- **Acknowledgement:** the receiver answers `200` once the event is queued for the `for await` loop, before the loop runs. Outpost doesn't retry an event that the loop then fails on, and a crash loses queued events. Outpost returns no `cursor`, so there's nothing to resume from.
- **Errors in the loop:** an error that leaves the `for await` loop cancels the subscription, which sends `events/unsubscribe` (observed 10 Dec 2026). `subscriber.ts` catches errors for each event inside the loop.
- **One process:** the receiver and the `MCPClient` that subscribed must run in the same process, because the client holds each subscription's secret and ID in memory.
- **Subscription ends:** the `for await` loop throws when the subscription can't continue. `subscriber.ts` logs it and exits. Outpost never sends `terminated` or `gap`.
- **No `events/poll`:** the server only offers webhook delivery, so `delivery: 'webhook'` is forced.
