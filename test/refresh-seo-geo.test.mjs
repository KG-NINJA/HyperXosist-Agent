import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { alreadyProposed, changed, collect, readSnapshot, render, summarize } from '../scripts/refresh-seo-geo.mjs';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/seo-geo-records.json', import.meta.url), 'utf8'));
const html = readFileSync(new URL('../seo-geo.html', import.meta.url), 'utf8');
const growth = 'KG-NINJA/GrowthOS';
const mainSha = 'a'.repeat(40);
const prSha = 'b'.repeat(40);
const keys = Object.keys(fixtures);
const path = key => `experiments/${fixtures[key].agent_id}/${fixtures[key].experiment_id}.json`;
const blobSha = key => String(keys.indexOf(key)).repeat(40);
const file = record => ({ encoding: 'base64', content: Buffer.from(JSON.stringify(record)).toString('base64') });
const head = (ref, repo = growth) => ({ ref, repo: { full_name: repo }, sha: prSha });

function remote(merged = ['dot', 'museCommunity'], options = {}) {
  const endpoints = new Map([
    ['git/ref/heads/main', { object: { sha: mainSha } }],
    [`git/trees/${mainSha}?recursive=1`, { tree: merged.map(key => ({ type: 'blob', path: path(key), sha: blobSha(key) })) }],
    ...keys.map(key => [`git/blobs/${blobSha(key)}`, file(fixtures[key])]),
    ['pulls?state=open&base=main&per_page=100', [
      { number: 13, head: head('muse/seo') },
      { number: 14, head: head('dot/metrics') },
      { number: 15, head: head('devin/slug') },
      { number: 16, head: head('muse/fork', 'another/GrowthOS') }
    ]],
    ['pulls/13', { state: 'open', head: { sha: options.race ? mainSha : prSha }, base: { ref: 'main' } }],
    ['pulls/14', { state: 'open', head: { sha: prSha }, base: { ref: 'main' } }],
    ['pulls/13/files?per_page=100', [
      { filename: path('museSeo'), status: 'added' },
      { filename: path('dot'), status: 'modified' },
      { filename: 'experiments/muse/EXP-20261130-muse-removed.json', status: 'removed' }
    ]],
    ['pulls/14/files?per_page=100', [{ filename: path('dot'), status: 'added' }]],
    ...keys.map(key => [`contents/${path(key)}?ref=${prSha}`, file(fixtures[key])])
  ]);
  return (repo, endpoint, paginate = false) => {
    assert.equal(repo, growth);
    assert.ok(endpoints.has(endpoint), `Unexpected request: ${endpoint}`);
    assert.equal(paginate, endpoint.includes('per_page=100'));
    return structuredClone(endpoints.get(endpoint));
  };
}

test('selects SEO/GEO measurements on main and open same-repo agent PRs; merged copy wins', () => {
  const { records } = collect(remote());
  assert.equal(records.length, 2);
  assert.deepEqual(records.map(record => [record.source, record.draft]), [
    [`https://github.com/${growth}/blob/${mainSha}/${path('dot')}`, false],
    [`https://github.com/${growth}/blob/${prSha}/${path('museSeo')}`, true]
  ]);
  assert.deepEqual(collect(remote(['museSeo'])).records.map(r => r.draft), [true, false]);
  assert.throws(() => collect(remote(undefined, { race: true })), /changed during refresh/);
});

test('publishes only allowlisted measures, preserving null versus 0', () => {
  const snapshot = collect(remote());
  const builtAt = '2026-11-30T09:00:00.000Z';
  const page = render(html, snapshot, builtAt);
  assert.doesNotMatch(page, /PRIVATE_EXAMPLE|999999|net_revenue_usd|customer_name|thread_replies/);
  assert.deepEqual(readSnapshot(page), { built_at: builtAt, ...snapshot });
  assert.deepEqual(snapshot.records[0].metrics, {
    indexed_pages: { before: null, after: 0 },
    ranking_queries: { before: null, after: null },
    ai_answer_mentions: { before: null, after: null },
    referral_visits: { before: null, after: null }
  });
  assert.deepEqual(snapshot.records[0].probes, { before: [0, null, 7], after: [0, 8, null, null] });
});

test('ignores generated time, unrelated revisions and order, but detects measurements and state', () => {
  const before = collect(remote());
  const after = structuredClone(before);
  after.built_at = '2030-11-30T12:00:00Z';
  after.records[0].source = after.records[0].source.replace(mainSha, prSha);
  after.records[0].observed_at = after.records[0].observed_at.replace('.000Z', '+00:00');
  after.records.reverse();
  assert.equal(changed(before, after), false);
  after.records[0].draft = false;
  assert.equal(changed(before, after), true);
  assert.match(summarize(before, after), /only record metadata changed/);
  after.records[0].metrics.referral_visits.after = 0;
  assert.match(summarize(before, after), /referral_visits.*1 record/);
  assert.equal(changed(before, { records: [] }), true);
});

test('an identical refresh PR must include current main to suppress a fresh proposal', () => {
  const latest = collect(remote());
  const currentMain = structuredClone(latest);
  currentMain.records[0].metrics.indexed_pages.after = 1;
  latest.records[0].metrics.indexed_pages.after = 2;
  assert.equal(changed(currentMain, latest), true);

  const publicRepo = 'KG-NINJA/HyperXosist-Agent';
  const previousMain = 'c'.repeat(40);
  function github(mergeBase) {
    const endpoints = new Map([
      ['pulls?state=open&base=main&per_page=100', [{ head: head('devin/1796050020-seo-geo-refresh', publicRepo) }]],
      [`contents/seo-geo.html?ref=${prSha}`, {
        encoding: 'base64',
        content: Buffer.from(render(html, latest, '2026-11-30T09:00:00.000Z')).toString('base64')
      }],
      [`compare/${mainSha}...${prSha}?per_page=1`, { merge_base_commit: { sha: mergeBase } }]
    ]);
    return (repo, endpoint) => {
      assert.equal(repo, publicRepo);
      assert.ok(endpoints.has(endpoint), `Unexpected request: ${endpoint}`);
      return endpoints.get(endpoint);
    };
  }

  assert.equal(alreadyProposed(latest, mainSha, github(previousMain)), false);
  assert.equal(alreadyProposed(latest, mainSha, github(mainSha)), true);
});
