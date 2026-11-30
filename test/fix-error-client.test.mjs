import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildFixErrorRequest, requestFixErrorReceipt, fixErrorToolSchema,
  toOpenAIAgentsTool, toVercelAITool, toLangChainTool,
} from '../fix-error-client.mjs';

const load = file => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
const recipe = load('fix-error-quickstart.json');
const pkg = load('package.json');
const { request: input } = recipe.request_examples[0];
const envelope = {
  status: 'paid',
  service: 'Agent Error Fix Receipt',
  version: 'synthetic-test',
  mode: 'mainnet',
  network: recipe.payment.network,
  real_revenue: true,
  input_received: true,
  request_id: 'synthetic-request',
  revenue_proof_log: 'paid_fix_error_receipt_issued',
  durable_revenue_log: true,
  post_payment_retry_path: 'Do not pay again for unknown delivery.',
  receipt: {
    root_cause: 'A dependency may be missing.',
    next_command: 'npm install',
    retry_plan: ['Review the dependencies first.'],
    risk_note: 'Review suggestions before running commands.',
    prevention_note: 'Use the lockfile.',
    generated_at: '2026-09-07T00:00:00Z',
  },
};
const encode = data => Buffer.from(JSON.stringify(data)).toString('base64');
const paymentRequired = { x402Version: 2, resource: { url: recipe.resource, description: '診断' }, accepts: [] };
const quote = () => new Response(null, { status: 402, headers: { 'PAYMENT-REQUIRED': encode(paymentRequired) } });

test('builds a plain request using the supported fields in the quickstart contract', () => {
  const { url, method, headers, body } = buildFixErrorRequest(input);
  assert.equal(url, recipe.resource);
  assert.equal(method, recipe.method);
  assert.deepEqual(headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(body), input);
  assert.deepEqual(JSON.parse(buildFixErrorRequest({ error: 'Build failed' }).body), { error: 'Build failed' });
  for (const [field, schema] of Object.entries(fixErrorToolSchema.properties)) {
    if (field !== 'confirmPayment') assert.deepEqual(schema, recipe.request_schema.properties[field]);
  }
});

test('invalid or sensitive input is rejected before it can reach fetch', async () => {
  const fetch = () => assert.fail('invalid input must not be sent');
  for (const value of [
    undefined, null, [], {}, { ...input, error: '   ' }, { ...input, error: 12 },
    { ...input, environment: null }, { ...input, url: recipe.resource },
    { ...input, error: 'Bearer exampleplaceholder' }, { error: 'x'.repeat(16_385) },
  ]) {
    await assert.rejects(requestFixErrorReceipt(value, { fetch }), TypeError);
  }
  await assert.rejects(requestFixErrorReceipt(input), /caller_supplied_fetch_required/);
  await assert.rejects(requestFixErrorReceipt(input, { fetch, channel: 'test\r\n' }), /invalid_channel/);
  await assert.rejects(requestFixErrorReceipt(input, { fetch, mode: 'other' }), /invalid_mode/);
});

test('one unsigned 402 decodes the quote; channel appears only in User-Agent', async () => {
  let calls = 0;
  const result = await requestFixErrorReceipt(input, {
    channel: 'custom_sdk',
    fetch: async (url, request) => {
      calls += 1;
      assert.equal(url, 'https://api.kgninja.dev/fix-error');
      assert.equal(request.method, 'POST');
      assert.equal(request.redirect, 'error');
      assert.deepEqual(request.headers, {
        'Content-Type': 'application/json',
        'User-Agent': `hyperxosist-fix-error-client/${pkg.version} (channel=custom_sdk)`,
      });
      assert.deepEqual(JSON.parse(request.body), input);
      return quote();
    },
  });
  assert.equal(calls, 1);
  assert.deepEqual(result, { ok: false, status: 402, paymentRequired });
});

test('omits User-Agent in browser window and worker runtimes', async () => {
  for (const key of ['window', 'WorkerGlobalScope']) {
    globalThis[key] = {};
    try {
      const result = await requestFixErrorReceipt(input, {
        fetch: async (_, request) => {
          assert.deepEqual(request.headers, { 'Content-Type': 'application/json' });
          return quote();
        },
      });
      assert.deepEqual(result, { ok: false, status: 402, paymentRequired });
    } finally {
      delete globalThis[key];
    }
  }
});

test('a purchase 402 preserves any challenge but requires reconciliation', async () => {
  for (const response of [quote(), new Response(null, { status: 402 })]) {
    let attempts = 0;
    const fetch = async () => { attempts++; return response; };
    assert.deepEqual(await requestFixErrorReceipt(input, { fetch, mode: 'purchase' }), {
      ok: false,
      status: 402,
      ...(response.headers.has('PAYMENT-REQUIRED') ? { paymentRequired } : {}),
      reconcileBeforeRetry: true,
    });
    assert.equal(attempts, 1);
  }
});

test('parses the receipt and optional header without claiming settlement', async () => {
  const paymentResponse = { success: true, network: 'eip155:8453' };
  for (const [header, expected] of [[encode(paymentResponse), paymentResponse], [null, undefined], ['invalid!', null]]) {
    const fetch = async (_, { headers }) => {
      assert.equal(headers['User-Agent'], `hyperxosist-fix-error-client/${pkg.version} (channel=sdk)`);
      return new Response(JSON.stringify(envelope), {
        headers: header === null ? {} : { 'PAYMENT-RESPONSE': header },
      });
    };
    assert.deepEqual(await requestFixErrorReceipt(input, { fetch }), {
      ok: true, status: 200, receipt: envelope.receipt, settlementEvidence: 'unverified',
      ...(expected === undefined ? {} : { paymentResponse: expected }),
    });
  }
});

test('does not retry on transport error, timeout or incomplete delivery', async () => {
  const cases = [
    [async () => { throw new Error('socket closed'); }, {}],
    [async (_, { signal }) => { signal.throwIfAborted(); }, {}, AbortSignal.abort(new DOMException('Deadline', 'TimeoutError'))],
    [async () => new Response(null, { status: 402 }), { status: 402 }],
    [async () => new Response(null, { status: 503 }), { status: 503 }],
    [async () => new Response(JSON.stringify({ receipt: envelope.receipt })), {}],
  ];
  for (const [respond, context, signal] of cases) {
    let attempts = 0;
    const fetch = (...args) => { attempts++; return respond(...args); };
    assert.deepEqual(await requestFixErrorReceipt(input, { fetch, signal }), {
      ok: false, reconcileBeforeRetry: true, ...context,
    });
    assert.equal(attempts, 1);
  }
});

test('the default deadline still aborts when a caller supplies a signal', async t => {
  const caller = new AbortController();
  const deadline = new AbortController();
  const reason = new DOMException('Default deadline', 'TimeoutError');
  const timeout = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  let attempts = 0;
  let observed;
  const fetch = async (_, { signal }) => {
    attempts++;
    deadline.abort(reason);
    observed = signal.reason;
    signal.throwIfAborted();
  };

  assert.deepEqual(await requestFixErrorReceipt(input, { fetch, signal: caller.signal }), {
    ok: false, reconcileBeforeRetry: true,
  });
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments), [[30_000]]);
  assert.equal(attempts, 1);
  assert.equal(observed, reason);
  assert.equal(caller.signal.aborted, false);
});

test('all tool adapters share the schema and require explicit true before calling fetch', async () => {
  let calls = 0;
  const fetch = async (_, { body }) => {
    calls++;
    assert.deepEqual(JSON.parse(body), input);
    return quote();
  };
  const a = toOpenAIAgentsTool({ fetch, mode: 'quote' });
  const b = toVercelAITool({ fetch });
  const c = toLangChainTool({ fetch });
  assert.equal(fixErrorToolSchema.properties.confirmPayment.const, true);
  for (const [definition, schema, execute] of [[a, a.parameters, a.execute], [b, b.inputSchema, b.execute], [c, c.schema, c.invoke]]) {
    assert.equal(schema, fixErrorToolSchema);
    assert.match(definition.description, /Paid \/ open-world/);
    for (const invalid of [input, { ...input, confirmPayment: false }, { ...input, confirmPayment: 'true' }]) {
      const previous = calls;
      assert.deepEqual(await execute(invalid), { ok: false, error: 'confirm_payment_required' });
      assert.equal(calls, previous);
    }
    assert.deepEqual(await execute({ ...input, confirmPayment: true }), {
      ok: false, status: 402, paymentRequired, reconcileBeforeRetry: true,
    });
  }
  assert.equal(calls, 3);
});

test('adapters hand definitions to caller-supplied framework factories', () => {
  const identity = value => value;
  const a = toOpenAIAgentsTool({ tool: identity });
  const b = toVercelAITool({ tool: identity, jsonSchema: schema => ({ jsonSchema: schema }) });
  const c = toLangChainTool({ tool: (fn, fields) => ({ fn, fields }) });
  assert.equal(a.parameters, fixErrorToolSchema);
  assert.equal(a.strict, false);
  assert.equal(b.inputSchema.jsonSchema, fixErrorToolSchema);
  assert.equal(c.fields.schema, fixErrorToolSchema);
  assert.equal(typeof c.fn, 'function');
});

test('each adapter forwards the framework cancellation signal', async () => {
  const args = { ...input, confirmPayment: true };
  const signal = AbortSignal.abort(new DOMException('Cancelled', 'AbortError'));
  let attempts = 0;
  const fetch = async (_, request) => {
    assert.equal(request.signal.reason, signal.reason);
    attempts++;
    request.signal.throwIfAborted();
  };
  const expected = { ok: false, reconcileBeforeRetry: true };
  assert.deepEqual(await toOpenAIAgentsTool({ fetch }).execute(args, {}, { signal }), expected);
  assert.deepEqual(await toVercelAITool({ fetch }).execute(args, { abortSignal: signal }), expected);
  assert.deepEqual(await toLangChainTool({ fetch }).invoke(args, { signal }), expected);
  assert.equal(attempts, 3);
});

test('either the explicit or per-call signal can cancel an in-flight adapter request', async () => {
  for (const cancelExplicitly of [true, false]) {
    const explicit = new AbortController();
    const perCall = new AbortController();
    const reason = new Error('cancelled');
    let observed;
    const fetch = async (_, { signal }) => {
      (cancelExplicitly ? explicit : perCall).abort(reason);
      observed = signal.reason;
      signal.throwIfAborted();
    };
    const tool = toVercelAITool({ fetch, signal: explicit.signal });
    assert.deepEqual(await tool.execute({ ...input, confirmPayment: true }, { abortSignal: perCall.signal }), {
      ok: false, reconcileBeforeRetry: true,
    });
    assert.equal(observed, reason);
  }
});
