import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fixErrorToolSchema } from '../fix-error-client.mjs';
import core from '../mcp/core.js';
import paidFlow from './fixtures/paid-flow.cjs';

globalThis.crypto ??= webcrypto;
const { default: worker } = await import('../workers/remote-mcp/src/index.js');
const { consumeQuota, identifyUser, sha256Hex } = await import('../workers/remote-mcp/src/telemetry.js');
const env = { HYPERXOSIST_MCP_TOKEN: 'test-token', HYPERXOSIST_MCP_ALLOWED_ORIGINS: 'https://app.example.com', HYPERXOSIST_MCP_ALLOWED_HOSTS: 'mcp.example.com' };
function request(path, options = {}) { return new Request(`https://mcp.example.com${path}`, options); }
test('Cloudflare Worker rejects unauthenticated and disallowed requests', async () => {
  const unauthorized = await worker.fetch(request('/mcp', { method: 'POST' }), env);
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get('cache-control'), 'no-store');
  assert.equal(unauthorized.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await worker.fetch(request('/mcp', { method: 'POST', headers: { Authorization: 'Bearer test-token', Origin: 'https://untrusted.example.com' } }), env)).status, 403);
  assert.equal((await worker.fetch(request('/mcp', { method: 'POST', headers: { Authorization: 'Bearer test-token' } }), { ...env, HYPERXOSIST_MCP_TOKEN: '' })).status, 503);
});
test('Cloudflare Worker advertises free tools and the x402 paid execution tool', async () => {
  const response = await worker.fetch(
    request('/.well-known/mcp.json', { method: 'GET' }),
    { ...env, HYPERXOSIST_MCP_PUBLIC_FREE_ACCESS: 'true' }
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.authentication, 'none');
  assert.equal(body.authenticationRequired, false);
  assert.equal(body.publicFreeAccess, true);
  assert.deepEqual(body.freeTools, [
    'hyperxosist_search_plan',
    'hyperxosist_filter_signals',
    'hyperxosist_build_handoff',
  ]);
  assert.deepEqual(body.paidTools, ['hyperxosist_execute', 'hyperxosist_fix_error']);
  assert.equal(body.paidExecution.tool, 'hyperxosist_execute');
  assert.equal(body.paidExecution.paymentSignatureHeader, 'PAYMENT-SIGNATURE');
});

test('Cloudflare Worker handles a stateless MCP initialize request', async () => {
  const response = await worker.fetch(request('/mcp', { method: 'POST', headers: { Authorization: 'Bearer test-token', Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json', Origin: 'https://app.example.com' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } } }) }), env);
  assert.equal(response.status, 200); assert.equal(response.headers.get('access-control-allow-origin'), 'https://app.example.com'); assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json(); assert.equal(body.jsonrpc, '2.0'); assert.equal(body.id, 1); assert.equal(body.result.serverInfo.name, 'hyperxosist-mcp-server');
});

test('Cloudflare Worker serves the shared X search-plan tool', async () => {
  const response = await worker.fetch(request('/mcp', { method: 'POST', headers: { Authorization: 'Bearer test-token', Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'hyperxosist_search_plan', arguments: { intent: 'Find bug reports about HyperXosist-Agent' } } }) }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.id, 2);
  assert.equal(body.result.structuredContent.type, 'hyperxosist.search_plan.v1');
  assert.ok(body.result.structuredContent.searchUrls.every((url) => url.startsWith('https://x.com/search')));
  assert.ok(body.result.structuredContent.mission.steps.every((step) => step.paidRequest.endpoint === 'https://api.kgninja.dev/hyperxosist-query'));
  assert.equal(body.result.structuredContent.accessTier, 'free');
  assert.equal(body.result.structuredContent.canonicalOpenApi, 'https://api.kgninja.dev/openapi.json');
  assert.equal(body.result.structuredContent.paidEndpoint, 'https://api.kgninja.dev/hyperxosist-query');
  assert.doesNotMatch(JSON.stringify(body.result.structuredContent), /workers\.dev|mainnet-staging/);
});

test('Cloudflare Worker keeps staging payment URLs in the staging environment', async () => {
  const response = await worker.fetch(request('/mcp', { method: 'POST', headers: { Authorization: 'Bearer test-token', Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'hyperxosist_search_plan', arguments: { intent: 'Find bug reports about HyperXosist-Agent' } } }) }), { ...env, HYPERXOSIST_PAYMENT_ENVIRONMENT: 'staging' });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.result.structuredContent.mission.steps.every((step) => step.paidRequest.endpoint.includes('mainnet-staging.fuwafuwow.workers.dev')));
});

test('Remote MCP exposes request IDs and operational health capabilities', async () => {
  const health = await worker.fetch(request('/health', { method: 'GET' }), env);
  assert.equal(health.status, 200);
  assert.match(health.headers.get('x-request-id') || '', /^[0-9a-f-]{36}$/);
  const body = await health.json();
  assert.equal(body.usageTelemetry, true);
  assert.equal(body.errorMonitoring, true);
  assert.equal(body.paymentAnalytics, 'external-x402-worker');
});

test('token registry identifies users without exposing raw tokens', async () => {
  const hash = await sha256Hex('mapped-token');
  const identity = await identifyUser(
    request('/mcp', { headers: { Authorization: 'Bearer mapped-token' } }),
    { HYPERXOSIST_MCP_TOKEN_USERS: JSON.stringify({ [hash]: { userId: 'agent-a', plan: 'pro', dailyLimit: 2 } }) }
  );
  assert.equal(identity.ok, true);
  assert.deepEqual(identity.user, { userId: 'agent-a', plan: 'pro', status: 'active', dailyLimit: 2 });
});

test('KV quota blocks a user after the configured daily limit', async () => {
  const values = new Map();
  const kv = {
    async get(key) { return values.get(key) || null; },
    async put(key, value) { values.set(key, value); },
  };
  const user = { userId: 'agent-a', dailyLimit: 2 };
  assert.equal((await consumeQuota({ MCP_USAGE_KV: kv }, user, new Date('2026-07-12T00:00:00Z'))).allowed, true);
  assert.equal((await consumeQuota({ MCP_USAGE_KV: kv }, user, new Date('2026-07-12T00:00:00Z'))).allowed, true);
  assert.equal((await consumeQuota({ MCP_USAGE_KV: kv }, user, new Date('2026-07-12T00:00:00Z'))).allowed, false);
});

const FIX_ERROR = 'https://api.kgninja.dev/fix-error';
const TOOL = 'hyperxosist_fix_error';
const input = { command: 'npm run build', error: 'Synthetic failure marker for no-log test', environment: 'test' };
const signature = Buffer.from('synthetic proof marker, not a real x402 signature').toString('base64');
const terms = {
  x402Version: 2,
  resource: { url: FIX_ERROR },
  accepts: [{ scheme: 'exact', network: 'eip155:8453', amount: '10000' }],
};
const encoded = value => Buffer.from(JSON.stringify(value)).toString('base64');
const mockQuote = () => new Response(null, { status: 402, headers: { 'PAYMENT-REQUIRED': encoded(terms) } });
const publicEnv = { ...env, HYPERXOSIST_MCP_PUBLIC_FREE_ACCESS: 'true' };
const send = (path, method, params, token = 'test-token', overrides = publicEnv) => worker.fetch(
  request(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method, params }),
  }),
  overrides,
);
const a2aParams = data => ({
  message: { kind: 'message', role: 'user', messageId: 'buyer-message', parts: [{ kind: 'data', data }] },
});
const callFixError = async args => (await (await send('/mcp', 'tools/call', { name: TOOL, arguments: args }, '')).json()).result.structuredContent;

test('production paid MCP tools and A2A quotes use the seller service binding without changing the request', async t => {
  const globalFetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected global fetch'));
  const SELLER = { fetch(url) {
    const challenge = url === FIX_ERROR ? terms : paidFlow.challenge();
    return Response.json(challenge, { status: 402, headers: { 'PAYMENT-REQUIRED': encoded(challenge) } });
  } };
  const bindingFetch = t.mock.method(SELLER, 'fetch');
  const boundEnv = { ...publicEnv, SELLER };
  const queryInput = { keywords: 'Synthetic search quote' };
  for (const [name, body, challenge] of [
    [TOOL, input, terms],
    ['hyperxosist_execute', queryInput, paidFlow.challenge()],
  ]) {
    const response = await send('/mcp', 'tools/call', { name, arguments: { input: body } }, 'test-token', boundEnv);
    const { structuredContent } = (await response.json()).result;
    assert.equal(structuredContent.status, 402);
    assert.deepEqual(name === TOOL ? structuredContent.paymentRequired : structuredContent.x402.paymentRequired, challenge);
  }
  const { result } = await (await send('/a2a', 'message/send', a2aParams(input), 'test-token', boundEnv)).json();
  assert.deepEqual(result.parts[0].data, { resource: FIX_ERROR, paymentRequired: terms });
  assert.equal(globalFetch.mock.callCount(), 0);
  assert.equal(bindingFetch.mock.callCount(), 3);
  for (const [index, [url, body]] of [[FIX_ERROR, input], [paidFlow.endpoint, queryInput], [FIX_ERROR, input]].entries()) {
    const [actual, init] = bindingFetch.mock.calls[index].arguments;
    assert.equal(bindingFetch.mock.calls[index].this, SELLER);
    assert.equal(actual, url);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.ok(init.signal instanceof AbortSignal);
    assert.deepEqual(init.headers, url === FIX_ERROR ? { 'Content-Type': 'application/json' } :
      { Accept: 'application/json', 'Content-Type': 'application/json' });
    assert.deepEqual(JSON.parse(init.body), body);
  }
});

test('seller routing falls back to global fetch without a binding or for a different origin', async t => {
  const globalFetch = t.mock.method(globalThis, 'fetch', (url) => {
    const challenge = url === FIX_ERROR ? terms : { ...paidFlow.challenge(), resource: { url } };
    return Response.json(challenge, { status: 402, headers: { 'PAYMENT-REQUIRED': encoded(challenge) } });
  });
  assert.equal((await callFixError({ input })).status, 402);
  const SELLER = { fetch: () => assert.fail('Unexpected production service binding') };
  const bindingFetch = t.mock.method(SELLER, 'fetch');
  const staging = { ...publicEnv, HYPERXOSIST_PAYMENT_ENVIRONMENT: 'staging', SELLER };
  const response = await send('/mcp', 'tools/call', {
    name: 'hyperxosist_execute', arguments: { input: { keywords: 'Synthetic staging quote' } },
  }, '', staging);
  const { structuredContent } = (await response.json()).result;
  assert.equal(structuredContent.stage, 'payment_required');
  assert.equal(globalFetch.mock.callCount(), 2);
  assert.equal(globalFetch.mock.calls[0].arguments[0], FIX_ERROR);
  assert.notEqual(new URL(globalFetch.mock.calls[1].arguments[0]).origin, new URL(FIX_ERROR).origin);
  assert.equal(bindingFetch.mock.callCount(), 0);
});

test('seller diagnostics report only safe metadata for errors and unexpected responses', async t => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const privateText = `${input.error} ${signature} Bearer test-token`;
  const SELLER = { fetch: () => new Response(privateText, {
    status: 502, headers: { 'Content-Type': 'text/html; marker=' + signature },
  }) };
  const bindingFetch = t.mock.method(SELLER, 'fetch');
  const globalFetch = t.mock.method(globalThis, 'fetch', () => {
    const error = new TypeError(privateText);
    error.name = privateText;
    throw error;
  });
  const params = { name: TOOL, arguments: { input, paymentSignature: signature, confirmPayment: true } };
  for (const workerEnv of [{ ...publicEnv, SELLER }, publicEnv]) {
    const response = await send('/mcp', 'tools/call', params, 'test-token', workerEnv);
    assert.equal((await response.json()).result.structuredContent.reconcileBeforeRetry, true);
  }
  assert.equal(bindingFetch.mock.callCount(), 1);
  assert.equal(globalFetch.mock.callCount(), 1);
  const lines = warnings.mock.calls.map(call => call.arguments[0]);
  assert.deepEqual(lines.map(JSON.parse), [
    { path: '/fix-error', transport: 'binding', status: 502, contentType: 'text/html', errorName: null, errorMessage: null },
    { path: '/fix-error', transport: 'fetch', status: null, contentType: null, errorName: 'Error',
      errorMessage: 'Seller subrequest failed; details redacted.' },
  ]);
  for (const value of [signature, input.error, 'test-token']) assert.ok(!lines.join('\n').includes(value));
});

test('public A2A card describes only Bearer-authenticated JSON-RPC quotes', async () => {
  const path = '/.well-known/agent-card.json';
  const response = await worker.fetch(new Request(`https://mcp.kgninja.dev${path}`), publicEnv);
  assert.equal(response.status, 200);
  const card = await response.json();
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(card.version, pkg.version);
  assert.equal(card.protocolVersion, '0.3.0');
  assert.equal(card.name, 'HyperXosist-Agent');
  assert.match(card.description, /unsigned/);
  assert.equal(card.url, 'https://mcp.kgninja.dev/a2a');
  assert.equal(card.preferredTransport, 'JSONRPC');
  assert.deepEqual(card.defaultInputModes, ['application/json']);
  assert.deepEqual(card.defaultOutputModes, ['application/json']);
  assert.deepEqual(card.capabilities, { streaming: false, pushNotifications: false, stateTransitionHistory: false });
  assert.deepEqual(card.securitySchemes, { bearerAuth: { type: 'http', scheme: 'bearer' } });
  assert.deepEqual(card.security, [{ bearerAuth: [] }]);
  assert.deepEqual(card.skills.map(skill => skill.id), ['fix-error-receipt']);
  assert.match(card.skills[0].description, /0\.01 USDC.*https:\/\/api\.kgninja\.dev\/payment-options\.json/);
  const discovery = await (await worker.fetch(new Request('https://mcp.kgninja.dev/.well-known/mcp.json'), publicEnv)).json();
  assert.equal(discovery.a2aAgentCard, `https://mcp.kgninja.dev${path}`);
});

test('A2A discovery keeps the staging host in both endpoint links', async () => {
  const origin = 'https://hyperxosist-remote-mcp-staging.example.com';
  const staging = { ...env, HYPERXOSIST_MCP_PAYMENT_ENVIRONMENT: 'staging' };
  const cardPath = '/.well-known/agent-card.json';
  const card = await (await worker.fetch(new Request(origin + cardPath), staging)).json();
  const mcp = await (await worker.fetch(new Request(origin + '/.well-known/mcp.json'), staging)).json();
  assert.equal(card.url, origin + '/a2a');
  assert.equal(mcp.a2aAgentCard, origin + cardPath);
});

test('A2A requires Bearer auth in public-free mode and does not send unsupported requests', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', mockQuote);
  for (const token of ['', 'wrong-token']) {
    const response = await send('/a2a', 'message/send', a2aParams(input), token);
    assert.equal(response.status, 401);
    assert.match(response.headers.get('www-authenticate'), /^Bearer /);
  }
  assert.equal((await send('/a2a', 'message/send', a2aParams(input), '', {
    ...publicEnv, HYPERXOSIST_MCP_TOKEN: '',
  })).status, 503);
  const unsupported = await (await send('/a2a', 'message/stream', a2aParams(input))).json();
  assert.deepEqual(unsupported, { jsonrpc: '2.0', id: 4, error: { code: -32601, message: 'Method not found' } });
  for (const data of [{ ...input, paymentSignature: signature }, {}, { error: ' ' }]) {
    const invalid = await (await send('/a2a', 'message/send', a2aParams(data))).json();
    assert.equal(invalid.error.code, -32602);
  }
  const staged = await (await send('/a2a', 'message/send', a2aParams(input), 'test-token', {
    ...publicEnv, HYPERXOSIST_PAYMENT_ENVIRONMENT: 'staging',
  })).json();
  assert.equal(staged.error.data.code, 'payment_configuration_unavailable');
  assert.equal(fetch.mock.callCount(), 0);
});

test('A2A rejects unsupported output modes before requesting a quote', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', mockQuote);
  const params = { ...a2aParams(input), configuration: { acceptedOutputModes: ['text/plain'] } };
  const { error } = await (await send('/a2a', 'message/send', params)).json();
  assert.deepEqual(error, { code: -32005, message: 'Incompatible content types' });
  assert.equal(fetch.mock.callCount(), 0);
});

test('A2A accepts JSON MIME variants and wildcards', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', mockQuote);
  for (const mode of ['Application/JSON; charset=utf-8', 'application/*', '*/*']) {
    const params = { ...a2aParams(input), configuration: { acceptedOutputModes: ['text/plain', mode] } };
    const { result } = await (await send('/a2a', 'message/send', params)).json();
    assert.deepEqual(result.parts[0].data, { resource: FIX_ERROR, paymentRequired: terms });
  }
  assert.equal(fetch.mock.callCount(), 3);
});

test('A2A sends one unsigned POST and returns requirements in a result message', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', mockQuote);
  const params = a2aParams(input);
  params.configuration = { acceptedOutputModes: ['application/json'] };
  params.metadata = { client: 'a2a-sdk' };
  Object.assign(params.message, {
    contextId: 'context', taskId: 'task', referenceTaskIds: ['related-task'], metadata: { source: 'test' },
    extensions: ['https://example.com/extension'],
  });
  params.message.parts[0].metadata = { format: 'fix-error' };
  const response = await send('/a2a', 'message/send', params);
  assert.equal(response.status, 200);
  const { id, result } = await response.json();
  assert.equal(id, 4);
  assert.equal(result.kind, 'message');
  assert.equal(result.role, 'agent');
  assert.ok(result.messageId);
  assert.deepEqual(result.parts, [{ kind: 'data', data: { resource: FIX_ERROR, paymentRequired: terms } }]);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(url, FIX_ERROR);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['PAYMENT-SIGNATURE'], undefined);
  assert.deepEqual(JSON.parse(init.body), input);
});

test('MCP lists the paid Fix Error schema, returns an unsigned quote and refuses unconfirmed proofs', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', mockQuote);
  const list = await (await send('/mcp', 'tools/list', {}, '')).json();
  const definition = list.result.tools.find(tool => tool.name === TOOL);
  assert.deepEqual(definition.annotations, list.result.tools.find(tool => tool.name === 'hyperxosist_execute').annotations);
  const { confirmPayment, ...properties } = fixErrorToolSchema.properties;
  assert.deepEqual(definition.inputSchema.properties.input.properties, properties);
  assert.deepEqual(definition.inputSchema.properties.input.required, ['error']);
  assert.equal((await callFixError({ input, paymentSignature: signature })).error, 'payment_confirmation_required');
  assert.equal((await callFixError({ input })).status, 402);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(fetch.mock.calls[0].arguments[1].headers['PAYMENT-SIGNATURE'], undefined);
  const staged = core.createToolDispatcher(undefined, { paymentEnvironment: 'staging' });
  const stagedResult = await staged(TOOL, { input, paymentEnvironment: 'production' });
  assert.equal(stagedResult.structuredContent.error, 'payment_configuration_unavailable');
  assert.equal(fetch.mock.callCount(), 1);
});

test('MCP signed Fix Error sends one bound POST, parses the receipt and logs no proof or body', async t => {
  const logs = t.mock.method(console, 'log', () => {});
  const receipt = {
    root_cause: 'Missing dependency', next_command: 'npm ci', retry_plan: ['Review the lockfile'],
    risk_note: 'Review first', prevention_note: 'Commit the lockfile', generated_at: '2026-09-07T00:00:00Z',
  };
  const settlement = { success: true };
  const fetch = t.mock.method(globalThis, 'fetch', () => Response.json({
    status: 'paid', service: 'Agent Error Fix Receipt', version: 'synthetic', mode: 'mainnet', network: 'eip155:8453',
    real_revenue: false, input_received: true, request_id: 'synthetic', revenue_proof_log: 'synthetic',
    durable_revenue_log: false, post_payment_retry_path: 'Do not repurchase', receipt,
  }, { headers: { 'PAYMENT-RESPONSE': encoded(settlement) } }));
  const result = await callFixError({ input, paymentSignature: signature, confirmPayment: true });
  assert.deepEqual(result, { ok: true, status: 200, receipt, paymentResponse: settlement, settlementEvidence: 'unverified' });
  assert.equal(fetch.mock.callCount(), 1);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(url, FIX_ERROR);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.equal(init.headers['PAYMENT-SIGNATURE'], signature);
  assert.deepEqual(JSON.parse(init.body), input);
  assert.ok(logs.mock.callCount() > 0);
  await send('/mcp', signature, { name: input.error }, '');
  await send('/mcp', 'tools/call', { name: input.error, arguments: {} }, '');
  const logged = JSON.stringify(logs.mock.calls.map(call => call.arguments));
  for (const value of [signature, ...Object.values(input)]) assert.ok(!logged.includes(value));
});

test('MCP signed Fix Error requires reconciliation on ambiguous results without retrying', async () => {
  for (const fetch of [
    () => { throw new Error('synthetic fetch failure'); },
    () => new Promise(() => {}),
    () => new Response('invalid receipt', { status: 200 }),
    mockQuote,
  ]) {
    let attempts = 0;
    const dispatch = core.createToolDispatcher(undefined, {
      fetch: (...args) => { attempts += 1; return fetch(...args); },
      timeoutMs: 20,
    });
    const { structuredContent } = await dispatch(TOOL, { input, paymentSignature: signature, confirmPayment: true });
    assert.equal(structuredContent.ok, false);
    assert.equal(structuredContent.reconcileBeforeRetry, true);
    assert.equal(attempts, 1);
  }
});
