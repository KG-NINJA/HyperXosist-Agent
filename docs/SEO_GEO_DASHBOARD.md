# Daily SEO/GEO dashboard refresh

From a clean checkout of HyperXosist-Agent, run:

```sh
npm run seo-geo:refresh -- --pr
```

The session needs Node.js, Git, and an authenticated GitHub CLI with read access
to private `KG-NINJA/GrowthOS` and permission to push a branch and open a PR in
`KG-NINJA/HyperXosist-Agent`. The command uses the existing authentication; no
new secret, GitHub Pro, or private Pages deployment is needed.

The command compares against public `main`, skips an identical open refresh PR
that includes current `main`, and prints `no change` when there is nothing new to
propose. Otherwise it pushes a dedicated branch and opens a dated PR. It never pushes to `main` or
merges; GitHub Pages picks up the refresh after the PR is merged.

For local review, `npm run seo-geo:refresh -- --check` does not write and returns
0 (unchanged), 1 (changed), or 2 (error). Without a flag it updates
`seo-geo.html` locally only if the allowlisted measurements or record state
changed. Build time and commit SHA churn alone don't cause a new refresh.

## GrowthOS record contract

The GrowthOS handoffs track this contract for [dot (#24)](https://github.com/KG-NINJA/GrowthOS/issues/24)
and [Muse (#25)](https://github.com/KG-NINJA/GrowthOS/issues/25).

- Use `experiments/<agent>/EXP-YYYYMMDD-<agent>-<slug>.json` with matching
  `experiment_id` and `agent_id` (`dot` or `muse`) and a UTC
  `timestamp_utc`. Use a non-sensitive slug: the GitHub record link is public,
  although its destination still requires access to GrowthOS.
- Opt in with `acquisition_channel: "seo"`, `"geo"`, or `"seo-geo"`.
  Other channels, including Muse's `community` records, are not exported.
- Use `indexed_pages`, `ranking_queries`, `ai_answer_mentions`, and
  `referral_visits` in `baseline` and/or `measured_results`. Counts are
  nonnegative integers. Use `null` when unknown, never 0 unless measured zero.
- Optional retrieval proxies are `baseline.pre_release_owned_urls_top_8_per_query`
  and `measured_results.post_release_owned_urls_top_8_per_query`. Use counts
  from 0 to 8 (or `null`), in the same fixed query order. These are not outcomes.
- Records on GrowthOS `main` are merged. New files in open same-repository
  `dot/*` or `muse/*` PRs targeting `main` are provisional; the branch must
  match the record owner. Submit corrections as new records under the GrowthOS
  immutable-record policy.

Only the allowlisted measurements, timestamps, record links, record count,
and provisional/merged state appear on the public page. Customer data, revenue,
costs, internal notes, hypotheses, actions, credentials, and raw evidence
(including evidence URLs) stay private.
