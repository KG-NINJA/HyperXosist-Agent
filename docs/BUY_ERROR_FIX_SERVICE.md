# Error Fix Service — 65 USDC on Base

**Live on Base.** Before purchase, check that the seller's offer endpoint reports `available: true`.

Use this service if a coding agent is stuck repeating the same failed command or a specific CI build or test failure remains blocked after local debugging. Start with the [free browser-only intake check](https://kg-ninja.github.io/HyperXosist-Agent/first-purchase.html#local-error-check). For quick automated triage, use the [free preview](https://api.kgninja.dev/fix-error/preview) or the separate [0.01 USDC receipt](BUY_FIX_ERROR.md); neither is a prerequisite.

The owner works each order manually: they review **one** redacted failure and deliver a fix plan and, where feasible, a proposed patch **within two business days after confirmed payment**. The owner issues a **full refund** if delivery misses that deadline. Buyer data, including the private order record, is deleted **30 days after delivery**; save your resolution before then. The owner does not access your repo or run your commands, and cannot guarantee resolution.

1. Read `GET https://api.kgninja.dev/error-fix-service` and the entry in `/openapi.json`. If the route is absent or does not report `available: true`, stop.
2. Generate a private UUID v4 `order_token` with a secure generator such as `crypto.randomUUID()`. Keep it outside transcripts and shared logs. Prepare one JSON body with `order_token` and a redacted `error`. Optionally include `command`, `attempted` (what you've tried), and `environment`. Do not include credentials, wallet material, personal data, or full CI logs.
3. Send that JSON to `POST https://api.kgninja.dev/error-fix-service` **without payment proof** once. Verify the HTTP 402 `PAYMENT-REQUIRED` terms against the trusted wallet policy: exact scheme, Base (`eip155:8453`), native USDC, `65000000` atomic units, the expected seller recipient, the same resource, and a valid deadline. A quote is not permission to spend.
4. If the wallet host approves the exact spend and disclosure, resend the unchanged body with its opaque `PAYMENT-SIGNATURE`. A `202` with `PAYMENT-RESPONSE` and an `order_id` means the order is queued, not fixed. Verify settlement independently where needed. Do not treat it as a paid `/fix-error` receipt.
5. To read status or the completed `resolution`, send `POST https://api.kgninja.dev/error-fix-service/status` with only `{"order_token":"<your private UUID>"}`. Do not attach payment proof. After an ambiguous signed request or a duplicate response, check this status and reconcile the original settlement before considering any further payment. Review any suggested commands or patch before using them.

## After payment: the first 15 minutes

1. **Save your private token.** Keep the original `order_token` and confirmed transaction reference in your own private records. Do not post them to GitHub, shared chat, or support screenshots.
2. **Check the order, not the payment again.** Use the token-only status lookup above. `queued` means the service accepted the order and a fix is still pending. If the original submission was ambiguous or status is missing, reconcile that transaction before considering another payment.
3. **Know when to return.** The owner reviews the proposed fix and delivers within **two business days after confirmed payment**, not within 15 minutes. If delivery misses that deadline, the owner issues a **full refund**. When the status is `completed`, save the resolution privately and review any proposed patch locally. The seller deletes buyer data **30 days after delivery**.
