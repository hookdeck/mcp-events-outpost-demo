/**
 * TanStack AI (`@tanstack/ai-mcp`) as an MCP Events subscriber for this demo
 * server.
 *
 * Needs @tanstack/ai-mcp 1.3.3 or later. 1.3.1 answers 400 to every Outpost
 * delivery, because it requires `webhook-id` to equal the event's `eventId`;
 * Outpost sends a per-message `msg_...` id, as SEP-3415 requires. See
 * README.md.
 *
 * `createMCPClient` subscribes with `events/subscribe` (webhook delivery).
 * `createMCPEventWebhook` is the receiver: it verifies the Standard Webhooks
 * signature, answers the verification challenge and routes by the
 * `mcp_event_subscription` query parameter that the client adds to the callback
 * URL. The SDK does not refresh leases or deduplicate, so this file does both.
 *
 * Outpost delivers from the internet, so the callback must be a public HTTPS
 * URL that reaches this process. Use an Event Gateway MCP_EVENTS source and
 * `hookdeck listen` (see README.md).
 *
 *   npm start -- --callback-url https://hkdk.events/<source-id> \
 *     --secret whsec_...
 *
 * Env: MCP_SERVER_URL (default http://localhost:3000/mcp), MCP_TOKEN (a token
 * from the server's MCP_TOKENS), RECEIVER_PORT (default 4000).
 */
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { createMCPClient } from '@tanstack/ai-mcp';
import {
  createMCPEventWebhook,
  inMemoryMCPEventStore,
} from '@tanstack/ai-mcp/events';

try {
  process.loadEnvFile(new URL('../../../.env', import.meta.url));
} catch {
  // no repo-root .env; rely on the environment
}

const { values } = parseArgs({
  options: {
    'callback-url': { type: 'string' },
    secret: { type: 'string' },
    currency: { type: 'string' },
    'high-value': { type: 'boolean' },
    'ttl-ms': { type: 'string' },
  },
});

const callbackUrl = values['callback-url'];
const secret = values.secret ?? (process.env.SUBSCRIBER_SECRET || undefined);
const token = process.env.MCP_TOKEN;
const port = Number(process.env.RECEIVER_PORT ?? 4000);
if (!callbackUrl || !secret)
  throw new Error(
    '--callback-url and --secret (the MCP_EVENTS source URL and its ' +
      'whsec_ secret) are required',
  );
if (!token)
  throw new Error(
    'MCP_TOKEN is not set (a token from the demo server MCP_TOKENS)',
  );

// Holds each subscription's secret and routing key. In-memory is for
// development; keep a durable store on the server in production.
const store = inMemoryMCPEventStore();

// Outpost retries a delivery with the same `webhook-id`, and the SDK calls
// onEvent again each time, so skip a (subscription, webhook-id) pair that
// has already been handled.
const handled = new Set<string>();

const webhook = createMCPEventWebhook({
  store,
  onEvent: async ({ subscription, event, messageId }) => {
    const id = `${subscription.id}:${messageId}`;
    if (handled.has(id)) return;
    // Added before the work, so a throw after this makes the library
    // return 503 and the retry is skipped. A real app should add it
    // after the work succeeds.
    handled.add(id);
    const order = event.data as {
      orderId?: string;
      currency?: string;
      total?: number;
    };
    console.log(
      `[tanstack-ai] ${event.name} ${event.eventId}: order`,
      `${order.orderId} ${order.total} ${order.currency}`,
    );
  },
  onGap: async ({ subscription }) =>
    console.warn(`[tanstack-ai] gap on ${subscription.id}: events were missed`),
  onTerminated: async ({ subscription, termination }) =>
    console.warn(
      `[tanstack-ai] ${subscription.id} terminated: ${termination.message}`,
    ),
  onError: (error) =>
    console.error(`[tanstack-ai] webhook ${error.stage}: ${error.message}`),
});

// The route that `callbackUrl` forwards to. Deliveries are authenticated by
// their signature.
const receiver = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const request = new Request(`http://localhost${req.url}`, {
    method: req.method,
    headers: Object.fromEntries(
      Object.entries(req.headers).map(([k, v]) => [k, String(v)]),
    ),
    body:
      req.method === 'GET' || req.method === 'HEAD'
        ? undefined
        : Buffer.concat(chunks),
  });
  const response = await webhook(request);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(await response.text());
});
await new Promise<void>((resolve) => receiver.listen(port, resolve));
console.log(`[tanstack-ai] receiver listening on :${port}`);

const mcp = await createMCPClient({
  transport: {
    type: 'http',
    url: process.env.MCP_SERVER_URL ?? 'http://localhost:3000/mcp',
    headers: { Authorization: `Bearer ${token}` },
  },
  experimental_events: { store },
});
const events = mcp.experimental_events!;

const args: Record<string, unknown> = {};
if (values.currency !== undefined) args.currency = values.currency;
if (values['high-value'] !== undefined) args.highValue = values['high-value'];

// One secret for every subscription. Without `secret`, the SDK generates one
// per subscription.
const subscription = await events.subscribe({
  name: 'order.created',
  arguments: args as never,
  delivery: { mode: 'webhook', url: callbackUrl, secret },
  ...(values['ttl-ms'] && { ttlMs: Number(values['ttl-ms']) }),
});
console.log(
  `[tanstack-ai] subscribed (${subscription.id}).`,
  'Place an order with `npm run order` in the repo root. Ctrl+C to exit.',
);

// The SDK does not renew leases. Refresh before the lease ends: 60 s early,
// or 20% of the lease when that is shorter.
let refreshTimer: NodeJS.Timeout;
const scheduleRefresh = (refreshBefore: string | null | undefined) => {
  const lease = refreshBefore
    ? Date.parse(refreshBefore) - Date.now()
    : 30 * 60_000;
  refreshTimer = setTimeout(
    async () => {
      try {
        const renewed = await events.refresh({ key: subscription.key });
        scheduleRefresh(renewed.refreshBefore);
      } catch (error) {
        console.error(
          `[tanstack-ai] refresh failed: ${(error as Error).message}`,
        );
      }
    },
    Math.max(lease - Math.min(60_000, lease * 0.2), 1_000),
  );
};
scheduleRefresh(subscription.refreshBefore);

const shutdown = async () => {
  clearTimeout(refreshTimer);
  await events
    .unsubscribe({ key: subscription.key })
    .catch((error) =>
      console.error(`[tanstack-ai] unsubscribe failed: ${error.message}`),
    );
  await mcp.close();
  receiver.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
