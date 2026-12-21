# MCPJam subscriber and conformance check

The [MCPJam](https://www.mcpjam.com) CLI (`@mcpjam/cli` 7.5.0) subscribing to the demo server's `order.created` events by webhook, with Outpost delivering, and checking the server against each MCP Events profile MCPJam knows: `beta` (SEP-3415's Events Beta extension), `draft` (the earlier working-group draft) and `chatgpt` (OpenAI's implementer guide).

It is a separate package so the demo's own dependencies stay small. It has no code of its own: npm scripts call the `mcpjam` binary. It is not part of the root scripts, type check or tests.

Observed on 2026-12-21 against this demo and managed Outpost, under all three profiles:

| Command | Result |
|---|---|
| `watch` | Subscribe, verification challenge, delivery, refresh at half the granted lifetime, and unsubscribe all worked. MCPJam's receiver accepted Outpost's deliveries, including the per-delivery `msg_...` `webhook-id`. With `{"currency":"USD","highValue":true}`, only matching orders arrived. |
| `subscribe` through an Event Gateway `MCP_EVENTS` source | Subscribe and the source's verification passed. Each delivery reached the source and verified against the secret in `--secret-file`. `unsubscribe` printed `{"outcome":"removed"}`. |
| `conformance` | `beta` passed. `draft` and `chatgpt` failed the same two checks. See [Conformance results](#conformance-results). |

## Install

```sh
cd src/clients/mcpjam
npm install
```

Start the demo server in the repo root (`npm run server`) and note a token from `MCP_TOKENS`. The scripts default to `http://localhost:3000/mcp`; set `MCP_SERVER_URL` to change it. `PROFILE` is `beta` (default), `draft` or `chatgpt`.

## Which public URL

Outpost only delivers to public `https` URLs, and there are two ways to give MCPJam one:

- **`watch` and `conformance` need a tunnel that passes requests and responses straight through,** such as the repo's `npm run tunnel` (a Cloudflare quick tunnel to port `4000`). Both commands run their own receiver, generate a new signing secret on every run, and must answer Outpost's verification challenge themselves. `conformance` also requires `--public-url` to be a bare origin, with no path. An Event Gateway source can't do either: its URL has a path (`https://hkdk.events/<source-id>`), and an `MCP_EVENTS` source answers the challenge itself, only for its own secrets.
- **`subscribe` works with an Event Gateway `MCP_EVENTS` source,** because `--secret-file` lets you give MCPJam the source's secret. The source answers the challenge, and `hookdeck listen` shows each delivery.

## Watch

In the repo root, start the tunnel and leave it running. It writes its URL to `.tunnel-url`, which the scripts read when `PUBLIC_URL` is not set:

```sh
npm run tunnel
```

Then, in this directory:

```sh
MCP_TOKEN=<token> EVENT_ARGS='{"currency":"USD","highValue":true}' npm run watch
```

In the repo root, place an order: `npm run order -- --currency USD --total 150`. MCPJam prints each occurrence as one JSON line on stdout. Ctrl-C unsubscribes.

## Subscribe through Event Gateway

Create an `MCP_EVENTS` source with a secret you keep in a file, as in the demo's [quickstart](../../../README.md), and forward it with `hookdeck listen 4000 <source-name>`. Then:

```sh
umask 077; printf '%s' "$SECRET" > webhook.secret
MCP_TOKEN=<token> CALLBACK_URL=https://hkdk.events/<source-id> SECRET_FILE=webhook.secret npm run subscribe
```

Place an order, and the delivery appears in `hookdeck listen`. Remove the subscription with the same `MCP_TOKEN`, `EVENT_ARGS` and `CALLBACK_URL`:

```sh
MCP_TOKEN=<token> CALLBACK_URL=https://hkdk.events/<source-id> npm run unsubscribe
```

## Conformance

With `npm run tunnel` running:

```sh
MCP_TOKEN=<token> PROFILE=beta npm run conformance
```

The delivery checks need an event while the run waits (30 seconds). The script passes `--trigger-tool place_test_order`, a demo server tool that places a 150 USD order, so the run publishes its own event. Like `/demo/orders`, the tool publishes to every subscribed tenant, so run it against your own demo server only.

If `events-subscribe-result-shape` fails with `InvalidParams` and most checks are skipped, Outpost refused the callback URL. With a new quick tunnel, the usual cause is that its host name doesn't resolve yet. Wait a minute and run it again.

The result JSON goes to stdout and a table to stderr. The exit code is `0` passed, `1` failed and `3` incomplete.

## Conformance results

Observed on 2026-12-21 with `@mcpjam/cli` 7.5.0 against the demo server and managed Outpost, both with `--trigger-tool place_test_order` and with a no-op trigger while orders were placed by hand. The same two checks failed with 6.4.5 on 2026-11-26.

| Profile | Outcome |
|---|---|
| `beta` (`beta@c77b843`) | passed (18 passed, 0 failed, 4 skipped) |
| `draft` (`draft@28ec35e`) | failed (16 passed, 2 failed, 4 skipped): `events-webhook-id-equals-event-id` and `events-consent-failure-blocks-delivery` |
| `chatgpt` (`chatgpt@2026-11-05`) | failed (19 passed, 2 failed, 1 skipped): the same two checks. The three ChatGPT readiness checks passed. |

The skipped checks are poll-only (`order.created` offers webhook delivery only) and, outside the `chatgpt` profile, the ChatGPT readiness checks.

What the two failures mean:

- **`events-webhook-id-equals-event-id`:** the `draft` and `chatgpt` profiles require the `webhook-id` header to equal the body's `eventId`. Outpost sends a random `msg_...` ID per delivery instead, as SEP-3415 requires and the `beta` profile checks (`events-webhook-message-id`). Outpost has no setting to change it for MCP Events deliveries. Its `DESTINATIONS_WEBHOOK_COMPAT_*` settings can add a `webhook-id={{.EventID}}` header, but only to webhook destinations, and Outpost signs MCP deliveries over the `msg_...` ID (checked in Outpost's `main` on 2026-12-15). ChatGPT itself accepted Outpost's deliveries when the demo tested it on 2026-11-13, but clients that enforce the rule answer `400` to every delivery. See [`webhook-id` and other subscribers](../../../README.md#webhook-id-and-other-subscribers).
- **`events-consent-failure-blocks-delivery`:** the server did refuse a subscription whose callback failed the challenge, but with SEP-3415's CallbackEndpointError code `-32027`. The `draft` and `chatgpt` profiles expect `-32015`. The demo returns Outpost's error unchanged. A server could map the code for clients that expect the older one, but it would first have to tell those clients apart, for example by their client name.

## What to know

- **Capability key:** `beta` reads `capabilities.extensions["io.modelcontextprotocol/events"]`, and `draft` and `chatgpt` read the top-level `capabilities.events` (MCPJam's [CLI docs](https://docs.mcpjam.com/cli/events)). The demo server advertises both, so every profile finds it.
- **Refresh:** with `--ttl 60`, `watch` refreshed every 30 seconds, at half of the lifetime the server granted.
- **`watch` and `--secret-file`:** `watch` has no flag to set its secret in 7.5.0, which is why it can't use an Event Gateway source.
