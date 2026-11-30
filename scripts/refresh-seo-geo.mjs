import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const GROWTH = 'KG-NINJA/GrowthOS';
const PUBLIC = 'KG-NINJA/HyperXosist-Agent';
const PAGE = 'seo-geo.html';
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const METRICS = ['indexed_pages', 'ranking_queries', 'ai_answer_mentions', 'referral_visits'];
const CHANNELS = ['seo', 'geo', 'seo-geo'];
const RECORD = /^experiments\/(dot|muse)\/(EXP-\d{8}-\1-[a-z0-9][a-z0-9-]*)\.json$/;
const SHA = /^[a-f0-9]{40}$/;
const SNAPSHOT = /(<script id="snapshot" type="application\/json">)([^]*?)(<\/script>)/;
const REFRESH_BRANCH = /^devin\/\d+-seo-geo-refresh$/;

function run(program, ...args) {
  try {
    return execFileSync(program, args, {
      cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
  } catch (error) {
    const details = program === 'git' || args[0] === 'pr' ? error.stderr?.trim() : '';
    throw new Error(`${program} ${args[0]} failed${details ? ': ' + details : ''}`);
  }
}

function api(repo, endpoint, paginate = false) {
  const response = parse(run('gh', 'api', `repos/${repo}/${endpoint}`,
    ...(paginate ? ['--paginate', '--slurp'] : [])), 'Invalid GitHub API response');
  return paginate ? response.flat() : response;
}

function count(value, max = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value >= 0 && value <= max ? value : null;
}

function probeCounts(value) {
  return Array.isArray(value) && value.length ? value.map(n => count(n, 8)) : null;
}

function project(record, path, revision, draft) {
  const [, agent, id] = path.match(RECORD);
  if (!CHANNELS.includes(record.acquisition_channel)) return null;
  if (record.agent_id !== agent || record.experiment_id !== id) {
    throw new Error('SEO/GEO record identity does not match its path');
  }
  const stamp = record.timestamp_utc;
  if (typeof stamp !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(stamp)
      || !Number.isFinite(Date.parse(stamp))) {
    throw new Error('Invalid SEO/GEO measurement timestamp');
  }
  return {
    observed_at: new Date(stamp).toISOString(),
    source: `https://github.com/${GROWTH}/blob/${revision}/${path}`,
    draft,
    metrics: Object.fromEntries(METRICS.map(key => [key, {
      before: count(record.baseline?.[key]),
      after: count(record.measured_results?.[key])
    }])),
    probes: {
      before: probeCounts(record.baseline?.pre_release_owned_urls_top_8_per_query),
      after: probeCounts(record.measured_results?.post_release_owned_urls_top_8_per_query)
    }
  };
}

function decode(file) {
  if (file.encoding !== 'base64' || typeof file.content !== 'string') throw new Error('Cannot read GitHub file');
  return Buffer.from(file.content, 'base64').toString('utf8');
}

function parse(text, message) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(message);
  }
}

function ordered(records) {
  return Array.from(records).sort((a, b) => (
    Date.parse(a.observed_at) - Date.parse(b.observed_at)
    || sourcePath(a).localeCompare(sourcePath(b), 'en')
  ));
}

export function collect(read = api) {
  const records = new Map();
  const main = read(GROWTH, 'git/ref/heads/main').object.sha;
  if (!SHA.test(main)) throw new Error('Invalid GrowthOS main revision');
  const tree = read(GROWTH, `git/trees/${main}?recursive=1`);
  if (tree.truncated) throw new Error('GrowthOS main tree is truncated');

  function add(path, revision, draft, file) {
    if (records.has(path)) return;
    const record = project(parse(decode(file()), 'Invalid GrowthOS experiment JSON'), path, revision, draft);
    if (record) records.set(path, record);
  }

  for (const { type, path, sha } of tree.tree) {
    if (type !== 'blob' || !RECORD.test(path)) continue;
    if (!SHA.test(sha)) throw new Error('Invalid GrowthOS blob revision');
    add(path, main, false, () => read(GROWTH, `git/blobs/${sha}`));
  }

  const pulls = read(GROWTH, 'pulls?state=open&base=main&per_page=100', true);
  for (const { number, head } of pulls.sort((a, b) => a.number - b.number)) {
    const agent = /^(dot|muse)\/.+/.exec(head.ref)?.[1];
    if (!agent || head.repo?.full_name !== GROWTH) continue;
    if (!Number.isSafeInteger(number) || !SHA.test(head.sha)) throw new Error('Invalid GrowthOS pull request revision');
    const files = read(GROWTH, `pulls/${number}/files?per_page=100`, true);
    const current = read(GROWTH, `pulls/${number}`);
    if (current.state !== 'open' || current.head.sha !== head.sha || current.base.ref !== 'main') {
      throw new Error('GrowthOS pull request changed during refresh; rerun');
    }
    if (files.length >= 3000) throw new Error('GrowthOS pull request file list may be truncated');
    for (const { filename, status } of files) {
      if (status === 'removed' || filename.match(RECORD)?.[1] !== agent) continue;
      add(filename, head.sha, true, () => read(GROWTH, `contents/${filename}?ref=${head.sha}`));
    }
  }
  return { records: ordered(records.values()) };
}

function sourcePath(record) {
  const prefix = `https://github.com/${GROWTH}/blob/`;
  if (typeof record.source !== 'string' || !record.source.startsWith(prefix)) throw new Error('Invalid snapshot source');
  const rest = record.source.slice(prefix.length);
  if (!SHA.test(rest.slice(0, 40)) || rest[40] !== '/' || !RECORD.test(rest.slice(41))) {
    throw new Error('Invalid snapshot source');
  }
  return rest.slice(41);
}

function comparable(records) {
  return ordered(records).map(record => ({
    path: sourcePath(record),
    observed_at: new Date(record.observed_at).toISOString(),
    draft: record.draft,
    metrics: METRICS.map(key => [record.metrics[key]?.before ?? null, record.metrics[key]?.after ?? null]),
    probes: [record.probes.before, record.probes.after]
  }));
}

export function readSnapshot(html) {
  const match = SNAPSHOT.exec(html);
  if (!match) throw new Error('Missing SEO/GEO snapshot element');
  return JSON.parse(match[2]);
}

export function changed(before, after) {
  return JSON.stringify(comparable(before.records)) !== JSON.stringify(comparable(after.records));
}

export function render(html, snapshot, builtAt) {
  const payload = JSON.stringify({ built_at: builtAt, records: snapshot.records })
    .replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
  return html.replace(SNAPSHOT, (_, start, _old, end) => start + payload + end);
}

export function summarize(before, after) {
  const oldRecords = new Map(comparable(before.records).map(record => [record.path, record]));
  const newRecords = new Map(comparable(after.records).map(record => [record.path, record]));
  const keys = [...METRICS, 'pre_release_owned_urls_top_8_per_query', 'post_release_owned_urls_top_8_per_query'];
  const counts = new Map();
  for (const path of new Set([...oldRecords.keys(), ...newRecords.keys()])) {
    const oldRow = oldRecords.get(path);
    const newRow = newRecords.get(path);
    const oldValues = [...(oldRow?.metrics ?? METRICS.map(() => [null, null])), ...(oldRow?.probes ?? [null, null])];
    const newValues = [...(newRow?.metrics ?? METRICS.map(() => [null, null])), ...(newRow?.probes ?? [null, null])];
    keys.forEach((key, i) => {
      if (JSON.stringify(oldValues[i]) !== JSON.stringify(newValues[i])) counts.set(key, (counts.get(key) ?? 0) + 1);
    });
  }
  const bullets = keys.filter(key => counts.has(key)).map(key => `- \`${key}\`: ${counts.get(key)} record(s) changed`);
  return [`SEO/GEO measurement records: ${before.records.length} → ${after.records.length}.`,
    '', 'Changed measurements:', ...(bullets.length ? bullets : ['- None; only record metadata changed.'])].join('\n');
}

function publish(before, after, html, now, base) {
  const branch = `devin/${Math.floor(now.getTime() / 1000)}-seo-geo-refresh`;
  const title = `Refresh SEO/GEO dashboard (${now.toISOString().slice(0, 10)})`;
  run('git', 'switch', '--no-track', '-c', branch, base);
  writeFileSync(resolve(ROOT, PAGE), render(html, after, now.toISOString()));
  run('git', 'add', '--', PAGE);
  run('git', 'commit', '-m', title, '--', PAGE);
  run('git', 'push', '-u', 'origin', `HEAD:refs/heads/${branch}`);
  console.log(run('gh', 'pr', 'create', '--repo', PUBLIC, '--base', 'main', '--head', branch,
    '--title', title, '--body', summarize(before, after)));
}

export function alreadyProposed(after, base, read = api) {
  const pulls = read(PUBLIC, 'pulls?state=open&base=main&per_page=100', true);
  return pulls.some(({ head }) => head.repo?.full_name === PUBLIC
    && REFRESH_BRANCH.test(head.ref) && SHA.test(head.sha)
    && !changed(readSnapshot(decode(read(PUBLIC, `contents/${PAGE}?ref=${head.sha}`))), after)
    && read(PUBLIC, `compare/${base}...${head.sha}?per_page=1`).merge_base_commit.sha === base);
}

function main(args) {
  if (args.length > 1 || (args.length && !['--check', '--pr'].includes(args[0]))) {
    throw new Error('Usage: npm run seo-geo:refresh -- [--check|--pr]');
  }
  const mode = args[0];
  let base;
  if (mode === '--pr') {
    if (run('git', 'status', '--porcelain')) throw new Error('--pr requires a clean working tree');
    for (const extra of [[], ['--push']]) {
      const url = run('git', 'remote', 'get-url', '--all', ...extra, 'origin');
      if (!/^(?:https:\/\/(?:git-manager\.devin\.ai\/proxy\/)?github\.com\/|git@github\.com:)KG-NINJA\/HyperXosist-Agent(?:\.git)?\/?$/i.test(url)) {
        throw new Error('--pr requires origin to point to KG-NINJA/HyperXosist-Agent');
      }
    }
    run('git', 'fetch', 'origin', 'main');
    base = run('git', 'rev-parse', 'FETCH_HEAD');
  }
  const html = base ? run('git', 'show', `${base}:${PAGE}`) + '\n'
    : readFileSync(resolve(ROOT, PAGE), 'utf8');
  const before = readSnapshot(html);
  const after = collect();
  if (!changed(before, after) || (mode === '--pr' && alreadyProposed(after, base))) {
    console.log('no change');
    return 0;
  }
  if (mode === '--check') {
    console.log('changed');
    return 1;
  }
  const now = new Date();
  if (mode === '--pr') publish(before, after, html, now, base);
  else {
    writeFileSync(resolve(ROOT, PAGE), render(html, after, now.toISOString()));
    console.log(`Updated ${PAGE}: ${after.records.length} measurement record(s)`);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`SEO/GEO refresh failed: ${error.message}`);
    process.exitCode = 2;
  }
}
