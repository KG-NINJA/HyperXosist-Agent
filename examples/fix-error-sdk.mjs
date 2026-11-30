import { requestFixErrorReceipt } from '../fix-error-client.mjs';

const live = process.argv.includes('--live');
const input = {
  command: 'npm run build',
  error: 'Error: Cannot find module hono',
  environment: 'Synthetic Node.js build; no credentials',
};
const mockFetch = async () => new Response(null, {
  status: 402,
  headers: {
    'PAYMENT-REQUIRED': Buffer.from(JSON.stringify({
      x402Version: 2,
      resource: { url: 'https://api.kgninja.dev/fix-error' },
      accepts: [{
        scheme: 'exact',
        network: 'eip155:8453',
        asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        amount: '10000',
        payTo: '0x4D7d842536De9Eb491AE2300126B3CDdE7B0aDE3',
      }],
    })).toString('base64'),
  },
});

const result = await requestFixErrorReceipt(input, { fetch: live ? globalThis.fetch : mockFetch });
console.log(live ? 'Live unsigned quote (no wallet)' : 'Offline quote example (mocked)');
console.log(JSON.stringify(result, null, 2));
if (!result.paymentRequired) process.exitCode = 1;
