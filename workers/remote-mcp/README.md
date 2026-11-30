# HyperXosist Remote MCP Worker

This Cloudflare Worker is the public Streamable HTTP adapter. It is separate from GitHub Pages and from the existing x402 payment Worker.

## Tools

Free/read-only:

- `hyperxosist_search_plan`
- `hyperxosist_filter_signals`
- `hyperxosist_build_handoff`

Paid/consequential after this Worker version is deployed:

- `hyperxosist_execute`
- `hyperxosist_fix_error`

The tools use `https://api.kgninja.dev/hyperxosist-query` and `https://api.kgninja.dev/fix-error`, respectively. The x402 Worker, not this MCP Worker, verifies and settles payments. Pass `{input: {command, error, environment}}` to `hyperxosist_fix_error` without a signature for one unsigned quote; `error` is required. If the trusted wallet host approves that exact request, it can supply the proof alongside `confirmPayment: true`. Check `reconcileBeforeRetry` on unsuccessful purchases and never execute suggested commands. A returned receipt does not verify settlement.

## Access modes

`HYPERXOSIST_MCP_PUBLIC_FREE_ACCESS=true` enables the current public production mode. In this mode, MCP discovery and the three free tools require no Bearer token.

Private/self-hosted mode sets public free access to false and uses:

- `HYPERXOSIST_MCP_TOKEN`, or
- `HYPERXOSIST_MCP_TOKEN_USERS`, a SHA-256 token-hash registry with optional user ID, plan, status, and daily limit.

Raw tokens are never logged. `HYPERXOSIST_MCP_ALLOWED_ORIGINS` remains closed by default for browser callers, and `HYPERXOSIST_MCP_ALLOWED_HOSTS` restricts the production hostname.

## A2A quote interface (deployment pending)

- Public Agent Card: `GET https://mcp.kgninja.dev/.well-known/agent-card.json`
- A2A 0.3 JSON-RPC: `POST https://mcp.kgninja.dev/a2a`. It always uses the same Bearer token configuration as private MCP, even when public-free MCP is enabled. Without a configured token or registry the route fails closed.
- Send `message/send` with an ID and one user message containing one data part. Set its `data` to the same redacted `{command, error, environment}` input. The response is an agent message with one data part containing `resource` and `paymentRequired`. No tasks, streaming, or payment proofs are supported.
- A2A quotes do not authorize purchases. Buy through the MCP tool or the direct paid HTTP resource, subject to wallet approval and the [current terms](https://api.kgninja.dev/payment-options.json).

## Payment safety

- Accept payment proof only as the `paymentSignature` tool argument.
- Require `confirmPayment: true` before forwarding it as `PAYMENT-SIGNATURE`.
- Never request or store private keys, seed phrases, wallet passwords, or arbitrary Authorization headers.
- Never log the signature or request body.
- Do not automatically retry a confirmed payment call.
- Keep `HYPERXOSIST_PAYMENT_ENVIRONMENT=production` for `api.kgninja.dev`. Staging has a configured search endpoint but no Fix Error endpoint. Fix Error returns `payment_configuration_unavailable` there without contacting production.

## Local verification

`global_fetch_strictly_public` routes seller requests to the public `api.kgninja.dev` Worker, even though it shares the Cloudflare zone with Remote MCP.

Wrangler requires Node.js 22 or newer for this Worker package. The root package remains compatible with Node.js 18 or newer.

```bash
npm ci
npm --prefix workers/remote-mcp ci
npm run test:mcp:cloudflare
npm run test:paid-execution
npm --prefix workers/remote-mcp run check -- --env staging
npm --prefix workers/remote-mcp run check -- --env production
```

## Staged deployment

Production deployment is intentionally manual. Merging the repository does not deploy this Worker.

1. Verify all tests and both Wrangler dry runs.
2. Deploy staging and check `initialize`, `tools/list`, all three free tools, and unsigned `hyperxosist_execute` returning structured payment requirements.
   Check the Agent Card, A2A Bearer enforcement, and both Fix Error paths reporting no staging payment configuration without contacting the seller.
3. Confirm no request content or `PAYMENT-SIGNATURE` appears in logs.
4. Deploy production only after reviewing the custom-domain and rate-limit configuration.
5. Verify live `/.well-known/mcp.json`, `/.well-known/agent-card.json`, `/health`, and `tools/list`, and verify the authorized unsigned quote path before changing static metadata from pending to deployed. Do not send a signed purchase for verification.

```bash
cd workers/remote-mcp
npx wrangler deploy --env staging
# Explicit operator-approved production step:
npx wrangler deploy --env production
```

Production is configured for `mcp.kgninja.dev`, disables `workers.dev` and preview URLs, and restricts the Host allowlist to that hostname. Keep a zone-level WAF/rate-limit rule for `POST /mcp`.

## Operations and analytics

MCP logs include sanitized request ID, user ID, plan, operation, status, latency, client family, and error code. Request bodies, prompts, tokens, payment signatures, and wallet data must not be logged.

Payment settlement, D1 revenue/access/funnel summaries, and Telegram notifications remain authoritative in the existing x402 Worker. MCP telemetry records the MCP operation; it is not settlement evidence.

Optional bindings:

- `MCP_USAGE_KV`: per-user daily limits
- `MCP_ANALYTICS`: aggregate-safe data points
