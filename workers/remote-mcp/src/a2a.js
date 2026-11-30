import { executeFixError } from '../../../mcp/fix-error.mjs';
import core from '../../../mcp/core.js';

export const AGENT_CARD_PATH = '/.well-known/agent-card.json';
export const A2A_PATH = '/a2a';
const jsonMode = 'application/json';

const agentCard = {
  protocolVersion: '0.3.0',
  name: 'HyperXosist-Agent',
  description: 'Obtain an unsigned x402 quote for the Agent Error Fix Receipt.',
  version: core.version,
  preferredTransport: 'JSONRPC',
  capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
  defaultInputModes: [jsonMode],
  defaultOutputModes: [jsonMode],
  securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
  security: [{ bearerAuth: [] }],
  skills: [{
    id: 'fix-error-receipt',
    name: 'Agent Error Fix Receipt',
    description: 'Quote only. Send one data part with a redacted command failure. The receipt purchase costs 0.01 USDC on Base via x402; see https://api.kgninja.dev/payment-options.json for current terms. Purchase separately through MCP or direct HTTP.',
    tags: ['command-error', 'x402', 'quote'],
  }],
};

export function agentCardFor(origin) {
  return { ...agentCard, url: `${origin}${A2A_PATH}` };
}

function hasOnlyKeys(value, keys) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key));
}

function acceptsJson(mode) {
  if (typeof mode !== 'string') return false;
  const mime = mode.split(';', 1)[0].trim().toLowerCase();
  return mime === jsonMode || mime === 'application/*' || mime === '*/*';
}

export async function handleA2A(body, { paymentEnvironment, signal, headers, fetch }) {
  const id = body?.id;
  const validId = typeof id === 'string' || typeof id === 'number' || id === null;
  const reply = payload => Response.json({ jsonrpc: '2.0', id: validId ? id : null, ...payload }, { headers });
  const error = (code, message, data) => reply({ error: { code, message, ...(data ? { data } : {}) } });
  if (!hasOnlyKeys(body, ['jsonrpc', 'id', 'method', 'params']) || body.jsonrpc !== '2.0' ||
      typeof body.method !== 'string' || (id !== undefined && !validId)) {
    return error(-32600, 'Invalid Request');
  }
  // This interface has no notification methods. Notifications never initiate seller requests.
  if (id === undefined) return new Response(null, { status: 204, headers });
  if (body.method !== 'message/send') return error(-32601, 'Method not found');
  const message = body.params?.message;
  const part = message?.parts?.[0];
  if (!hasOnlyKeys(body.params, ['message', 'configuration', 'metadata']) ||
      !hasOnlyKeys(message, ['kind', 'role', 'messageId', 'parts', 'contextId', 'taskId', 'referenceTaskIds', 'metadata', 'extensions']) ||
      message.kind !== 'message' || message.role !== 'user' || typeof message.messageId !== 'string' ||
      !message.messageId || !Array.isArray(message.parts) || message.parts.length !== 1 ||
      !hasOnlyKeys(part, ['kind', 'data', 'metadata']) || part.kind !== 'data') {
    return error(-32602, 'Expected one user message with one data part.');
  }
  const outputModes = body.params.configuration?.acceptedOutputModes;
  if (Array.isArray(outputModes) && outputModes.length > 0 && !outputModes.some(acceptsJson)) {
    return error(-32005, 'Incompatible content types');
  }
  const quote = await executeFixError(part.data, { serverPaymentEnvironment: paymentEnvironment, signal, fetch });
  if (quote.error === 'invalid_input') return error(-32602, 'Invalid Fix Error input.');
  if (!quote.paymentRequired) return error(-32603, 'Fix Error quote unavailable.', { code: quote.error });
  return reply({
    result: {
      kind: 'message',
      messageId: crypto.randomUUID(),
      role: 'agent',
      parts: [{ kind: 'data', data: { resource: quote.resource, paymentRequired: quote.paymentRequired } }],
    },
  });
}
