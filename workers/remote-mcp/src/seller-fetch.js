const sellerOrigin = 'https://api.kgninja.dev';
const paths = new Set(['/fix-error', '/hyperxosist-query']);
const contentTypes = new Set(['application/json', 'application/problem+json', 'application/octet-stream', 'text/html', 'text/plain']);
const errorNames = new Set(['AbortError', 'Error', 'NetworkError', 'TimeoutError', 'TypeError']);
const errorMessages = new Set([
  'Network connection lost.', 'Subrequest failed.', 'fetch failed', 'Failed to fetch',
  'Too many subrequests.', 'The operation was aborted.',
]);

function diagnostic(path, transport, response, error) {
  const type = response?.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  // Exception text and content types can contain arbitrary request or upstream data.
  console.warn(JSON.stringify({
    path: paths.has(path) ? path : 'unknown',
    transport,
    status: response?.status ?? null,
    contentType: contentTypes.has(type) ? type : type ? 'other' : null,
    errorName: error ? (errorNames.has(error.name) ? error.name : 'Error') : null,
    errorMessage: error ? (errorMessages.has(error.message) ? error.message : 'Seller subrequest failed; details redacted.').slice(0, 200) : null,
  }));
}

export function createSellerFetch(env) {
  return async (url, init) => {
    const { origin, pathname } = new URL(url);
    const binding = origin === sellerOrigin ? env.SELLER : undefined;
    const transport = binding ? 'binding' : 'fetch';
    let response;
    try {
      response = await (binding ? binding.fetch(url, init) : globalThis.fetch(url, init));
    } catch (error) {
      diagnostic(pathname, transport, null, error);
      throw error;
    }
    const signed = new Headers(init?.headers).has('PAYMENT-SIGNATURE');
    const type = response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
    if (response.status !== (signed ? 200 : 402) || response.redirected ||
        (type && type !== 'application/json' && type !== 'application/problem+json') ||
        (!signed && !response.headers.has('PAYMENT-REQUIRED'))) {
      diagnostic(pathname, transport, response);
    }
    return response;
  };
}
