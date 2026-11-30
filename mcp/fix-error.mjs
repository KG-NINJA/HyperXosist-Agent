import { buildFixErrorRequest } from '../buyer-preflight.mjs';
import { readFixErrorReceipt } from '../fix-error-response.mjs';
import paymentEndpoints from '../payment-endpoints.js';
import paidExecution from '../paid-execution.js';

const {
  boundedWait, cancelBody, createAbortState, decodeBase64Json,
  headers: paymentHeaders, normalizeSignature, readResponseBody,
} = paidExecution;

export async function executeFixError(input, options = {}) {
  const { paymentSignature, confirmPayment, paymentEnvironment, serverPaymentEnvironment, signal, timeoutMs } = options;
  const fail = error => ({ ok: false, error });
  if (paymentSignature != null && confirmPayment !== true) return fail('payment_confirmation_required');
  const signature = normalizeSignature(paymentSignature);
  if (!signature.ok || (paymentSignature != null && !signature.value)) return fail('invalid_payment_signature');

  let request;
  try {
    request = buildFixErrorRequest(input);
  } catch {
    return fail('invalid_input');
  }
  const { url, headers, method, body } = request;
  try {
    const server = paymentEndpoints.resolve(serverPaymentEnvironment);
    const payment = paymentEndpoints.resolve(paymentEnvironment ?? server.environment);
    if (server.fixErrorEndpoint !== url || payment.fixErrorEndpoint !== url) return fail('payment_configuration_unavailable');
  } catch {
    return fail('invalid_payment_environment');
  }
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return fail('fetch_unavailable');
  if (signal?.aborted) return fail('aborted');
  if (options.sellerUserAgent) headers['User-Agent'] = options.sellerUserAgent;
  if (signature.value) headers[paymentHeaders.paymentSignature] = signature.value;

  const abort = createAbortState(signal, timeoutMs);
  let response;
  let attempted = false;
  const failure = (error, status) => ({
    ...fail(error),
    ...(status === undefined ? {} : { status }),
    ...(attempted && signature.value ? { reconcileBeforeRetry: true } : {}),
  });
  try {
    response = await boundedWait(() => {
      attempted = true;
      return fetchImpl(url, {
        method, headers, body, redirect: 'manual', credentials: 'omit', signal: abort.signal,
      });
    }, abort.signal);
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      return failure('invalid_or_unavailable_response');
    }
    if (response.status === 402) {
      const paymentRequired = decodeBase64Json(response.headers.get(paymentHeaders.paymentRequired));
      if (paymentRequired?.x402Version !== 2 || paymentRequired.resource?.url !== url ||
          !Array.isArray(paymentRequired.accepts) || paymentRequired.accepts.length === 0) {
        return failure('invalid_payment_challenge', 402);
      }
      return {
        ok: false, status: 402, resource: url, paymentRequired,
        ...(signature.value ? { reconcileBeforeRetry: true } : {}),
      };
    }
    if (response.status !== 200) return failure('upstream_error', response.status);
    if (!signature.value) return failure('unexpected_unpaid_success', 200);
    const receipt = readFixErrorReceipt(await readResponseBody(response, abort.signal));
    const paymentResponse = decodeBase64Json(response.headers.get(paymentHeaders.paymentResponse));
    return {
      ok: true, status: 200, receipt, settlementEvidence: 'unverified',
      ...(paymentResponse ? { paymentResponse } : {}),
    };
  } catch {
    return failure(abort.signal.aborted ? 'aborted' : 'invalid_or_unavailable_response', response?.status);
  } finally {
    cancelBody(response);
    abort.cleanup();
  }
}
