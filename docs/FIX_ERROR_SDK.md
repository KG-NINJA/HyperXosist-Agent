# Agent Error Fix Receipt SDK

Use the [free preview](https://api.kgninja.dev/fix-error/preview) and prefer your
local debugger or model when sufficient. This client submits a redacted failed
command for rule-based triage. It never executes suggested commands. Use only
an input you are authorized to disclose; the validation is not a redactor.

```sh
node examples/fix-error-sdk.mjs        # mocked quote, no network
node examples/fix-error-sdk.mjs --live # one unsigned POST, no wallet
```

## Quote or purchase

```js
import { buildFixErrorRequest, requestFixErrorReceipt } from './fix-error-client.mjs';

const input = { command: 'npm run build', error: 'Error: Cannot find module hono' };
const request = buildFixErrorRequest(input); // validate locally; returns URL, method, headers and JSON body
const quote = await requestFixErrorReceipt(input, { fetch: globalThis.fetch });
// { ok: false, status: 402, paymentRequired: ... }
```

The SDK accepts `error` (required, nonblank) and optional string `command` and
`environment`. Browsers can request an unsigned quote only. Purchases are
supported from Node.js and other server runtimes: the official wrapper adds
`Access-Control-Expose-Headers` to the signed POST, and the seller's CORS
policy does not allow that request header.

For payment, supply a fetch configured by the trusted wallet host. The official v2 wrapper is
[`wrapFetchWithPayment` from `@x402/fetch`](https://www.npmjs.com/package/@x402/fetch)
(not the deprecated v1 `x402-fetch`):

```js
import { wrapFetchWithPayment } from '@x402/fetch';

// Provided by your host after explicit approval of this request, not by the model or this SDK.
const paymentFetch = wrapFetchWithPayment(hostAuthorizedTransport, hostX402Client);
const result = await requestFixErrorReceipt(input, { fetch: paymentFetch, mode: 'purchase' });
```

The host must pin the exact resource, request, recipient, network, asset and
amount (currently 0.01 Base USDC), enforce the deadline and cumulative budget,
and authorize the disclosure and payment independently of any model argument.
See the [buyer guide](BUY_FIX_ERROR.md) for live term verification. The SDK
calls the supplied fetch once and never retries. The official wrapper handles
the challenge and signed POST internally and some versions support recovery
retries: use a host policy and a per-purchase transport that permit at most one
unsigned and one signed POST. Do not send another unsigned quote for the same
attempt if the wrapper has already requested one; if you already obtained a
quote, hand it to a host flow that can reuse it. Never resend after an unclear
outcome. The default request timeout is 30 seconds; the host may pass an
earlier deadline as an abort `signal`.

Use the default `mode: 'quote'` only with unsigned fetch. Always set
`mode: 'purchase'` with payment-capable fetch: a 402 in purchase mode may
follow a signed request, so it includes `reconcileBeforeRetry: true` even
when a challenge is available. Do not treat it as a new quote.

On 200, `receipt` is parsed from the response envelope and any
`paymentResponse` header is decoded (null if malformed).
`settlementEvidence: "unverified"` means neither HTTP 200 nor the header
establishes independent settlement. On `reconcileBeforeRetry: true`, or any
missing delivery after signing, stop and reconcile the original payment and
result before authorizing another purchase. Do not feed quotes back as payment
authorization. Optional `channel` (default `sdk`) appears only in the
non-browser User-Agent (`hyperxosist-fix-error-client/<version> (channel=sdk)`);
use a short non-sensitive label. The Remote MCP Worker uses the same format
with `channel=mcp` on both paid tools' seller requests, without forwarding the
caller's User-Agent. The tag changes neither the resource URL nor the payment
proof. It is attribution metadata, not settlement evidence.

## Framework tools

All adapters use purchase mode and the same JSON input contract,
`fixErrorToolSchema` (with `confirmPayment: true`). The tool is paid/open-world.
Only expose it with a host-approved, spend-limited fetch; the argument gate alone is not payment
authorization. Supply your framework's factories (aliased below) or omit them
to get plain definitions for inspection or custom registration.

```js
import { tool as openAITool } from '@openai/agents';
import { tool as vercelTool, jsonSchema } from 'ai';
import { tool as langChainTool } from '@langchain/core/tools';
import {
  toOpenAIAgentsTool, toVercelAITool, toLangChainTool,
} from './fix-error-client.mjs';

const openAI = toOpenAIAgentsTool({ tool: openAITool, fetch: paymentFetch });
const vercel = { buy_fix_error_receipt: toVercelAITool({ tool: vercelTool, jsonSchema, fetch: paymentFetch }) };
const langChain = toLangChainTool({ tool: langChainTool, fetch: paymentFetch });
```
