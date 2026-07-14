import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PORTABLE_PACKAGES = new Set(["paseo-wire", "paseo-core", "paseo-client-core"]);
const CRATES_IO_SOURCE = "registry+https://github.com/rust-lang/crates.io-index";
const POLICY_URL = new URL("../../docs/rust-migration/dependencies.json", import.meta.url);
const WORKSPACE_ROOT = fileURLToPath(new URL("../../", import.meta.url));

function requirementMatches(declared, policyRequirement) {
  if (policyRequirement.startsWith("=")) {
    return declared.replaceAll(" ", "") === policyRequirement.replaceAll(" ", "");
  }

  const declaredVersion = declared.match(/\d+(?:\.\d+)*/)?.[0];
  const policyVersion = policyRequirement.match(/\d+(?:\.\d+)*/)?.[0];
  if (!declaredVersion || !policyVersion) {
    return false;
  }

  const declaredParts = declaredVersion.split(".");
  const policyParts = policyVersion.split(".");
  return policyParts.every((part, index) => declaredParts[index] === part);
}

function checkDirectDependency(owner, dependency, policy) {
  const diagnostics = [];

  if (dependency.source?.startsWith("git+")) {
    diagnostics.push(`UNAPPROVED_GIT_SOURCE ${owner} -> ${dependency.name}: ${dependency.source}`);
  }
  if (dependency.source?.startsWith("registry+") && dependency.source !== CRATES_IO_SOURCE) {
    diagnostics.push(
      `UNAPPROVED_REGISTRY_SOURCE ${owner} -> ${dependency.name}: ${dependency.source}`,
    );
  }

  if (dependency.source === null) {
    return diagnostics;
  }

  const record = policy.crates[dependency.name];
  if (!record) {
    diagnostics.push(
      `UNREVIEWED_CRATE ${owner} -> ${dependency.name}: no dependency policy record`,
    );
    return diagnostics;
  }

  if (record.decisionState !== "approved") {
    diagnostics.push(
      `CANDIDATE_NOT_APPROVED ${owner} -> ${dependency.name}: decision state ${record.decisionState ?? "missing"}`,
    );
  }
  if (PORTABLE_PACKAGES.has(owner) && !record.scope.includes("portable")) {
    diagnostics.push(
      `PORTABLE_TARGET_LEAK ${owner} -> ${dependency.name}: dependency is not scoped portable`,
    );
  }
  if (!requirementMatches(dependency.req, record.requirement)) {
    diagnostics.push(
      `VERSION_POLICY_MISMATCH ${owner} -> ${dependency.name}: declared ${dependency.req}, policy ${record.requirement}`,
    );
  }

  return diagnostics;
}

export function checkDependencies(metadata, policy) {
  const workspaceMembers = new Set(metadata.workspace_members);
  const diagnostics = [];

  for (const cargoPackage of metadata.packages) {
    if (cargoPackage.source?.startsWith("git+")) {
      diagnostics.push(`UNAPPROVED_GIT_SOURCE ${cargoPackage.name}: ${cargoPackage.source}`);
    }
  }

  for (const workspacePackage of metadata.packages) {
    if (!workspaceMembers.has(workspacePackage.id)) {
      continue;
    }

    for (const dependency of workspacePackage.dependencies) {
      if (dependency.kind !== null && dependency.kind !== "build") {
        continue;
      }
      diagnostics.push(...checkDirectDependency(workspacePackage.name, dependency, policy));
    }
  }

  return diagnostics.sort();
}

function summarize(metadata) {
  const workspaceMembers = new Set(metadata.workspace_members);
  const workspacePackages = metadata.packages.filter((cargoPackage) =>
    workspaceMembers.has(cargoPackage.id),
  );
  const directExternal = workspacePackages.flatMap((cargoPackage) =>
    cargoPackage.dependencies.filter(
      (dependency) =>
        (dependency.kind === null || dependency.kind === "build") && dependency.source !== null,
    ),
  );
  const gitSources = metadata.packages.filter((cargoPackage) =>
    cargoPackage.source?.startsWith("git+"),
  );

  const packageLabel = workspacePackages.length === 1 ? "package" : "packages";
  const dependencyLabel = directExternal.length === 1 ? "dependency" : "dependencies";
  return `${workspacePackages.length} workspace ${packageLabel}, ${directExternal.length} direct external ${dependencyLabel}, ${gitSources.length} Git sources`;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

export function loadLockedCargoMetadata(workspaceRoot = WORKSPACE_ROOT) {
  if (!existsSync(join(workspaceRoot, "Cargo.lock"))) {
    throw new Error("MISSING_CARGO_LOCK Cargo.lock does not exist");
  }

  try {
    return JSON.parse(
      execFileSync("cargo", ["metadata", "--format-version", "1", "--locked"], {
        cwd: workspaceRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    throw new Error(`LOCKED_METADATA_FAILED ${detail}`, { cause: error });
  }
}

async function main() {
  const stdin = await readStdin();
  const metadata = stdin ? JSON.parse(stdin) : loadLockedCargoMetadata();
  const policy = JSON.parse(readFileSync(POLICY_URL, "utf8"));
  const diagnostics = checkDependencies(metadata, policy);

  if (diagnostics.length > 0) {
    for (const diagnostic of diagnostics) {
      console.error(diagnostic);
    }
    process.exitCode = 1;
    return;
  }

  console.log(`Dependency policy check passed: ${summarize(metadata)}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
