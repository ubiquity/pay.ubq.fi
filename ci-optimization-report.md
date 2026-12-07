# CI optimization report

## Checklist

- [x] Read repository guidance and inventory the active workflows.
- [x] Add pull-request verification and gate it by changed paths.
- [x] Filter Cloudflare deployments and reduce job overhead.
- [ ] Validate workflows and local commands, then record estimated savings.

## Baseline at `121b00f`

The root README describes both the retired Deno deployment and the live Cloudflare Worker. The checkout has no `AGENTS.md`, separate CI documentation, or local composite actions. The active workflow runs package commands directly. `scripts/build.ts` belongs to the retired Deno build path.

| Workflow | Triggers | Job and runner | Work and verification | Observed runner time |
| --- | --- | --- | --- | --- |
| `Cloudflare Deploy` (`cloudflare-deploy.yml`) | Push to `development` and manual dispatch | `deploy`, `ubuntu-latest` | Installs Bun dependencies and attempts Deno dependency installation. When enabled by the existing deployment condition, builds the Vite SPA and deploys the Worker and assets with Wrangler 4.20.3. | 21s and 31s with build and deploy skipped, 37s with a successful build and failed Wrangler step. Roughly 0.35–0.62 runner minutes per job. |

Timings come from the public Actions jobs API for the three Cloudflare runs returned by `GET /repos/ubiquity/pay.ubq.fi/actions/runs?per_page=30` ([21s](https://github.com/ubiquity/pay.ubq.fi/actions/runs/38311829274), [31s](https://github.com/ubiquity/pay.ubq.fi/actions/runs/38306467117), [37s](https://github.com/ubiquity/pay.ubq.fi/actions/runs/38306145792)). Install steps took 14–22s and the measured Vite build took 10s. The sample contains no successful Wrangler step, so a successful end-to-end deployment may take longer.

The active workflow provides zero pull-request checks. The Bun suite covers permit-invalidation utilities and the Worker claim handler. The deployment already runs on one standard Linux runner, checks out one commit, and has no matrix, tag, feature-branch push, draft-specific, or scheduled runs.

## Pull-request and default-branch verification

The new `CI` workflow runs on pull requests, including drafts, and pushes to `development`. `changes` uses the pull request's merge base or the default-branch push's before/after commits. The diff includes deletions and both sides of renames. An unavailable comparison enables verification. The job runs on `ubuntu-latest` with a two-minute timeout and always provides a check on triggered pull requests.

`verify` shares one Bun install between the two existing suites and runs the full `bun test` command on relevant pull requests and default-branch pushes. It uses `ubuntu-latest` with a five-minute timeout. Bun 1.4.0's `--changed` selected the expected suites for modified imports in a scratch checkout. Deleting an imported file produced zero tests and exit code 0, so CI uses the full suite. The complete suite passed 12 tests in about 0.1s locally.

Only changes limited to the root README, agent guidance, this report, or Markdown under `specs/` skip `verify`. Workflow files, dependencies, lockfiles, toolchain files, shared configuration, and any other paths enable it. CI cancels superseded runs per pull request. On `development`, only a newer `verify` job supersedes branch verification, so a docs-only push leaves testing for a preceding code push running. The package cache is keyed on OS, architecture, Bun version, package manifest, and lockfile. Every `verify` run performs a frozen install and runs the suite.

## Cloudflare deployment

A `development` push skips `Cloudflare Deploy` when it changes only the root README, agent guidance, this report, one of the five current spec documents, or either existing Bun test file. The ignore list uses exact paths so that a mixed push can still match within GitHub's 300-file comparison window. All other paths remain eligible, including new files, build configuration, lockfiles, toolchain files, and workflows. Manual dispatch always remains eligible.

`deploy` retains its name, commands, build and deployment conditions, and Wrangler version. It uses a shallow checkout with credentials discarded and a ten-minute timeout. Pushes and dispatches share one deployment concurrency group with `cancel-in-progress: false`. GitHub may replace a pending run while the active deployment finishes. Bun and Deno cache downloaded packages using dependency file hashes. The installs, Vite build, and Wrangler packaging still execute on eligible runs under their existing conditions.
