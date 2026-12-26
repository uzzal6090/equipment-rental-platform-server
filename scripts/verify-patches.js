import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const PATCHES_DIR = resolve(ROOT_DIR, "patches");
const CORE_PATCH_FILE = resolve(
  ROOT_DIR,
  "patches/@better-auth+core+1.7.25.patch"
);
const MONGO_PATCH_FILE = resolve(
  ROOT_DIR,
  "patches/@better-auth+mongo-adapter+1.7.25.patch"
);

const CORE_TARGET = resolve(
  ROOT_DIR,
  "node_modules/@better-auth/core/dist/db/adapter/factory.mjs"
);
const MONGO_TARGET = resolve(
  ROOT_DIR,
  "node_modules/@better-auth/mongo-adapter/dist/index.mjs"
);

const CORE_MARKERS = ["logicalIdField", "isUserLogicalId"];
const MONGO_MARKERS = ["coerceToObjectId", "isUserIdJoin"];

let failed = false;

function fail(message) {
  console.error(message);
  failed = true;
}

function checkMarkers(filePath, markers, patchName) {
  if (!existsSync(filePath)) {
    fail(`${patchName}: NOT APPLIED (target file not found: ${filePath})`);
    return;
  }
  let content;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (err) {
    fail(
      `${patchName}: NOT APPLIED (could not read target file: ${err.message})`
    );
    return;
  }
  const missing = markers.filter((m) => !content.includes(m));
  if (missing.length > 0) {
    fail(
      `${patchName}: NOT APPLIED (missing markers: ${missing.join(", ")})`
    );
  } else {
    console.log(`${patchName}: APPLIED`);
  }
}

const patchesDirExists = existsSync(PATCHES_DIR);
const corePatchExists = existsSync(CORE_PATCH_FILE);
const mongoPatchExists = existsSync(MONGO_PATCH_FILE);

if (!patchesDirExists && !corePatchExists && !mongoPatchExists) {
  console.log("No Better Auth patches found; skipping verification.");
  process.exit(0);
}

if (!corePatchExists) {
  fail(`Missing expected patch file: ${CORE_PATCH_FILE}`);
}
if (!mongoPatchExists) {
  fail(`Missing expected patch file: ${MONGO_PATCH_FILE}`);
}

if (failed) {
  console.error("BETTER AUTH PATCH VERIFICATION: FAIL");
  process.exit(1);
}

checkMarkers(CORE_TARGET, CORE_MARKERS, "CORE PATCH");
checkMarkers(MONGO_TARGET, MONGO_MARKERS, "MONGO ADAPTER PATCH");

if (failed) {
  console.log("BETTER AUTH PATCH VERIFICATION: FAIL");
  process.exit(1);
}

console.log("BETTER AUTH PATCH VERIFICATION: PASS");
process.exit(0);
