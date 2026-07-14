# Paseo Rust Continuous Upstream Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Continuously import official Paseo changes into the downstream Rust fork through reviewable, classified pull requests without overwriting downstream-owned code or losing server/desktop behavior that must be ported.

**Architecture:** A bot-maintained `upstream-main` branch mirrors `getpaseo/paseo:main` exactly. A single rolling `sync/upstream-<short-sha>` branch starts from downstream `main`, merges that mirror, regenerates contracts, updates the parity ledger, and opens a human-reviewed PR. Conflict runs preserve human work and report the exact files instead of force-resetting the sync branch.

**Tech Stack:** Git, Node.js standard library, GitHub Actions, GitHub CLI, existing protocol/Rust generators, JSON ownership and parity ledgers.

## Global Constraints

- Phase 0 evidence must be accepted before enabling the scheduled workflow.
- `upstream-main` is the only branch the bot may force-update, and only with `--force-with-lease` against the SHA fetched at workflow start.
- Never force-push downstream `main`, release branches, or a sync branch containing human commits.
- Never resolve conflicts using repository-wide `ours` or `theirs` strategies.
- Never auto-merge contract, port-required, generated, dependency, workflow, release, persistence, security, provider, terminal, relay, or desktop changes.
- Initially every sync PR requires human review. UI/docs-only auto-merge requires a separate approved policy after at least twenty clean sync PRs.
- A sync PR must target exactly one recorded upstream SHA and include every commit between downstream's last accepted upstream SHA and that SHA.
- Generated protocol/Rust wire output must be regenerated in the sync branch, never hand-edited.
- The workflow may open/update PRs and one tracking issue; it may not publish releases, update secrets, restart daemons, or contact user state.
- All script tests use temporary Git repositories and local bare remotes; tests never push to GitHub.

---

### Task 1: Formalize Sync State, Ownership, and Parity Ledger Validation

**Files:**

- Modify: `docs/rust-migration/ownership.json`
- Modify: `docs/rust-migration/parity-ledger.json`
- Create: `docs/rust-migration/upstream-sync.md`
- Create: `docs/rust-migration/upstream-sync-state.json`
- Create: `scripts/upstream-sync/load-policy.mjs`
- Create: `scripts/upstream-sync/load-policy.test.mjs`
- Create: `scripts/upstream-sync/verify-parity-ledger.mjs`
- Create: `scripts/upstream-sync/verify-parity-ledger.test.mjs`

**Interfaces:**

- Consumes: Phase 0 ownership categories and accepted upstream replay evidence.
- Produces: validated policy/state objects used by every sync script and CI gate.

- [ ] **Step 1: Write policy validation tests**

Tests must reject:

- Missing catch-all ownership rule.
- Two equally specific matching rules.
- `retiredAfterPhase` greater than the accepted phase in sync state while categorized `port-required`.
- A downstream path categorized `upstream`.
- Duplicate parity-ledger IDs or upstream commit/path pairs.
- A `ported` entry without a downstream commit SHA and verification command.
- A `waived` entry without a rationale and reviewer.

Tests must accept the committed initial policy and empty ledger.

Run:

```bash
node --test scripts/upstream-sync/load-policy.test.mjs scripts/upstream-sync/verify-parity-ledger.test.mjs
```

Expected: FAIL because the loaders do not exist.

- [ ] **Step 2: Define committed sync state**

Use this exact state shape:

```json
{
  "schemaVersion": 1,
  "upstreamRepository": "https://github.com/getpaseo/paseo.git",
  "upstreamBranch": "main",
  "mirrorBranch": "upstream-main",
  "productBranch": "main",
  "acceptedPhase": 0,
  "lastAcceptedUpstreamSha": null,
  "lastAcceptedSyncPr": null
}
```

The first sync PR sets `lastAcceptedUpstreamSha` to the mirror SHA actually merged. Only a merged sync PR may change accepted SHA/PR fields.

- [ ] **Step 3: Implement strict policy loaders**

`load-policy.mjs` parses JSON without comments, validates schema and ordered ownership rules, compiles glob rules using the already approved implementation from Phase 0, and returns frozen objects. Error messages include the file and JSON pointer.

`verify-parity-ledger.mjs` accepts `--base <sha> --head <sha>`, classifies changed paths, and asserts every `port-required` path has a ledger entry for `head`'s upstream target SHA. It exits `0` with a sorted JSON summary or `1` with one diagnostic per missing/invalid entry.

- [ ] **Step 4: Document the operator model**

`upstream-sync.md` documents remotes/branches, clean and conflicted runs, human conflict resolution, generated contract review, parity-ledger statuses, recovery from a failed workflow, mirror verification, and disabling the schedule. Include exact commands that never touch port `6767` or daemon state.

- [ ] **Step 5: Verify and commit**

Run:

```bash
node --test scripts/upstream-sync/load-policy.test.mjs scripts/upstream-sync/verify-parity-ledger.test.mjs
node scripts/upstream-sync/verify-parity-ledger.mjs --base HEAD --head HEAD
npm run format:files -- docs/rust-migration/ownership.json docs/rust-migration/parity-ledger.json docs/rust-migration/upstream-sync.md docs/rust-migration/upstream-sync-state.json scripts/upstream-sync
npm run lint -- scripts/upstream-sync
```

Expected: PASS with zero changed paths and zero missing entries.

Commit:

```bash
git add docs/rust-migration scripts/upstream-sync
git commit -m "build: define upstream sync policy"
```

### Task 2: Implement Safe Mirror Updates

**Files:**

- Create: `scripts/upstream-sync/git-runner.mjs`
- Create: `scripts/upstream-sync/update-mirror.mjs`
- Create: `scripts/upstream-sync/update-mirror.test.mjs`

**Interfaces:**

- Consumes: validated sync state and a Git remote named `origin`.
- Produces: an exact `refs/remotes/origin/upstream-main` mirror and JSON containing previous, fetched, and pushed SHAs.

- [ ] **Step 1: Write temporary-remote mirror tests**

Using real temporary repositories, test:

1. Missing mirror branch is created at upstream main.
2. Fast-forward update changes mirror to the new upstream SHA.
3. Rewritten upstream history updates mirror with the expected force-with-lease.
4. Concurrent mirror modification causes lease failure and no overwrite.
5. Dirty product worktree is not modified.
6. Product `main` SHA is unchanged.

Run:

```bash
node --test scripts/upstream-sync/update-mirror.test.mjs
```

Expected: FAIL because `update-mirror.mjs` is absent.

- [ ] **Step 2: Implement a structured Git runner**

`git-runner.mjs` exposes:

```js
export async function runGit(args, { cwd, env = {}, allowExitCodes = [0] } = {})
```

It uses `spawn`, passes arguments as an array, captures stdout/stderr separately, never invokes a shell, redacts credentials in URLs, and throws `GitCommandError` with args, exit code, and stderr. It must not log environment values.

- [ ] **Step 3: Implement lease-protected mirroring**

`update-mirror.mjs` performs:

```text
fetch origin refs/heads/upstream-main (if present) -> expectedMirrorSha
fetch official main -> refs/upstream-sync/fetched-main
verify fetched commit
push origin fetchedSha:refs/heads/upstream-main
  --force-with-lease=refs/heads/upstream-main:expectedMirrorSha
fetch origin upstream-main
assert origin/upstream-main == fetchedSha
```

If the mirror does not exist, use an empty lease expectation. Delete the temporary local ref in a `finally` block. Accept `--dry-run`, which fetches and reports but never pushes.

- [ ] **Step 4: Verify and commit**

Run:

```bash
node --test scripts/upstream-sync/update-mirror.test.mjs
node scripts/upstream-sync/update-mirror.mjs --dry-run
npm run format:files -- scripts/upstream-sync/git-runner.mjs scripts/upstream-sync/update-mirror.mjs scripts/upstream-sync/update-mirror.test.mjs
npm run lint -- scripts/upstream-sync
```

Expected: tests PASS; dry run reports official main SHA and does not change any remote branch.

Commit:

```bash
git add scripts/upstream-sync
git commit -m "build: mirror upstream with lease protection"
```

### Task 3: Prepare a Rolling Sync Branch Without Overwriting Human Work

**Files:**

- Create: `scripts/upstream-sync/prepare-sync.mjs`
- Create: `scripts/upstream-sync/prepare-sync.test.mjs`
- Create: `scripts/upstream-sync/sync-result-schema.mjs`
- Create on conflicted sync branches only: `docs/rust-migration/pending-upstream-sync.json`

**Interfaces:**

- Consumes: `origin/main`, `origin/upstream-main`, policy/state, and optional existing open sync branch metadata.
- Produces: a clean merged sync branch or a conflict-preparation branch plus a machine-readable result.

- [ ] **Step 1: Write clean/conflict/human-work tests**

Use local bare remotes to prove:

- Clean upstream merge creates `sync/upstream-<12-char-sha>` from current product main with a two-parent merge commit.
- Conflicted merge aborts cleanly, commits only `pending-upstream-sync.json`, and reports every conflicted path/category.
- Existing sync branch with only the bot pending-marker commit may be recreated with lease protection.
- Existing sync branch with any additional commit returns `HUMAN_WORK_PRESENT` and never force-pushes.
- A product-main change after the run begins returns `PRODUCT_MAIN_MOVED`.
- A target SHA already contained in product main returns `ALREADY_SYNCED` without a branch.

- [ ] **Step 2: Define the result schema**

Every run emits exactly one JSON object:

```js
{
  status: "clean" | "conflict" | "already-synced" | "blocked",
  upstreamSha: string,
  productSha: string,
  branch: string | null,
  mergeSha: string | null,
  conflicts: Array<{ path: string, category: string }>,
  blocker: null | "HUMAN_WORK_PRESENT" | "PRODUCT_MAIN_MOVED"
}
```

- [ ] **Step 3: Implement sync preparation**

The script creates a temporary worktree under `/tmp/paseo-upstream-sync/<run-id>`, checks out the exact fetched product SHA, attempts `git merge --no-ff --no-edit origin/upstream-main`, and always removes the worktree it created.

For a clean merge, push with a lease against the observed existing sync-branch SHA. For a conflict, record `git diff --name-only --diff-filter=U`, abort, write `docs/rust-migration/pending-upstream-sync.json` with schema version, product SHA, upstream SHA, and sorted categorized conflicts, then commit it as `chore: prepare upstream sync <12-char-sha>`. Push only when the branch contains no human work. The conflict branch exists so a human can perform and resolve the merge in the open draft PR; the human resolution commit must merge `origin/upstream-main` and delete the pending marker.

- [ ] **Step 4: Verify and commit**

Run:

```bash
node --test scripts/upstream-sync/prepare-sync.test.mjs
node scripts/upstream-sync/prepare-sync.mjs --dry-run
npm run format:files -- scripts/upstream-sync/prepare-sync.mjs scripts/upstream-sync/prepare-sync.test.mjs scripts/upstream-sync/sync-result-schema.mjs
npm run lint -- scripts/upstream-sync
```

Commit:

```bash
git add scripts/upstream-sync
git commit -m "build: prepare reviewable upstream sync branches"
```

### Task 4: Generate Contract Artifacts and Parity-Ledger Entries

**Files:**

- Create: `scripts/upstream-sync/update-parity-ledger.mjs`
- Create: `scripts/upstream-sync/update-parity-ledger.test.mjs`
- Create: `scripts/upstream-sync/regenerate-contracts.mjs`
- Create: `scripts/upstream-sync/regenerate-contracts.test.mjs`
- Modify: `docs/rust-migration/parity-ledger.json`

**Interfaces:**

- Consumes: a clean sync worktree and classified `productBase..syncHead` changes.
- Produces: regenerated protocol/Rust outputs and deterministic pending ledger entries for retired runtime changes.

- [ ] **Step 1: Test deterministic ledger updates**

For each changed `port-required` path, create one entry keyed by SHA-256 of upstream target SHA plus path, truncated to sixteen hex characters:

```json
{
  "id": "4f9e2d60d0b3e310",
  "upstreamSha": "40-hex commit",
  "path": "packages/server/src/server/example.ts",
  "category": "port-required",
  "status": "pending",
  "downstreamCommit": null,
  "verification": null,
  "waiver": null
}
```

Tests assert stable ordering, idempotency, no duplicate entry on rerun, and preservation of human-edited existing entries.

- [ ] **Step 2: Implement contract regeneration**

When any `contract` path changes, run in order:

```bash
npm run generate:json-schema --workspace=@getpaseo/protocol
cargo run -p paseo-wire-codegen -- --inbound packages/protocol/generated/json-schema/ws-inbound.json --outbound packages/protocol/generated/json-schema/ws-outbound.json --output crates/paseo-wire/src/generated.rs
npm run check:json-schema --workspace=@getpaseo/protocol
cargo test -p paseo-wire --test schema_fixtures
```

The script returns changed generated paths and fails if generation fails, fixtures diverge, or a generated file was manually changed before generation. With no contract changes it performs no generation.

- [ ] **Step 3: Integrate generation and ledger updates into the sync branch**

After a clean merge, use the temporary sync worktree, update the ledger, regenerate contracts, run formatters on only changed generated/ledger files, and create one commit:

```text
chore: reconcile upstream contracts <12-char-sha>
```

Do not create an empty reconciliation commit.

- [ ] **Step 4: Verify and commit**

Run both Node test files, dependency policy validation, focused wire generation checks, formatting, and lint.

Commit:

```bash
git add scripts/upstream-sync docs/rust-migration/parity-ledger.json
git commit -m "build: reconcile upstream contracts and parity"
```

### Task 5: Render the Review Report and Manage the Rolling PR

**Files:**

- Create: `scripts/upstream-sync/render-report.mjs`
- Create: `scripts/upstream-sync/render-report.test.mjs`
- Create: `scripts/upstream-sync/manage-pr.mjs`
- Create: `scripts/upstream-sync/manage-pr.test.mjs`

**Interfaces:**

- Consumes: sync result, changed-path classifications, generation results, and parity-ledger validation.
- Produces: a stable PR title/body or a single blocking issue update.

- [ ] **Step 1: Test report completeness and escaping**

The report test asserts exact sections for target/base SHAs, commit count, categories/counts, conflict files, generated changes, pending parity entries, verification commands, and human checklist. Escape Markdown control characters in paths and commit subjects; never embed raw terminal escape sequences.

- [ ] **Step 2: Render a deterministic PR body**

Use title:

```text
chore(sync): upstream <12-char-sha>
```

The checklist requires humans to review contract compatibility, generated diffs, every conflict resolution, dependencies/workflows, pending parity entries, UI behavior, and CI. Conflict PRs are draft and state the exact local resolution commands, including deleting `pending-upstream-sync.json` only in the commit that records the real merge. Clean PRs are ready for review but never auto-merged.

- [ ] **Step 3: Manage exactly one PR safely**

`manage-pr.mjs` uses `gh` argument arrays and repository metadata from `GITHUB_REPOSITORY`. It:

- Finds an open PR with label `upstream-sync`.
- Creates one if none exists.
- Updates title/body only when its head branch matches the current sync branch.
- Refuses to close, retarget, or replace a PR with human commits.
- Marks conflict preparation PRs draft.
- Adds labels `upstream-sync` plus any of `contract-change`, `port-required`, `sync-conflict`.
- On `HUMAN_WORK_PRESENT` or `PRODUCT_MAIN_MOVED`, comments on the existing PR and exits nonzero.

The unit test uses an injected `GitHubPort` fake; no test invokes real `gh`.

- [ ] **Step 4: Verify and commit**

Run:

```bash
node --test scripts/upstream-sync/render-report.test.mjs scripts/upstream-sync/manage-pr.test.mjs
npm run format:files -- scripts/upstream-sync
npm run lint -- scripts/upstream-sync
```

Commit:

```bash
git add scripts/upstream-sync
git commit -m "build: manage upstream sync reviews"
```

### Task 6: Add the Scheduled Workflow and Merge-State Update

**Files:**

- Create: `.github/workflows/upstream-sync.yml`
- Create: `scripts/upstream-sync/record-accepted-sync.mjs`
- Create: `scripts/upstream-sync/record-accepted-sync.test.mjs`
- Modify: `.github/workflows/ci.yml`
- Modify: `docs/rust-migration/upstream-sync-state.json`
- Modify: `docs/rust-migration/status.md`

**Interfaces:**

- Consumes: all Track U scripts and GitHub repository permissions.
- Produces: daily/manual sync PRs, CI enforcement, and accepted-upstream state changed only by a merged sync PR.

- [ ] **Step 1: Test accepted-state updates**

`record-accepted-sync.mjs` accepts a GitHub event JSON path and updates state only when:

- Event action is `closed` and PR `merged` is true.
- PR has label `upstream-sync`.
- Base branch equals configured product branch.
- Head branch starts `sync/upstream-`.
- PR body target SHA equals a parent/ancestor introduced by the merge commit.

All other events return unchanged content and exit `0`; malformed claims exit `1`.

- [ ] **Step 2: Define the scheduled workflow**

Configure:

```yaml
on:
  schedule:
    - cron: "17 9 * * *"
  workflow_dispatch: {}
concurrency:
  group: upstream-sync
  cancel-in-progress: false
permissions:
  contents: write
  pull-requests: write
  issues: write
```

The job checks out with full history, installs Node dependencies, configures a bot identity, validates policy, updates the mirror, prepares the sync branch, regenerates contracts/ledger for clean merges, pushes with leases, renders the report, and creates/updates the PR. Upload the machine-readable result as a seven-day artifact even on failure.

No step receives release, signing, package-publish, daemon, or application secrets.

- [ ] **Step 3: Add CI enforcement for sync PRs**

Add a focused CI job triggered by label/head prefix that runs:

```bash
node scripts/upstream-sync/verify-parity-ledger.mjs --base "$BASE_SHA" --head "$HEAD_SHA"
npm run check:json-schema --workspace=@getpaseo/protocol
cargo run -p paseo-wire-codegen -- --inbound packages/protocol/generated/json-schema/ws-inbound.json --outbound packages/protocol/generated/json-schema/ws-outbound.json --output crates/paseo-wire/src/generated.rs --check
node scripts/rust-migration/check-dependencies.mjs
```

Contract and port-required sync PRs must also run existing protocol/client/relay tests and affected Rust package tests. Broad full suites remain in CI, not local execution.

CI fails every non-draft sync PR while `docs/rust-migration/pending-upstream-sync.json` exists, preventing the preparation branch from being merged without the real upstream merge and conflict resolution.

- [ ] **Step 4: Record merged sync state**

Add a second workflow trigger for merged pull requests or a job guarded on the event. It runs the tested state updater, commits only `upstream-sync-state.json` and `status.md` to a short-lived `sync/record-<pr-number>` branch, and opens a tiny state PR. Do not push directly to product main. If the first mirror run returns `ALREADY_SYNCED` while `lastAcceptedUpstreamSha` is null, create the same state PR using the verified common upstream SHA and no sync PR number; this initializes audit state without manufacturing an upstream merge.

- [ ] **Step 5: Dry-run, enable, and commit**

Before enabling schedule behavior, run all upstream-sync Node tests, `actionlint` if already available in the repository, formatting, lint, dependency checks, and both scripts with `--dry-run`.

Commit:

```bash
git add .github/workflows scripts/upstream-sync docs/rust-migration/upstream-sync-state.json docs/rust-migration/status.md
git commit -m "ci: automate reviewed upstream synchronization"
```

Push the branch and invoke `workflow_dispatch` once. Confirm it creates or updates one PR, the mirror SHA equals official main, the PR report matches its diff, and no downstream-owned path is overwritten.

## Track U Completion and Ongoing Gate

Track U is established when:

- [ ] Mirror tests cover fast-forward, rewrite, and lease-race behavior.
- [ ] Sync preparation tests cover clean, conflict, moved-main, and human-work cases.
- [ ] Contract output and parity ledger are deterministic and enforced in CI.
- [ ] The first manual workflow run creates exactly one correct review PR.
- [ ] `upstream-main` equals official main and product main is unchanged until PR merge.
- [ ] Conflict runs preserve the sync branch and report exact categorized files.
- [ ] The accepted-state workflow cannot record an unmerged or mislabeled PR.
- [ ] The scheduled workflow has no signing, publishing, daemon, or user-data secrets.

After establishment, every numbered phase gate requires no open blocking sync conflict and records the accepted upstream SHA in its evidence bundle.
