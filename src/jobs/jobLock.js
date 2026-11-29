import { randomUUID } from "node:crypto";
import { getDB } from "../config/db.js";

const LOCK_COLLECTION = "jobLocks";

export async function acquireJobLock(jobName, leaseMs) {
  const db = getDB();
  const owner = randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + leaseMs);

  try {
    await db.collection(LOCK_COLLECTION).insertOne({
      _id: jobName,
      owner,
      acquiredAt: now,
      expiresAt,
    });
    return { acquired: true, owner };
  } catch (err) {
    if (err && err.code !== 11000) throw err;
    const res = await db.collection(LOCK_COLLECTION).findOneAndUpdate(
      { _id: jobName, expiresAt: { $lt: now } },
      {
        $set: {
          owner,
          acquiredAt: now,
          expiresAt: new Date(now.getTime() + leaseMs),
        },
      },
      { returnDocument: "after" }
    );
    if (res && res.value && res.value.owner === owner) {
      return { acquired: true, owner };
    }
    return { acquired: false, owner: null };
  }
}

export async function renewJobLock(jobName, owner, leaseMs) {
  const db = getDB();
  const now = new Date();
  const res = await db.collection(LOCK_COLLECTION).findOneAndUpdate(
    { _id: jobName, owner },
    { $set: { expiresAt: new Date(now.getTime() + leaseMs) } },
    { returnDocument: "after" }
  );
  return !!(res && res.value && res.value.owner === owner);
}

export async function releaseJobLock(jobName, owner) {
  const db = getDB();
  await db.collection(LOCK_COLLECTION).deleteOne({ _id: jobName, owner });
}