import { config as dotenvConfig } from "dotenv";
import * as dns from "dns";
import { spawn } from "child_process";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { ObjectId } from "mongodb";
import { validateEnvironment } from "../src/config/env.js";

dotenvConfig({ path: ".env.test", override: true });
const dnsServers = process.env.DNS_SERVERS;
if (dnsServers) {
  dns.setServers(dnsServers.split(",").map((s) => s.trim()).filter(Boolean));
}

if (process.env.NODE_ENV === undefined) {
  process.env.NODE_ENV = "test";
}
if (process.env.NODE_ENV !== "test") {
  throw new Error("This test requires NODE_ENV=test or unset");
}
if (process.env.VERCEL_ENV !== undefined) {
  throw new Error("This test requires VERCEL_ENV to be undefined");
}

const envResult = validateEnvironment();
const MONGODB_URI = process.env.MONGODB_URI;
const DB_NAME = envResult.database.name;
const BETTER_AUTH_URL = process.env.BETTER_AUTH_URL;
const PORT = Number(process.env.PORT || 5014);
const BASE_URL = `http://localhost:${PORT}`;

if (DB_NAME !== "equipment_rental_phase41_test_db") {
  throw new Error(`Unsafe db ${DB_NAME}`);
}
if (!MONGODB_URI) {
  throw new Error("MONGODB_URI is required");
}
if (!BETTER_AUTH_URL) {
  throw new Error("BETTER_AUTH_URL is required");
}

let connectAppDB;
let closeAppDB;
let getClient;

async function loadDatabaseModules() {
  const dbModule = await import("../src/config/db.js");
  connectAppDB = dbModule.connectDB;
  closeAppDB = dbModule.closeDB;
  getClient = dbModule.getClient;
}

const RUN_ID = `phase12_booking_auth_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

const results = [];
let passed = 0;
let failed = 0;

function test(name, fn) {
  return async () => {
    try {
      await fn();
      results.push({ name, status: "PASS" });
      passed++;
      console.log(`PASS: ${name}`);
    } catch (e) {
      results.push({ name, status: "FAIL", error: e.message });
      failed++;
      console.log(`FAIL: ${name} - ${e.message}`);
    }
  };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function errorMessage(err) {
  if (err instanceof Error) return err.message;
  return String(err);
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function fetchJson(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: options.method || "GET",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    body: options.body,
  });
  const text = await res.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

let db;

const profileIds = [];
const equipmentIds = [];
const bookingIds = [];
const insertedJwksKids = new Set();

let customer1Profile;
let customer2Profile;
let owner1Profile;
let owner2Profile;
let adminProfile;
let unrelatedProfile;
let customer1Jwt;
let customer2Jwt;
let owner1Jwt;
let owner2Jwt;
let adminJwt;
let unrelatedJwt;
let normalBookingId;
let missingOwnerBookingId;
let nullOwnerBookingId;
let stringOwnerBookingId;

function makeProfile({ suffix, name, role }) {
  return {
    betterAuthUserId: `${RUN_ID}_${suffix}_auth`,
    name,
    email: `${RUN_ID}.${suffix}@example.test`,
    profileImage: null,
    phone: null,
    address: null,
    role,
    roleVersion: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

async function insertProfiles() {
  const docs = [
    { _id: new ObjectId(), ...makeProfile({ suffix: "customer1", name: "Customer One", role: "customer" }) },
    { _id: new ObjectId(), ...makeProfile({ suffix: "customer2", name: "Customer Two", role: "customer" }) },
    { _id: new ObjectId(), ...makeProfile({ suffix: "owner1", name: "Owner One", role: "owner" }) },
    { _id: new ObjectId(), ...makeProfile({ suffix: "owner2", name: "Owner Two", role: "owner" }) },
    { _id: new ObjectId(), ...makeProfile({ suffix: "admin", name: "Admin User", role: "admin" }) },
    { _id: new ObjectId(), ...makeProfile({ suffix: "unrelated", name: "Unrelated User", role: "customer" }) },
  ];

  // Record IDs before insert so partial insertion can still be cleaned up by exact IDs.
  for (const doc of docs) profileIds.push(doc._id);
  await db.collection("profiles").insertMany(docs, { ordered: true });

  customer1Profile = docs.find((p) => p.betterAuthUserId.endsWith("_customer1_auth"));
  customer2Profile = docs.find((p) => p.betterAuthUserId.endsWith("_customer2_auth"));
  owner1Profile = docs.find((p) => p.betterAuthUserId.endsWith("_owner1_auth"));
  owner2Profile = docs.find((p) => p.betterAuthUserId.endsWith("_owner2_auth"));
  adminProfile = docs.find((p) => p.betterAuthUserId.endsWith("_admin_auth"));
  unrelatedProfile = docs.find((p) => p.betterAuthUserId.endsWith("_unrelated_auth"));
}

async function insertEquipment() {
  const now = new Date();
  const docs = [
    {
      _id: new ObjectId(),
      name: `${RUN_ID}_equipment_owner1`,
      description: "Booking auth test equipment 1",
      category: "Construction Equipment",
      location: "Dhaka",
      rentalPrice: 100,
      rentalType: "daily",
      totalQuantity: 1,
      condition: "good",
      status: "approved",
      featured: false,
      ownerId: owner1Profile._id,
      ownerName: owner1Profile.name,
      ownerEmail: owner1Profile.email,
      image: "https://example.test/equipment-1.jpg",
      images: ["https://example.test/equipment-1.jpg"],
      inventoryVersion: 0,
      createdAt: now,
      updatedAt: now,
    },
    {
      _id: new ObjectId(),
      name: `${RUN_ID}_equipment_owner2`,
      description: "Booking auth test equipment 2",
      category: "Power Tools",
      location: "Chattogram",
      rentalPrice: 50,
      rentalType: "daily",
      totalQuantity: 1,
      condition: "good",
      status: "approved",
      featured: false,
      ownerId: owner2Profile._id,
      ownerName: owner2Profile.name,
      ownerEmail: owner2Profile.email,
      image: "https://example.test/equipment-2.jpg",
      images: ["https://example.test/equipment-2.jpg"],
      inventoryVersion: 0,
      createdAt: now,
      updatedAt: now,
    },
  ];

  // Record IDs before insert so partial insertion can still be cleaned up by exact IDs.
  for (const doc of docs) equipmentIds.push(doc._id);
  await db.collection("equipment").insertMany(docs, { ordered: true });
  return {
    eq1Id: docs[0]._id,
    eq2Id: docs[1]._id,
  };
}

async function insertBookings(eq1Id) {
  const now = new Date();
  const base = {
    equipmentId: eq1Id,
    userId: customer1Profile.betterAuthUserId,
    startDate: new Date("2027-01-10T00:00:00.000Z"),
    endDate: new Date("2027-01-12T00:00:00.000Z"),
    quantity: 1,
    contactPhone: "+8801000000000",
    deliveryAddress: "Test address",
    notes: `${RUN_ID} booking`,
    bookingStatus: "confirmed",
    paymentStatus: "paid",
    totalPrice: 200,
    bookingDate: now,
    createdAt: now,
    updatedAt: now,
  };

  const docs = [
    {
      _id: new ObjectId(),
      ...base,
      ownerId: owner1Profile._id,
      notes: `${RUN_ID} normal`,
    },
    {
      _id: new ObjectId(),
      ...base,
      notes: `${RUN_ID} missing_owner`,
    },
    {
      _id: new ObjectId(),
      ...base,
      ownerId: null,
      notes: `${RUN_ID} null_owner`,
    },
    {
      _id: new ObjectId(),
      ...base,
      ownerId: owner1Profile._id.toString(),
      notes: `${RUN_ID} string_owner`,
    },
  ];

  // Record IDs before insert so partial insertion can still be cleaned up by exact IDs.
  for (const doc of docs) bookingIds.push(doc._id);
  await db.collection("bookings").insertMany(docs, { ordered: true });

  normalBookingId = docs[0]._id;
  missingOwnerBookingId = docs[1]._id;
  nullOwnerBookingId = docs[2]._id;
  stringOwnerBookingId = docs[3]._id;
}

async function createAuthFixtures() {
  const keyPair = await generateKeyPair("EdDSA", { extractable: true });
  const publicJwk = await exportJWK(keyPair.publicKey);
  const privateJwk = await exportJWK(keyPair.privateKey);
  const jwksKid = `${RUN_ID}_kid`;

  insertedJwksKids.add(jwksKid);
  await db.collection("jwks").insertOne({
    _id: jwksKid,
    publicKey: JSON.stringify(publicJwk),
    privateKey: JSON.stringify(privateJwk),
    createdAt: new Date(),
  });

  async function sign(profile, overrides = {}) {
    return new SignJWT({
      sub: profile.betterAuthUserId,
      role: profile.role,
      roleVersion: 0,
      ...overrides,
    })
      .setProtectedHeader({ alg: "EdDSA", kid: jwksKid })
      .setIssuer(BETTER_AUTH_URL)
      .setAudience(BETTER_AUTH_URL)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(keyPair.privateKey);
  }

  customer1Jwt = await sign(customer1Profile);
  customer2Jwt = await sign(customer2Profile);
  owner1Jwt = await sign(owner1Profile);
  owner2Jwt = await sign(owner2Profile);
  adminJwt = await sign(adminProfile);
  unrelatedJwt = await sign(unrelatedProfile);
}

async function createExpiredJwt(profile) {
  const keyPair = await generateKeyPair("EdDSA", { extractable: true });
  const publicJwk = await exportJWK(keyPair.publicKey);
  const privateJwk = await exportJWK(keyPair.privateKey);
  const expiredKid = `${RUN_ID}_expired_${Date.now()}_${Math.random().toString(36).slice(2, 8)}_kid`;

  insertedJwksKids.add(expiredKid);
  await db.collection("jwks").insertOne({
    _id: expiredKid,
    publicKey: JSON.stringify(publicJwk),
    privateKey: JSON.stringify(privateJwk),
    createdAt: new Date(),
  });

  const token = await new SignJWT({
    sub: profile.betterAuthUserId,
    role: profile.role,
    roleVersion: 0,
  })
    .setProtectedHeader({ alg: "EdDSA", kid: expiredKid })
    .setIssuer(BETTER_AUTH_URL)
    .setAudience(BETTER_AUTH_URL)
    .setIssuedAt(Math.floor(Date.now() / 1000) - 7200)
    .setExpirationTime(Math.floor(Date.now() / 1000) - 3600)
    .sign(keyPair.privateKey);

  return { token, expiredKid };
}

async function cleanupExpiredKid(kid) {
  if (!kid || !db) return;
  insertedJwksKids.add(kid);
  await db.collection("jwks").deleteOne({ _id: kid });
}

class ProcessTerminationUnconfirmedError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "ProcessTerminationUnconfirmedError";
    this.details = details;
  }
}

function buildChildEnv() {
  // Explicit allowlist only. Never inherit unrelated parent env or real Stripe credentials.
  return {
    MONGODB_URI: process.env.MONGODB_URI,
    JWT_SECRET: process.env.JWT_SECRET,
    BETTER_AUTH_URL: process.env.BETTER_AUTH_URL,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
    CLIENT_URL: process.env.CLIENT_URL,
    IMGBB_API_KEY: process.env.IMGBB_API_KEY,
    DB_NAME,
    PORT: String(PORT),
    NODE_ENV: "test",
    CRON_DISABLED: "true",
    STRIPE_SECRET_KEY: "sk_test_dummy_phase12_booking_auth",
    STRIPE_WEBHOOK_SECRET: "whsec_dummy_phase12_booking_auth",
  };
}

let serverProc = null;
let lifecycleToken = null;
let serverState = "IDLE"; // IDLE | SPAWNING | RUNNING | STOPPING | EXITED | FAILED
let spawnConfirmed = false;
let readinessConfirmed = false;
let spawnFailedNoProcess = false;
let spawnOrNoProcessError = null;
let lastRuntimeError = null;
let exitObserved = false;
let exitCode = null;
let exitSignal = null;
let stopRequested = false;
let cleanupPromise = null;
let cleanupOwnerToken = null;
let exitWaitPromise = null;
let resolveExitWait = null;
let exitWaitSettled = false;
let onSpawnHandler = null;
let onErrorHandler = null;
let onExitHandler = null;

function processExists(proc) {
  return spawnConfirmed === true || (proc && typeof proc.pid === "number");
}

function detachSpawnAndErrorListeners(proc) {
  if (!proc) return;
  if (onSpawnHandler) {
    proc.off("spawn", onSpawnHandler);
    onSpawnHandler = null;
  }
  if (onErrorHandler) {
    proc.off("error", onErrorHandler);
    onErrorHandler = null;
  }
}

function detachExitListener(proc) {
  if (!proc) return;
  if (onExitHandler) {
    proc.off("exit", onExitHandler);
    onExitHandler = null;
  }
}

function detachProcessListeners(proc) {
  detachSpawnAndErrorListeners(proc);
  detachExitListener(proc);
}

function attachProcessListeners(proc, runToken) {
  detachProcessListeners(proc);

  onSpawnHandler = () => {
    if (lifecycleToken !== runToken || serverProc !== proc) return;
    // Spawn confirmed only. No RUNNING transition.
    spawnConfirmed = true;
  };

  onErrorHandler = (err) => {
    if (lifecycleToken !== runToken || serverProc !== proc) return;

    if (!spawnConfirmed && !processExists(proc)) {
      // Async no-process failure. Distinct from synchronous spawn() throw.
      spawnFailedNoProcess = true;
      spawnOrNoProcessError = err;
      if (resolveExitWait) {
        resolveExitWait({ kind: "no-process", error: err });
      }
      // No exitObserved. No proc discard. No exit listener removal.
      return;
    }

    // Post-spawn runtime error, or pre-spawn-confirmation error with PID.
    lastRuntimeError = err;
    // No exit listener removal. No exitObserved. No proc discard. No termination claim.
  };

  onExitHandler = (code, signal) => {
    if (lifecycleToken !== runToken || serverProc !== proc) return;

    exitObserved = true;
    exitCode = code;
    exitSignal = signal;

    if (resolveExitWait) {
      resolveExitWait({ kind: "exit", code, signal });
    }

    if (stopRequested || serverState === "STOPPING") {
      serverState = "EXITED";
    } else if (serverState === "SPAWNING") {
      serverState = "FAILED";
    } else if (serverState === "RUNNING") {
      serverState = "EXITED";
    } else if (serverState === "FAILED" || serverState === "EXITED") {
      // keep terminal state
    } else {
      serverState = "EXITED";
    }

    // Automatic finalization for the matching lifecycle only. No cleanup ownership clear.
    detachProcessListeners(proc);
    if (serverProc === proc && lifecycleToken === runToken) {
      serverProc = null;
      lifecycleToken = null;
    }
  };

  proc.once("spawn", onSpawnHandler);
  proc.on("error", onErrorHandler);
  proc.once("exit", onExitHandler);
}

function waitForReadiness({ proc, runToken, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timeoutId = null;
    let stdoutBuf = "";
    let onStdoutData = null;
    let onStderrData = null;

    const cleanupReadiness = () => {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (proc && onStdoutData) proc.stdout?.off("data", onStdoutData);
      if (proc && onStderrData) proc.stderr?.off("data", onStderrData);
    };

    const settleResolve = (value) => {
      if (settled) return;
      settled = true;
      cleanupReadiness();
      resolve(value);
    };
    const settleReject = (error) => {
      if (settled) return;
      settled = true;
      cleanupReadiness();
      reject(error);
    };

    onStdoutData = (data) => {
      if (settled) return;
      if (lifecycleToken !== runToken || serverProc !== proc) {
        settleReject(new Error("Startup aborted: lifecycle changed"));
        return;
      }
      if (stopRequested) {
        settleReject(new Error("Stop requested during startup"));
        return;
      }
      if (spawnFailedNoProcess) {
        settleReject(spawnOrNoProcessError || new Error("No-process terminal during startup"));
        return;
      }
      stdoutBuf += data.toString();
      if (stdoutBuf.includes("Server running on port") || stdoutBuf.includes("Server is ready")) {
        if (!spawnConfirmed) {
          // Do not accept readiness before spawn confirmation.
          return;
        }
        settleResolve({ ready: true });
      }
    };

    onStderrData = () => {
      // Diagnostic stream only; not terminal, not readiness.
    };

    timeoutId = setTimeout(() => {
      settleReject(new Error(`Server startup timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    proc.stdout?.on("data", onStdoutData);
    proc.stderr?.on("data", onStderrData);

    exitWaitPromise.then((record) => {
      if (record.kind === "no-process") {
        settleReject(record.error || new Error("Process never started"));
      } else {
        settleReject(new Error(`Process exited before readiness (code=${record.code}, signal=${record.signal})`));
      }
    });
  });
}

async function waitForExitWithTimeout(ms) {
  if (exitObserved) return { kind: "exit" };
  if (spawnFailedNoProcess) return { kind: "no-process" };

  let timer = null;
  try {
    return await Promise.race([
      exitWaitPromise.then((record) => ({ kind: record.kind })),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ kind: "timeout" }), ms);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function waitForSpawnOrTerminal({ proc, runToken }) {
  while (true) {
    if (lifecycleToken !== runToken) {
      if (exitObserved) return { kind: "exit" };
      if (spawnFailedNoProcess) return { kind: "no-process" };
      return { kind: "exit" };
    }
    if (exitObserved) return { kind: "exit" };
    if (spawnFailedNoProcess) return { kind: "no-process" };
    if (spawnConfirmed || processExists(proc)) return { kind: "spawn-confirmed" };

    // Spawn pending. Wait for spawn/error/exit. No timeout-to-signal.
    const outcome = await new Promise((resolve) => {
      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        proc.off("spawn", onSpawn);
        proc.off("error", onError);
        resolve(result);
      };

      const onSpawn = () => finish({ kind: "spawn-confirmed" });
      const onError = () => {
        setImmediate(() => {
          if (exitObserved) finish({ kind: "exit" });
          else if (spawnFailedNoProcess) finish({ kind: "no-process" });
          else if (spawnConfirmed || processExists(proc)) finish({ kind: "spawn-confirmed" });
          else finish({ kind: "pending" });
        });
      };
      const onExitResolved = (record) => {
        if (record.kind === "no-process") finish({ kind: "no-process" });
        else finish({ kind: "exit" });
      };

      proc.once("spawn", onSpawn);
      proc.once("error", onError);
      exitWaitPromise.then(onExitResolved);
    });

    if (outcome.kind !== "pending") return outcome;
    // Still pending: loop again. No signal, no discard.
  }
}

function assertCurrentCleanupOwner(token, proc, runToken) {
  if (cleanupOwnerToken !== token) throw new Error("Cleanup ownership lost");
  if (cleanupPromise === null) throw new Error("Cleanup promise missing");
  if (serverProc !== proc) throw new Error("Cleanup process identity mismatch");
  if (lifecycleToken !== runToken) throw new Error("Cleanup lifecycle token mismatch");
}

function finalizeExitedProcess({ proc, runToken, token }) {
  if (token && cleanupOwnerToken !== token) return;
  if (lifecycleToken !== runToken) return;
  if (serverProc !== proc) return;
  if (!exitObserved) throw new Error("Invariant violation: finalizeExitedProcess without exit");

  detachProcessListeners(proc);
  serverProc = null;
  lifecycleToken = null;
  if (serverState !== "FAILED") serverState = "EXITED";
}

function finalizeNoProcess({ proc, runToken, token }) {
  if (token && cleanupOwnerToken !== token) return;
  if (lifecycleToken !== runToken) return;
  if (serverProc !== proc) return;
  if (!spawnFailedNoProcess) throw new Error("Invariant violation: finalizeNoProcess without no-process terminal");
  if (exitObserved) throw new Error("Invariant violation: no-process and exit both observed");

  detachProcessListeners(proc);
  serverProc = null;
  lifecycleToken = null;
  serverState = "FAILED";
}

async function terminateConfirmedProcess({ proc, runToken, token, reason }) {
  const SIGTERM_GRACE_MS = 5000;
  const SIGKILL_GRACE_MS = 3000;
  const MAX_KILL_RETRIES = 2;

  if (exitObserved || spawnFailedNoProcess) return;
  assertCurrentCleanupOwner(token, proc, runToken);

  if (!exitObserved) {
    try {
      proc.kill("SIGTERM");
    } catch (killErr) {
      // Kill-operation error is NOT termination.
      lastRuntimeError = new Error(`SIGTERM kill error: ${errorMessage(killErr)}`);
      lastRuntimeError.cause = killErr;
      if (exitObserved || spawnFailedNoProcess) return;
    }
  }

  const termWait = await waitForExitWithTimeout(SIGTERM_GRACE_MS);
  if (termWait.kind === "exit" || termWait.kind === "no-process") return;

  for (let attempt = 1; attempt <= MAX_KILL_RETRIES; attempt++) {
    if (exitObserved || spawnFailedNoProcess) return;
    assertCurrentCleanupOwner(token, proc, runToken);

    try {
      proc.kill("SIGKILL");
    } catch (killErr) {
      // Kill-operation error is NOT termination.
      lastRuntimeError = new Error(`SIGKILL kill error (attempt ${attempt}): ${errorMessage(killErr)}`);
      lastRuntimeError.cause = killErr;
      if (exitObserved || spawnFailedNoProcess) return;
    }

    const killWait = await waitForExitWithTimeout(SIGKILL_GRACE_MS);
    if (killWait.kind === "exit" || killWait.kind === "no-process") return;
    // Timeout: no termination claim; retry if attempts remain.
  }

  throw new ProcessTerminationUnconfirmedError(
    `Termination unconfirmed after SIGTERM/SIGKILL retries (reason=${reason}, pid=${String(proc.pid)})`,
    {
      reason,
      pid: proc.pid ?? null,
      spawnConfirmed,
      exitObserved,
      spawnFailedNoProcess,
      lastRuntimeError: lastRuntimeError ? errorMessage(lastRuntimeError) : null,
    }
  );
}

async function runCleanup({ token, proc, runToken, reason }) {
  assertCurrentCleanupOwner(token, proc, runToken);

  stopRequested = true;
  if (serverState === "SPAWNING" || serverState === "RUNNING") {
    serverState = "STOPPING";
  } else if (serverState !== "EXITED" && serverState !== "FAILED") {
    serverState = "STOPPING";
  }

  if (exitObserved) {
    finalizeExitedProcess({ proc, runToken, token });
    return;
  }
  if (spawnFailedNoProcess) {
    finalizeNoProcess({ proc, runToken, token });
    return;
  }

  const outcome = await waitForSpawnOrTerminal({ proc, runToken });

  if (outcome.kind === "no-process") {
    finalizeNoProcess({ proc, runToken, token });
    return;
  }
  if (outcome.kind === "exit") {
    finalizeExitedProcess({ proc, runToken, token });
    return;
  }

  if (!processExists(proc) && !spawnConfirmed) {
    throw new Error("Invariant violation: spawn unresolved but cleanup attempted signaling");
  }

  await terminateConfirmedProcess({ proc, runToken, token, reason });

  if (exitObserved) {
    finalizeExitedProcess({ proc, runToken, token });
    return;
  }
  if (spawnFailedNoProcess) {
    finalizeNoProcess({ proc, runToken, token });
    return;
  }

  throw new Error("Invariant violation: terminateConfirmedProcess returned without terminal observation");
}

function stopServer(reason = "stop-requested") {
  // Fast path: same active cleanup promise object.
  if (cleanupPromise) {
    return cleanupPromise;
  }

  // No active process to clean up.
  if (serverProc === null) {
    if (spawnFailedNoProcess) serverState = "FAILED";
    else if (exitObserved) serverState = "EXITED";
    else serverState = "IDLE";
    return Promise.resolve();
  }

  // Synchronous ownership capture (no await before publication).
  const token = { id: Symbol("cleanup"), reason };
  const proc = serverProc;
  const runToken = lifecycleToken;

  let resolveOwned;
  let rejectOwned;
  const ownedPromise = new Promise((resolve, reject) => {
    resolveOwned = resolve;
    rejectOwned = reject;
  });

  // Publish ownership BEFORE runCleanup() starts.
  cleanupPromise = ownedPromise;
  cleanupOwnerToken = token;

  // Start cleanup only after shared ownership is visible.
  (async () => {
    try {
      await runCleanup({ token, proc, runToken, reason });
      resolveOwned(undefined);
    } catch (err) {
      rejectOwned(err);
    } finally {
      // Identity-guarded owner finalizer only.
      if (cleanupOwnerToken === token && cleanupPromise === ownedPromise) {
        cleanupPromise = null;
        cleanupOwnerToken = null;
      }
      // Stale owner: do nothing.
    }
  })();

  return ownedPromise;
}

function buildStartupFailureError(ctx) {
  const parts = [];
  parts.push(`Startup failed: ${errorMessage(ctx.startupErr)}`);
  if (ctx.spawnFailedNoProcess) {
    parts.push(`No process started: ${errorMessage(ctx.spawnOrNoProcessError)}`);
  } else if (ctx.exitObserved) {
    parts.push(`Process exited (code=${ctx.exitCode}, signal=${ctx.exitSignal})`);
  } else if (ctx.cleanupErr) {
    parts.push(`Cleanup failed: ${errorMessage(ctx.cleanupErr)}`);
  }
  if (ctx.lastRuntimeError) {
    parts.push(`Last runtime error: ${errorMessage(ctx.lastRuntimeError)}`);
  }
  const err = new Error(parts.join(" | "));
  err.name = "ServerStartupError";
  err.cause = ctx.startupErr;
  if (ctx.cleanupErr) {
    err.cleanupError = ctx.cleanupErr;
  }
  err.details = {
    startupError: ctx.startupErr,
    cleanupError: ctx.cleanupErr,
    spawnFailedNoProcess: ctx.spawnFailedNoProcess,
    spawnOrNoProcessError: ctx.spawnOrNoProcessError,
    exitObserved: ctx.exitObserved,
    exitCode: ctx.exitCode,
    exitSignal: ctx.exitSignal,
    lastRuntimeError: ctx.lastRuntimeError,
  };
  return err;
}

async function startServer() {
  if (cleanupPromise) {
    throw new Error("Cannot start: cleanup in progress");
  }
  if (serverState === "SPAWNING" || serverState === "RUNNING" || serverState === "STOPPING") {
    throw new Error(`Cannot start: invalid state ${serverState}`);
  }
  if (serverProc !== null || lifecycleToken !== null) {
    throw new Error("Invariant violation: previous lifecycle not finalized");
  }

  spawnConfirmed = false;
  readinessConfirmed = false;
  spawnFailedNoProcess = false;
  spawnOrNoProcessError = null;
  lastRuntimeError = null;
  exitObserved = false;
  exitCode = null;
  exitSignal = null;
  stopRequested = false;
  exitWaitSettled = false;
  resolveExitWait = null;
  onSpawnHandler = null;
  onErrorHandler = null;
  onExitHandler = null;

  serverState = "SPAWNING";
  const runToken = { id: Symbol("lifecycle") };
  lifecycleToken = runToken;

  const childEnv = buildChildEnv();

  let proc;
  try {
    proc = spawn(process.execPath, ["server.js"], {
      cwd: process.cwd(),
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (spawnErr) {
    // Synchronous spawn exception: no ChildProcess created.
    const err = new Error(`Synchronous spawn exception: ${errorMessage(spawnErr)}`);
    err.cause = spawnErr;
    spawnFailedNoProcess = true;
    spawnOrNoProcessError = err;
    exitObserved = false;
    serverProc = null;
    readinessConfirmed = false;
    spawnConfirmed = false;
    serverState = "FAILED";
    lifecycleToken = null;
    throw err;
  }

  serverProc = proc;
  exitWaitPromise = new Promise((resolve) => {
    resolveExitWait = (record) => {
      if (exitWaitSettled) return;
      exitWaitSettled = true;
      resolve(Object.freeze(record));
    };
  });
  attachProcessListeners(proc, runToken);

  let startupErr = null;
  try {
    await waitForReadiness({ proc, runToken, timeoutMs: 30000 });

    if (lifecycleToken !== runToken || serverProc !== proc) {
      throw new Error("Startup aborted: lifecycle changed during readiness");
    }
    if (stopRequested || serverState === "STOPPING") {
      throw new Error("Startup aborted: stop requested before readiness completion");
    }
    if (spawnFailedNoProcess) {
      throw new Error(`Startup failed before process start: ${errorMessage(spawnOrNoProcessError)}`);
    }
    if (exitObserved) {
      throw new Error(`Startup failed: process exited before readiness (code=${exitCode}, signal=${exitSignal})`);
    }
    if (!spawnConfirmed) {
      throw new Error("Startup invalid: readiness resolved before spawn confirmation");
    }

    readinessConfirmed = true;
    serverState = "RUNNING";
    return { proc, lifecycleToken: runToken };
  } catch (err) {
    startupErr = err;
  }

  let cleanupErr = null;
  try {
    await stopServer(`startup-failed:${errorMessage(startupErr)}`);
  } catch (err) {
    cleanupErr = err;
  }

  if (spawnFailedNoProcess) {
    serverState = "FAILED";
  } else if (exitObserved) {
    serverState = "FAILED";
  } else if (cleanupErr) {
    serverState = "STOPPING";
  } else {
    serverState = "FAILED";
  }

  throw buildStartupFailureError({
    startupErr,
    cleanupErr,
    spawnFailedNoProcess,
    spawnOrNoProcessError,
    exitObserved,
    exitCode,
    exitSignal,
    lastRuntimeError,
  });
}

async function cleanupFixtures() {
  if (!db) return;
  const cleanupErrors = [];

  try {
    if (bookingIds.length > 0) {
      await db.collection("bookings").deleteMany({ _id: { $in: bookingIds } });
    }
    await db.collection("bookings").deleteMany({ notes: { $regex: `^${escapeRegex(RUN_ID)}` } });
  } catch (e) {
    cleanupErrors.push(new Error(`bookings cleanup failed: ${errorMessage(e)}`));
  }

  try {
    if (equipmentIds.length > 0) {
      await db.collection("equipment").deleteMany({ _id: { $in: equipmentIds } });
    }
    await db.collection("equipment").deleteMany({ name: { $regex: `^${escapeRegex(RUN_ID)}_equipment_` } });
  } catch (e) {
    cleanupErrors.push(new Error(`equipment cleanup failed: ${errorMessage(e)}`));
  }

  try {
    if (profileIds.length > 0) {
      await db.collection("profiles").deleteMany({ _id: { $in: profileIds } });
    }
    await db.collection("profiles").deleteMany({ betterAuthUserId: { $regex: `^${escapeRegex(RUN_ID)}_` } });
  } catch (e) {
    cleanupErrors.push(new Error(`profiles cleanup failed: ${errorMessage(e)}`));
  }

  try {
    if (insertedJwksKids.size > 0) {
      await db.collection("jwks").deleteMany({ _id: { $in: [...insertedJwksKids] } });
    }
    await db.collection("jwks").deleteMany({ _id: { $regex: `^${escapeRegex(RUN_ID)}_` } });
  } catch (e) {
    cleanupErrors.push(new Error(`jwks cleanup failed: ${errorMessage(e)}`));
  }

  if (cleanupErrors.length > 0) {
    throw cleanupErrors.length === 1 ? cleanupErrors[0] : new AggregateError(cleanupErrors, "Fixture cleanup errors");
  }
}

const tests = [
  test("Admin can access a booking", async () => {
    const res = await fetchJson(`/api/bookings/${normalBookingId.toString()}`, {
      headers: { Authorization: `Bearer ${adminJwt}` },
    });
    assert(res.status === 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert(res.body?.success === true, "Expected success true");
    assert(res.body?.data?.booking?._id?.toString?.() === normalBookingId.toString() || res.body?.data?.booking?._id === normalBookingId.toString(), "Expected booking id to match");
  }),

  test("Customer can access their own booking", async () => {
    const res = await fetchJson(`/api/bookings/${normalBookingId.toString()}`, {
      headers: { Authorization: `Bearer ${customer1Jwt}` },
    });
    assert(res.status === 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert(res.body?.success === true, "Expected success true");
  }),

  test("Owner can access a booking for their equipment", async () => {
    const res = await fetchJson(`/api/bookings/${normalBookingId.toString()}`, {
      headers: { Authorization: `Bearer ${owner1Jwt}` },
    });
    assert(res.status === 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert(res.body?.success === true, "Expected success true");
  }),

  test("Different customer receives 403", async () => {
    const res = await fetchJson(`/api/bookings/${normalBookingId.toString()}`, {
      headers: { Authorization: `Bearer ${customer2Jwt}` },
    });
    assert(res.status === 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert(res.body?.success === false, "Expected success false");
    assert(res.body?.error?.code === "FORBIDDEN", `Expected FORBIDDEN, got ${res.body?.error?.code}`);
  }),

  test("Different owner receives 403", async () => {
    const res = await fetchJson(`/api/bookings/${normalBookingId.toString()}`, {
      headers: { Authorization: `Bearer ${owner2Jwt}` },
    });
    assert(res.status === 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert(res.body?.success === false, "Expected success false");
    assert(res.body?.error?.code === "FORBIDDEN", `Expected FORBIDDEN, got ${res.body?.error?.code}`);
  }),

  test("Unrelated user receives 403", async () => {
    const res = await fetchJson(`/api/bookings/${normalBookingId.toString()}`, {
      headers: { Authorization: `Bearer ${unrelatedJwt}` },
    });
    assert(res.status === 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert(res.body?.success === false, "Expected success false");
    assert(res.body?.error?.code === "FORBIDDEN", `Expected FORBIDDEN, got ${res.body?.error?.code}`);
  }),

  test("Booking with missing ownerId returns 403 to a non-owner", async () => {
    const res = await fetchJson(`/api/bookings/${missingOwnerBookingId.toString()}`, {
      headers: { Authorization: `Bearer ${owner1Jwt}` },
    });
    assert(res.status === 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert(res.body?.success === false, "Expected success false");
    assert(res.body?.error?.code === "FORBIDDEN", `Expected FORBIDDEN, got ${res.body?.error?.code}`);
  }),

  test("Booking with ownerId null returns 403 to a non-owner", async () => {
    const res = await fetchJson(`/api/bookings/${nullOwnerBookingId.toString()}`, {
      headers: { Authorization: `Bearer ${owner1Jwt}` },
    });
    assert(res.status === 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert(res.body?.success === false, "Expected success false");
    assert(res.body?.error?.code === "FORBIDDEN", `Expected FORBIDDEN, got ${res.body?.error?.code}`);
  }),

  test("String ownerId matching the owner's profile ID follows current controller behavior", async () => {
    const res = await fetchJson(`/api/bookings/${stringOwnerBookingId.toString()}`, {
      headers: { Authorization: `Bearer ${owner1Jwt}` },
    });
    assert(res.status === 200, `Expected 200 (current behavior allows string ownerId match), got ${res.status}: ${JSON.stringify(res.body)}`);
    assert(res.body?.success === true, "Expected success true");
  }),

  test("Missing token returns 401", async () => {
    const res = await fetchJson(`/api/bookings/${normalBookingId.toString()}`);
    assert(res.status === 401, `Expected 401, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert(res.body?.success === false, "Expected success false");
    assert(res.body?.error?.code === "MISSING_TOKEN", `Expected MISSING_TOKEN, got ${res.body?.error?.code}`);
  }),

  test("Invalid/expired token returns 401", async () => {
    const invalidRes = await fetchJson(`/api/bookings/${normalBookingId.toString()}`, {
      headers: { Authorization: "Bearer not-a-valid-jwt" },
    });
    assert(invalidRes.status === 401, `Expected 401 for invalid token, got ${invalidRes.status}: ${JSON.stringify(invalidRes.body)}`);
    assert(invalidRes.body?.success === false, "Expected success false for invalid token");

    const { token: expiredToken, expiredKid } = await createExpiredJwt(customer1Profile);
    try {
      const expiredRes = await fetchJson(`/api/bookings/${normalBookingId.toString()}`, {
        headers: { Authorization: `Bearer ${expiredToken}` },
      });
      assert(expiredRes.status === 401, `Expected 401 for expired token, got ${expiredRes.status}: ${JSON.stringify(expiredRes.body)}`);
      assert(expiredRes.body?.success === false, "Expected success false for expired token");
      const code = expiredRes.body?.error?.code;
      assert(code === "INVALID_TOKEN" || code === "MALFORMED_TOKEN", `Expected INVALID_TOKEN or MALFORMED_TOKEN for expired token, got ${code}`);
    } finally {
      await cleanupExpiredKid(expiredKid);
    }
  }),
];

async function main() {
  let testError = null;

  try {
    await loadDatabaseModules();
    db = await connectAppDB();

    const actualDbName = db.databaseName;
    if (actualDbName !== "equipment_rental_phase41_test_db") {
      throw new Error(`Connected to unsafe db: ${actualDbName}`);
    }

    await insertProfiles();
    const { eq1Id } = await insertEquipment();
    await insertBookings(eq1Id);
    await createAuthFixtures();

    await startServer();

    for (const t of tests) {
      await t();
    }
  } catch (e) {
    testError = e;
  } finally {
    const cleanupErrors = [];

    try {
      if (serverProc !== null || cleanupPromise !== null) {
        await stopServer("test-finally");
      }
    } catch (e) {
      cleanupErrors.push(new Error(`Server cleanup failed: ${errorMessage(e)}`));
      if (e && e.cleanupError) {
        cleanupErrors.push(new Error(`Server cleanup nested error: ${errorMessage(e.cleanupError)}`));
      }
    }

    try {
      if (db) await cleanupFixtures();
    } catch (e) {
      cleanupErrors.push(new Error(`Fixture cleanup failed: ${errorMessage(e)}`));
    }

    try {
      if (getClient) {
        await closeAppDB();
      }
    } catch (e) {
      cleanupErrors.push(new Error(`DB close failed: ${errorMessage(e)}`));
    }

    if (testError || cleanupErrors.length > 0) {
      if (testError) console.error(`TEST ERROR: ${errorMessage(testError)}`);
      if (testError && testError.cleanupError) {
        console.error(`TEST STARTUP CLEANUP ERROR: ${errorMessage(testError.cleanupError)}`);
      }
      for (const err of cleanupErrors) console.error(`CLEANUP ERROR: ${errorMessage(err)}`);
      console.log(`\nTOTAL:${results.length} PASS:${passed} FAIL:${failed + (testError ? 1 : 0)}`);
      process.exit(1);
    }
  }

  console.log(`\nTOTAL:${results.length} PASS:${passed} FAIL:${failed}`);
  for (const r of results.filter((r) => r.status === "FAIL")) {
    console.log(`- ${r.name}: ${r.error}`);
  }
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
