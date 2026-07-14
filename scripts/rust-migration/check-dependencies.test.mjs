import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as dependencyChecker from "./check-dependencies.mjs";

const { checkDependencies } = dependencyChecker;

const WORKSPACE_ID = "path+file:///repo/crates/paseo-core#0.1.0";
const CHECKER_PATH = fileURLToPath(new URL("./check-dependencies.mjs", import.meta.url));
const POLICY_PATH = fileURLToPath(
  new URL("../../docs/rust-migration/dependencies.json", import.meta.url),
);

function metadataWithDependency(dependency, packages = []) {
  return {
    packages: [
      {
        id: WORKSPACE_ID,
        name: "paseo-core",
        source: null,
        manifest_path: "/repo/crates/paseo-core/Cargo.toml",
        dependencies: [dependency],
      },
      ...packages,
    ],
    workspace_members: [WORKSPACE_ID],
  };
}

function registryDependency(name, requirement) {
  return {
    name,
    source: "registry+https://github.com/rust-lang/crates.io-index",
    req: requirement,
    kind: null,
    path: null,
  };
}

function policyFor(name, overrides = {}) {
  return {
    policyVersion: 1,
    rustVersion: "1.97.0",
    crates: {
      [name]: {
        requirement: "1",
        scope: ["portable", "desktop"],
        source: "crates.io",
        licenseDecision: "approved",
        decisionState: "approved",
        owners: ["paseo-core"],
        exitPath: "replace with an internal adapter",
        ...overrides,
      },
    },
  };
}

test("registry dependency in the allowlist passes", () => {
  const diagnostics = checkDependencies(
    metadataWithDependency(registryDependency("serde", "^1.0")),
    policyFor("serde"),
  );

  assert.deepEqual(diagnostics, []);
});

test("Git dependency fails with UNAPPROVED_GIT_SOURCE", () => {
  const source = "git+https://github.com/serde-rs/serde?rev=deadbeef";
  const diagnostics = checkDependencies(
    metadataWithDependency({
      ...registryDependency("serde", "^1.0"),
      source,
    }),
    policyFor("serde"),
  );

  assert.deepEqual(diagnostics, [`UNAPPROVED_GIT_SOURCE paseo-core -> serde: ${source}`]);
});

test("portable-core dependency marked desktop-only fails with PORTABLE_TARGET_LEAK", () => {
  const diagnostics = checkDependencies(
    metadataWithDependency(registryDependency("serde", "^1.0")),
    policyFor("serde", { scope: ["desktop"] }),
  );

  assert.deepEqual(diagnostics, [
    "PORTABLE_TARGET_LEAK paseo-core -> serde: dependency is not scoped portable",
  ]);
});

test("crate absent from the allowlist fails with UNREVIEWED_CRATE", () => {
  const diagnostics = checkDependencies(
    metadataWithDependency(registryDependency("surprise-crate", "^1.0")),
    { policyVersion: 1, rustVersion: "1.97.0", crates: {} },
  );

  assert.deepEqual(diagnostics, [
    "UNREVIEWED_CRATE paseo-core -> surprise-crate: no dependency policy record",
  ]);
});

test("version outside recorded major/minor requirement fails with VERSION_POLICY_MISMATCH", () => {
  const diagnostics = checkDependencies(
    metadataWithDependency(registryDependency("serde", "^2.0")),
    policyFor("serde", { requirement: "1" }),
  );

  assert.deepEqual(diagnostics, [
    "VERSION_POLICY_MISMATCH paseo-core -> serde: declared ^2.0, policy 1",
  ]);
});

test("Git source anywhere in Cargo metadata fails", () => {
  const source = "git+https://example.com/transitive.git?rev=deadbeef";
  const diagnostics = checkDependencies(
    metadataWithDependency(registryDependency("serde", "^1.0"), [
      {
        id: `${source}#transitive-package@1.0.0`,
        name: "transitive-package",
        source,
        dependencies: [],
      },
    ]),
    policyFor("serde"),
  );

  assert.deepEqual(diagnostics, [`UNAPPROVED_GIT_SOURCE transitive-package: ${source}`]);
});

test("non-crates.io registry source fails with UNAPPROVED_REGISTRY_SOURCE", () => {
  const source = "registry+https://registry.example.com/index";
  const diagnostics = checkDependencies(
    metadataWithDependency({
      ...registryDependency("serde", "^1.0"),
      source,
    }),
    policyFor("serde"),
  );

  assert.deepEqual(diagnostics, [`UNAPPROVED_REGISTRY_SOURCE paseo-core -> serde: ${source}`]);
});

test("direct build dependency is reviewed", () => {
  const diagnostics = checkDependencies(
    metadataWithDependency({
      ...registryDependency("codegen-helper", "^1.0"),
      kind: "build",
    }),
    { policyVersion: 1, rustVersion: "1.97.0", crates: {} },
  );

  assert.deepEqual(diagnostics, [
    "UNREVIEWED_CRATE paseo-core -> codegen-helper: no dependency policy record",
  ]);
});

test("development-only dependency is excluded from direct production checks", () => {
  const diagnostics = checkDependencies(
    metadataWithDependency({
      ...registryDependency("test-helper", "^1.0"),
      kind: "dev",
    }),
    { policyVersion: 1, rustVersion: "1.97.0", crates: {} },
  );

  assert.deepEqual(diagnostics, []);
});

test("diagnostics are sorted deterministically", () => {
  const metadata = metadataWithDependency(registryDependency("zeta-crate", "^1.0"));
  metadata.packages[0].dependencies.push(registryDependency("alpha-crate", "^1.0"));

  const diagnostics = checkDependencies(metadata, {
    policyVersion: 1,
    rustVersion: "1.97.0",
    crates: {},
  });

  assert.deepEqual(diagnostics, [
    "UNREVIEWED_CRATE paseo-core -> alpha-crate: no dependency policy record",
    "UNREVIEWED_CRATE paseo-core -> zeta-crate: no dependency policy record",
  ]);
});

test("candidate dependency cannot be used before approval", () => {
  const metadata = metadataWithDependency(registryDependency("vt100", "^0.16"));
  metadata.packages[0].name = "paseo-terminal";

  const diagnostics = checkDependencies(
    metadata,
    policyFor("vt100", {
      requirement: "0.16",
      scope: ["desktop"],
      decisionState: "candidate",
      owners: ["paseo-terminal"],
    }),
  );

  assert.deepEqual(diagnostics, [
    "CANDIDATE_NOT_APPROVED paseo-terminal -> vt100: decision state candidate",
  ]);
});

test("CLI reads Cargo metadata JSON from stdin", () => {
  const metadata = metadataWithDependency(registryDependency("serde", "^1.0"));
  const result = spawnSync(process.execPath, [CHECKER_PATH], {
    encoding: "utf8",
    input: JSON.stringify(metadata),
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    "Dependency policy check passed: 1 workspace package, 1 direct external dependency, 0 Git sources.\n",
  );
});

test("CLI executes locked Cargo metadata when stdin is empty", () => {
  const result = spawnSync(process.execPath, [CHECKER_PATH], {
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    "Dependency policy check passed: 9 workspace packages, 0 direct external dependencies, 0 Git sources.\n",
  );
});

test("locked Cargo metadata requires Cargo.lock", () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "paseo-dependency-policy-"));

  try {
    assert.throws(
      () => dependencyChecker.loadLockedCargoMetadata(workspaceRoot),
      /MISSING_CARGO_LOCK Cargo\.lock does not exist/,
    );
  } finally {
    rmSync(workspaceRoot, { recursive: true });
  }
});

test("CLI exits one and emits policy diagnostics", () => {
  const metadata = metadataWithDependency(registryDependency("unreviewed-dependency", "^1.0"));
  const result = spawnSync(process.execPath, [CHECKER_PATH], {
    encoding: "utf8",
    input: JSON.stringify(metadata),
  });

  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(
    result.stderr,
    "UNREVIEWED_CRATE paseo-core -> unreviewed-dependency: no dependency policy record\n",
  );
});

test("exact prerelease policy rejects a different prerelease", () => {
  const metadata = metadataWithDependency(
    registryDependency("tattoy-wezterm-term", "=0.1.0-fork.4"),
  );
  metadata.packages[0].name = "paseo-terminal";

  const diagnostics = checkDependencies(
    metadata,
    policyFor("tattoy-wezterm-term", {
      requirement: "=0.1.0-fork.5",
      scope: ["desktop"],
      owners: ["paseo-terminal"],
    }),
  );

  assert.deepEqual(diagnostics, [
    "VERSION_POLICY_MISMATCH paseo-terminal -> tattoy-wezterm-term: declared =0.1.0-fork.4, policy =0.1.0-fork.5",
  ]);
});

test("policy records the official Tauri opener plugin", () => {
  const policy = JSON.parse(readFileSync(POLICY_PATH, "utf8"));

  assert.deepEqual(policy.crates["tauri-plugin-opener"], {
    requirement: "2",
    scope: ["desktop"],
    source: "crates.io",
    decisionState: "approved",
    purpose: "Open external URLs through the Tauri opener.openUrl boundary",
    owners: ["paseo-desktop-tauri"],
    maintenance: "crates.io 2.5.4; official tauri-apps/plugins-workspace repository",
    license: "Apache-2.0 OR MIT",
    licenseDecision: "approved",
    msrv: "not declared upstream; first-use compile gate is Rust 1.97.0",
    unsafeNative: "Native URL and file opener APIs remain inside the official plugin boundary",
    mobileTargets: "Desktop-host-only for Phase 0",
    binarySizeRisk: "low",
    adapter: "DesktopOpenerAdapter",
    exitPath:
      "Use the retained Electron shell.openExternal implementation through DesktopHostBridge",
  });
});

test("stdin metadata still requires a current locked Cargo graph", () => {
  const stdin = JSON.stringify(metadataWithDependency(registryDependency("serde", "^1.0")));

  for (const message of [
    "MISSING_CARGO_LOCK Cargo.lock does not exist",
    "LOCKED_METADATA_FAILED the lock file needs to be updated",
  ]) {
    assert.throws(
      () =>
        dependencyChecker.resolveMetadataInput(stdin, () => {
          throw new Error(message);
        }),
      new RegExp(message.replaceAll(".", "\\.")),
    );
  }
});

test("external local path dependency cannot bypass allowlist review", () => {
  const diagnostics = checkDependencies(
    metadataWithDependency({
      name: "local-helper",
      source: null,
      req: "*",
      kind: null,
      path: "/outside/local-helper",
    }),
    { policyVersion: 1, rustVersion: "1.97.0", crates: {} },
  );

  assert.deepEqual(diagnostics, [
    "UNAPPROVED_PATH_SOURCE paseo-core -> local-helper: /outside/local-helper is not a workspace member",
  ]);
});

test("resolved external path replacement cannot bypass crates.io source review", () => {
  const diagnostics = checkDependencies(
    metadataWithDependency(registryDependency("serde", "^1.0"), [
      {
        id: "path+file:///outside/serde#1.0.0",
        name: "serde",
        source: null,
        manifest_path: "/outside/serde/Cargo.toml",
        dependencies: [],
      },
    ]),
    policyFor("serde"),
  );

  assert.deepEqual(diagnostics, [
    "UNAPPROVED_PATH_SOURCE serde: /outside/serde/Cargo.toml is not a workspace member",
  ]);
});

test("alternate registry source anywhere in Cargo metadata fails", () => {
  const source = "registry+https://registry.example.com/index";
  const diagnostics = checkDependencies(
    metadataWithDependency(registryDependency("serde", "^1.0"), [
      {
        id: `${source}#transitive-package@1.0.0`,
        name: "transitive-package",
        source,
        dependencies: [],
      },
    ]),
    policyFor("serde"),
  );

  assert.deepEqual(diagnostics, [`UNAPPROVED_REGISTRY_SOURCE transitive-package: ${source}`]);
});

test("compound requirements escaping the approved band fail", () => {
  for (const { declared, approved } of [
    { declared: ">=1,<3", approved: "1" },
    { declared: ">=0.7,<0.9", approved: "0.7" },
  ]) {
    const diagnostics = checkDependencies(
      metadataWithDependency(registryDependency("serde", declared)),
      policyFor("serde", { requirement: approved }),
    );

    assert.deepEqual(diagnostics, [
      `VERSION_POLICY_MISMATCH paseo-core -> serde: declared ${declared}, policy ${approved}`,
    ]);
  }
});

test("open-ended requirements cannot be proven inside the approved band", () => {
  for (const declared of [">=1", "<2"]) {
    const diagnostics = checkDependencies(
      metadataWithDependency(registryDependency("serde", declared)),
      policyFor("serde", { requirement: "1" }),
    );

    assert.deepEqual(diagnostics, [
      `VERSION_POLICY_MISMATCH paseo-core -> serde: declared ${declared}, policy 1`,
    ]);
  }
});

test("reviewed dependency fails for an unlisted workspace owner", () => {
  const metadata = metadataWithDependency(registryDependency("anyhow", "^1.0"));
  metadata.packages[0].name = "paseo-storage";

  const diagnostics = checkDependencies(
    metadata,
    policyFor("anyhow", {
      scope: ["desktop"],
      owners: ["paseo-daemon", "paseo-cli"],
    }),
  );

  assert.deepEqual(diagnostics, [
    "UNAPPROVED_DEPENDENCY_OWNER paseo-storage -> anyhow: allowed owners paseo-cli, paseo-daemon",
  ]);
});

test("compound requirements contained in the approved band pass", () => {
  for (const { declared, approved } of [
    { declared: ">=1,<2", approved: "1" },
    { declared: ">=0.7,<0.8", approved: "0.7" },
  ]) {
    const diagnostics = checkDependencies(
      metadataWithDependency(registryDependency("serde", declared)),
      policyFor("serde", { requirement: approved }),
    );

    assert.deepEqual(diagnostics, []);
  }
});
