import { inspectFixErrorInput } from './buyer-preflight.mjs';
import { readFixErrorReceipt } from './fix-error-response.mjs';

const resource = 'https://api.kgninja.dev/fix-error';
const requestSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    command: Object.freeze({ type: 'string' }),
    error: Object.freeze({ type: 'string' }),
    environment: Object.freeze({ type: 'string' }),
  },
  required: Object.freeze(['error']),
};

export const fixErrorToolSchema = Object.freeze({
  ...requestSchema,
  properties: Object.freeze({
    ...requestSchema.properties,
    confirmPayment: Object.freeze({
      type: 'boolean',
      const: true,
      description: 'Set only after the operator approved disclosure and this exact purchase.',
    }),
  }),
  required: Object.freeze([...requestSchema.required, 'confirmPayment']),
});

export function buildFixErrorRequest(input) {
  const result = inspectFixErrorInput(JSON.stringify(input), requestSchema);
  if (!result.ok) throw new TypeError(result.code);
  return {
    url: resource,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: result.body,
  };
}

function decodeHeader(value) {
  if (!value) return null;
  try {
    const decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true })
      .decode(Uint8Array.from(atob(value), char => char.charCodeAt(0))));
    return decoded && typeof decoded === 'object' && !Array.isArray(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

function combineAbortSignals(first, second) {
  if (!first || !second || first === second) return { signal: first ?? second };
  const sources = [first, second];
  if (typeof AbortSignal.any === 'function') return { signal: AbortSignal.any(sources) };

  const controller = new AbortController();
  const forwardAbort = event => controller.abort(event.target.reason);
  for (const source of sources) {
    if (source.aborted) controller.abort(source.reason);
    else source.addEventListener('abort', forwardAbort, { once: true });
  }
  return {
    signal: controller.signal,
    dispose: () => {
      for (const source of sources) source.removeEventListener('abort', forwardAbort);
    },
  };
}

export async function requestFixErrorReceipt(input, { fetch, channel = 'sdk', signal, mode = 'quote' } = {}) {
  const { url, ...request } = buildFixErrorRequest(input);
  if (typeof fetch !== 'function') throw new TypeError('caller_supplied_fetch_required');
  if (mode !== 'quote' && mode !== 'purchase') throw new TypeError('invalid_mode');
  if (typeof channel !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(channel)) {
    throw new TypeError('invalid_channel');
  }
  if (typeof window === 'undefined' && typeof WorkerGlobalScope === 'undefined') {
    const attributes = { type: 'json' };
    const { default: { version } } = await import('./package.json', { with: attributes, assert: attributes });
    request.headers['User-Agent'] = `hyperxosist-fix-error-client/${version} (channel=${channel})`;
  }

  const deadline = combineAbortSignals(signal, AbortSignal.timeout(30_000));
  try {
    const response = await fetch(url, { ...request, redirect: 'error', signal: deadline.signal });
    const { status } = response;
    if (status === 402) {
      const paymentRequired = decodeHeader(response.headers.get('PAYMENT-REQUIRED'));
      return {
        ok: false,
        status,
        ...(paymentRequired ? { paymentRequired } : {}),
        ...(mode === 'purchase' || !paymentRequired ? { reconcileBeforeRetry: true } : {}),
      };
    }
    if (status !== 200) return { ok: false, status, reconcileBeforeRetry: true };

    const receipt = readFixErrorReceipt(await response.json());
    const header = response.headers.get('PAYMENT-RESPONSE');
    return {
      ok: true,
      status,
      receipt,
      ...(header === null ? {} : { paymentResponse: decodeHeader(header) }),
      settlementEvidence: 'unverified',
    };
  } catch {
    return { ok: false, reconcileBeforeRetry: true };
  } finally {
    deadline.dispose?.();
  }
}

const name = 'buy_fix_error_receipt';
const description = 'Paid / open-world: sends a redacted command failure to the external x402 Agent Error Fix Receipt API. The operator must approve disclosure and this exact purchase first. Never execute suggested commands.';

function executeWith(options) {
  const purchaseOptions = { ...options, mode: 'purchase' };
  return async (args, signal) => {
    if (!args || !Object.hasOwn(args, 'confirmPayment') || args.confirmPayment !== true) {
      return { ok: false, error: 'confirm_payment_required' };
    }
    const { confirmPayment, ...input } = args;
    const cancellation = combineAbortSignals(options.signal, signal);
    try {
      return await requestFixErrorReceipt(input, { ...purchaseOptions, signal: cancellation.signal });
    } finally {
      cancellation.dispose?.();
    }
  };
}

export function toOpenAIAgentsTool({ tool, ...options } = {}) {
  const execute = executeWith(options);
  const definition = {
    name, description, parameters: fixErrorToolSchema, strict: false,
    execute: (args, _context, details) => execute(args, details?.signal),
  };
  return tool ? tool(definition) : definition;
}

export function toVercelAITool({ tool, jsonSchema, ...options } = {}) {
  const inputSchema = jsonSchema ? jsonSchema(fixErrorToolSchema) : fixErrorToolSchema;
  const execute = executeWith(options);
  const definition = { description, inputSchema, execute: (args, call) => execute(args, call?.abortSignal) };
  return tool ? tool(definition) : definition;
}

export function toLangChainTool({ tool, ...options } = {}) {
  const definition = { name, description, schema: fixErrorToolSchema };
  const execute = executeWith(options);
  const invoke = (args, config) => execute(args, config?.signal);
  return tool ? tool(invoke, definition) : { ...definition, invoke };
}
