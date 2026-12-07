# CI optimization report

## Checklist

- [x] Read repository guidance and inventory the active workflows.
- [ ] Add pull-request verification and gate it by changed paths.
- [ ] Filter Cloudflare deployments and reduce job overhead.
- [ ] Validate workflows and local commands, then record estimated savings.

## Baseline at `121b00f`

The root README describes both the retired Deno deployment and the live Cloudflare Worker. The checkout has no `AGENTS.md`, separate CI documentation, or local composite actions. The active workflow runs package commands directly. `scripts/build.ts` belongs to the retired Deno build path.

| Workflow | Triggers | Job and runner | Work and verification | Observed runner time |
| --- | --- | --- | --- | --- |
| `Cloudflare Deploy` (`cloudflare-deploy.yml`) | Push to `development` and manual dispatch | `deploy`, `ubuntu-latest` | Installs Bun dependencies and attempts Deno dependency installation. When enabled by the existing deployment condition, builds the Vite SPA and deploys the Worker and assets with Wrangler 4.20.3. | 21s and 31s with build and deploy skipped, 37s with a successful build and failed Wrangler step. Roughly 0.35–0.62 runner minutes per job. |

Timings come from the public Actions jobs API for the three Cloudflare runs returned by `GET /repos/ubiquity/pay.ubq.fi/actions/runs?per_page=30` ([21s](https://github.com/ubiquity/pay.ubq.fi/actions/runs/38311829274), [31s](https://github.com/ubiquity/pay.ubq.fi/actions/runs/38306467117), [37s](https://github.com/ubiquity/pay.ubq.fi/actions/runs/38306145792)). Install steps took 14–22s and the measured Vite build took 10s. The sample contains no successful Wrangler step, so a successful end-to-end deployment may take longer.

The active workflow provides zero pull-request checks. The Bun suite covers permit-invalidation utilities and the Worker claim handler. The deployment already runs on one standard Linux runner, checks out one commit, and has no matrix, tag, feature-branch push, draft-specific, or scheduled runs.
