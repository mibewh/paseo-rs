# Paseo Rust Migration Program Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Paseo's Node daemon, CLI, relay/client core, and Electron desktop host with maintainable Rust implementations while retaining the upstream React/Expo UI and a practical downstream-sync path.

**Architecture:** Work proceeds as gated vertical slices in the existing repository. The TypeScript Zod protocol remains the upstream contract source; generated Rust wire types preserve compatibility; Rust owns persistence and lifecycle once a subsystem cuts over; Tauri is a thin macOS-first host around a portable core. Later phases receive their final micro-plans only after predecessor evidence is accepted.

**Tech Stack:** Rust 1.97.0, Cargo workspaces, Tokio, Serde, Axum/Tower, Tracing, Clap, Tauri 2, React/Expo, Vitest/Playwright compatibility fixtures, GitHub Actions.

## Global Constraints

- Never restart or attach tests to the production daemon on port `6767`; every test uses an isolated temporary `PASEO_HOME` and an OS-assigned port.
- Never let Node and Rust processes write to the same live `PASEO_HOME`; comparison runs use copied fixtures and read-only shadow outputs.
- Preserve the WebSocket protocol in both directions: new fields remain optional, removed fields remain accepted, wire schemas stay structural, and capability gates carry dated `COMPAT(name)` comments.
- Keep upstream React/Expo UI code; UI components must not import Tauri APIs directly.
- Keep one authoritative lifecycle and persistence implementation for every shipping path; temporary TypeScript provider sidecars are stateless adapters only.
- Pin Rust to `1.97.0`; commit `Cargo.lock`; use released crates; git dependencies require a written exception in `docs/rust-migration/dependencies.md`.
- Core crates must compile without desktop features for `aarch64-apple-ios` and `aarch64-linux-android`; PTY, daemon, and Tauri dependencies remain outside the portable client core.
- Follow repository TDD rules: one behavior per red-green cycle, real temporary files/processes over mocks, and focused tests only locally.
- After every implementation change run `npm run typecheck`, `npm run lint`, and the affected Rust package checks; run `npm run format` before committing.
- A lower-tier implementation agent may implement an approved task but may not choose a different crate, protocol shape, persistence owner, fallback, phase boundary, or performance threshold.

---

## Program Control Model

### Rolling-wave planning

This document fixes the architecture, order, contracts, and gates for the full program. It intentionally does not pretend that code-level plans for later phases can be accurate before dependency and compatibility evidence exists.

For every numbered phase:

1. A high-rigor planning pass converts the phase charter into a micro-step plan after all prerequisites exist.
2. A lower-tier agent executes only that phase plan, with one reviewable commit per task.
3. A verification agent runs the documented gate and writes an evidence bundle.
4. The next phase remains blocked until the gate is accepted.

The only work allowed to run independently is Track U, upstream synchronization. It begins after Phase 0 establishes the repository policy and continues for the life of the fork.

### Evidence bundle

Every phase must create `docs/rust-migration/evidence/phase-N-summary.md` containing:

```markdown
# Phase N Evidence

Upstream base: <full commit SHA>
Implementation head: <full commit SHA>
Rust toolchain: rustc 1.97.0

## Verification

| Command           | Result | Artifact           |
| ----------------- | ------ | ------------------ |
| `<exact command>` | PASS   | `<path or CI URL>` |

## Compatibility

- Node client -> Rust daemon: PASS/NOT_APPLICABLE
- Rust client -> Node daemon: PASS/NOT_APPLICABLE
- Persistence rollback: PASS/NOT_APPLICABLE

## Performance

| Metric | Budget | Observed | Result |
| ------ | -----: | -------: | ------ |

## Open Risks

- `none`, or a concrete risk with owner and blocking phase
```

Raw benchmark data stays outside Git under `/tmp/paseo-rust-migration/`; committed evidence records commands, machine identity, summaries, and artifact hashes.

### Mandatory stop conditions

An execution agent stops without improvising when any of these occurs:

- A generated Rust type cannot represent an upstream schema without narrowing or dropping accepted input.
- A candidate crate requires an unapproved git dependency, incompatible license, unsupported target, or unsafe native component outside its approved boundary.
- A test needs the production daemon, production `PASEO_HOME`, real user data, or an unscoped destructive Git operation.
- Terminal output ordering, revisions, snapshot fidelity, or backpressure behavior differs from the recorded compatibility corpus.
- A provider cannot preserve normalized timeline, permission, cancellation, and resume semantics through the approved adapter.
- A phase exceeds its performance budget or makes rollback unreadable.
- Upstream changes invalidate an approved public interface or make a path ownership rule ambiguous.

The stop report must include the exact command, complete error, relevant fixture, and the smallest newly discovered decision. It must not include a speculative fix.

## Stable Cross-Phase Interfaces

These names and ownership boundaries are fixed unless a new program-level design review supersedes this plan.

### Crate layout

```text
Cargo.toml
crates/
  paseo-wire/          # Generated Serde wire types and manual binary codecs
  paseo-core/          # Domain entities, lifecycle policy, and ports
  paseo-storage/       # Backward-compatible JSON persistence and atomic writes
  paseo-terminal/      # PTY, terminal model, snapshots, coalescing, activity
  paseo-providers/     # ProviderAdapter implementations and sidecar transport
  paseo-client-core/   # Daemon transport, relay E2EE, capability state
  paseo-daemon/        # HTTP/WS/MCP/service composition and executable
  paseo-cli/           # CLI executable
  paseo-test-support/  # Fixture loaders and isolated process harnesses
packages/
  desktop-tauri/       # Expo export host and Tauri application
```

No crate may depend on a crate listed below it except `paseo-test-support`, which is dev-only. `paseo-core` may depend on `paseo-wire`; storage, terminal, and providers depend on core; daemon composes all of them; client core depends on wire only.

### Provider boundary

```rust
#[async_trait::async_trait]
pub trait ProviderAdapter: Send + Sync {
    async fn probe(&self, request: ProbeRequest) -> Result<ProviderCatalog, ProviderError>;
    async fn start(&self, request: StartRequest) -> Result<Box<dyn ProviderSession>, ProviderError>;
    async fn resume(&self, request: ResumeRequest) -> Result<Box<dyn ProviderSession>, ProviderError>;
}

#[async_trait::async_trait]
pub trait ProviderSession: Send {
    async fn send(&mut self, command: ProviderCommand) -> Result<(), ProviderError>;
    async fn next_event(&mut self) -> Result<Option<ProviderEvent>, ProviderError>;
    async fn cancel(&mut self) -> Result<(), ProviderError>;
    async fn shutdown(self: Box<Self>) -> Result<(), ProviderError>;
}
```

`ProviderEvent` is the only input to the Rust lifecycle/timeline reducer. Provider-specific objects never enter persistence or the WebSocket protocol.

### Desktop boundary

The existing `DesktopHostBridge` in `packages/app/src/desktop/host.ts` becomes platform-neutral without changing its global `window.paseoDesktop` wire shape. Electron and Tauri provide adapters; feature code consumes only `getDesktopHost()`.

### Protocol source of truth

`packages/protocol/src/messages.ts` and its imported structural schemas remain authoritative. The generation pipeline is:

```text
Zod schemas
  -> deterministic JSON Schema artifacts
  -> deterministic committed Rust source
  -> Rust compile tests + shared compatibility fixtures
```

Normalization belongs in explicit TypeScript and Rust functions after validation. Binary terminal and file-transfer frames remain hand-written codecs with byte-for-byte fixtures.

## Phase Sequence and Gates

| Phase | Deliverable                               | Entry condition                    | Exit gate                                                                                                                 |
| ----- | ----------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 0     | Feasibility foundations                   | Approved program plan              | Dependency, wire, terminal, crypto, Tauri, mobile-compile, sync-replay, and baseline report all pass                      |
| U     | Continuous upstream sync                  | Phase 0 ownership policy committed | Daily mirror and sync PRs classify changes and cannot silently overwrite downstream paths                                 |
| 1     | Production wire and Rust client transport | Phase 0 GO                         | Existing Node client and new Rust client parse the shared corpus and connect across daemon versions                       |
| 2     | Rust daemon substrate and storage         | Phase 1 accepted                   | Existing app can authenticate, receive server info, and manage workspaces against Rust; rollback fixtures remain readable |
| 3     | Terminal runtime and initial Rust CLI     | Phase 2 accepted                   | Terminal create/write/resize/snapshot/capture/kill and CLI terminal commands meet fidelity and latency budgets            |
| 4     | Agent lifecycle and provider parity       | Phase 3 accepted                   | Every supported provider passes normalized lifecycle, timeline, permission, cancel, resume, import, and failure tests     |
| 5     | Remaining daemon services and relay       | Phase 4 accepted                   | Git/worktrees, files, MCP, schedules, loops, chat, service proxy, speech adapters, relay E2EE, and full CLI matrix pass   |
| 6     | Tauri macOS core release                  | Phase 5 accepted                   | Signed macOS build supervises Rust daemon and matches the approved desktop parity matrix except embedded browser          |
| 7     | Portable client core on mobile            | Phase 6 accepted                   | Expo iOS/Android builds use Rust client core for connection/relay/timeline without duplicate client state                 |
| 8     | Browser automation and other desktops     | Phase 7 accepted                   | Browser command matrix passes on macOS; Windows/Linux packaging and desktop integrations pass                             |

## Cutover Rules

- Phase 0 artifacts are experimental and never become the default daemon.
- Phases 1-2 run through explicit development commands against isolated state.
- Phase 3 may ship as an opt-in Rust daemon preview only after its gate passes.
- The Node daemon remains the stable default until Phase 5 is accepted.
- The Electron app remains the stable desktop distribution until Phase 6 is accepted.
- The Phase 6 Tauri release clearly reports embedded browser as unavailable; no degraded legacy-RPC simulation is allowed.
- Node provider sidecars may remain after Phase 6 only where the provider has no adequate Rust protocol path; each sidecar has a dated removal issue and owns no state.
- Program status may not be called `FULL_RUST_PARITY` while a Node/TypeScript provider sidecar remains. If an upstream provider still exposes no stable Rust-consumable protocol after Phase 8, report `RUST_CORE_COMPLETE_WITH_PROVIDER_EXCEPTION` and keep the removal issue open rather than redefining parity.
- TypeScript daemon and Electron code are deleted only after two stable downstream releases have used their Rust replacements and rollback has not been invoked.

## Verification Policy

### Focused local verification

Every task runs only its affected tests, for example:

```bash
cargo test -p paseo-wire schema_name -- --exact
npm run rust:lint
npx vitest run packages/protocol/src/messages.test.ts --bail=1
npm run typecheck
npm run lint
```

Never run the full repository test suite locally. Cross-workspace and full matrices run in CI.

### Compatibility matrix

Every protocol-bearing phase exercises:

| Client                   | Daemon                   | Required                                     |
| ------------------------ | ------------------------ | -------------------------------------------- |
| Current Node             | Current Node             | Existing control                             |
| Current Node             | Current Rust             | Yes                                          |
| Current Rust             | Current Node             | Yes                                          |
| Current Rust             | Current Rust             | Yes                                          |
| Six-month fixture corpus | Current Rust parser      | Yes                                          |
| Current Rust output      | Six-month fixture parser | Yes, for messages the older side understands |

### Performance budget production

Phase 0 records repeated baselines and writes `docs/rust-migration/performance-budgets.json`. Later agents consume those numbers; they do not select them. The file contains cold start, idle RSS/CPU/wakeups, terminal p50/p95/p99, burst throughput, relay latency, package size, and 8-hour growth budgets with sample counts and machine identifiers.

Terminal p95/p99 and burst throughput may not regress outside the recorded noise envelope. If Rust does not produce a material resource improvement, the Phase 0 report must state that plainly and require a program-level decision before Phase 1.

## Required Documentation

- `docs/rust-migration/status.md`: current phase, accepted evidence SHA, next authorized plan, and blockers.
- `docs/rust-migration/dependencies.md`: dependency policy, approved crates, rejected candidates, licenses, MSRV, target support, and exit paths.
- `docs/rust-migration/ownership.json`: upstream path ownership and retirement state consumed by Track U.
- `docs/rust-migration/parity-ledger.json`: feature-by-feature implementation and upstream-port status.
- `docs/rust-migration/performance-budgets.json`: measured numeric gates.
- Existing architecture, development, testing, terminal, provider, protocol, and release docs are updated in the phase that changes their truth.

Add AGENTS.md rules only after they are proven durable: Rust commands, crate layering, generated-code policy, isolated daemon requirements, and upstream-sync ownership. Do not add speculative crate-specific advice from Phase 0.

## Plan Production Checklist for Phases 1-8

Before authorizing a lower-tier agent, the phase planner must:

- [ ] Read this program plan, the predecessor evidence bundle, current Track U sync PR, and all directly affected docs.
- [ ] Inspect live source and test paths; never rely on line numbers or layouts recorded in an older plan.
- [ ] Copy exact performance budgets and selected dependencies from committed Phase 0 outputs.
- [ ] Decompose the phase into vertical tasks with one review gate and one commit each.
- [ ] Specify exact files, public types, error variants, commands, expected failures, and expected passes.
- [ ] Include cross-implementation tests before deleting or bypassing TypeScript code.
- [ ] Include rollback and state-ownership assertions.
- [ ] End with evidence-bundle generation and a program gate review.

## Immediate Execution Order

1. Execute `2026-07-14-paseo-rust-phase-0-feasibility.md`.
2. Accept or reject the Phase 0 evidence bundle.
3. If GO, execute `2026-07-14-paseo-rust-upstream-sync.md` and keep it running.
4. Produce the Phase 1 micro-plan from the accepted generated-schema and dependency artifacts.
