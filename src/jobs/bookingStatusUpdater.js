import cron from "node-cron";
import { getDB, withTransaction } from "../config/db.js";
import { COLLECTIONS } from "../config/indexes.js";
import { queueCompletionEmails } from "./emailProcessor.js";
import { acquireJobLock, releaseJobLock, renewJobLock } from "./jobLock.js";

const BOOKING_LOCK = "booking-status-updater";
const BOOKING_LEASE_MS = 120000;
const BOOKING_HEARTBEAT_MS = 60000;

let scheduled = false;

export async function runBookingStatusUpdate() {
  const lock = await acquireJobLock(BOOKING_LOCK, BOOKING_LEASE_MS);
  if (!lock.acquired) {
    console.log("[CRON] Booking status updater skipped: lock not acquired.");
    return { skipped: true };
  }

  const owner = lock.owner;
  let ownsLock = true;
  let renewing = false;

  const heartbeat = setInterval(async () => {
    if (renewing) return;
    renewing = true;
    try {
      const ok = await renewJobLock(BOOKING_LOCK, owner, BOOKING_LEASE_MS);
      if (!ok) {
        ownsLock = false;
        console.warn("[BOOKING] Lost job lock ownership; stopping new bookings.");
      }
    } catch (err) {
      ownsLock = false;
      console.error("[BOOKING] Heartbeat error; stopping new bookings:", err.message);
    } finally {
      renewing = false;
    }
  }, BOOKING_HEARTBEAT_MS);

  try {
    const db = getDB();
    const now = new Date();
    let modifiedCount = 0;

    const eligible = await db.collection(COLLECTIONS.BOOKINGS).find({
      bookingStatus: "confirmed",
      paymentStatus: "paid",
      endDate: { $lt: now },
    }).toArray();

    for (const booking of eligible) {
      if (!ownsLock) break;

      // Atomic ownership check before starting a new booking.
      try {
        const ok = await renewJobLock(BOOKING_LOCK, owner, BOOKING_LEASE_MS);
        if (!ok) {
          ownsLock = false;
          console.warn("[BOOKING] Lost job lock ownership; stopping new bookings.");
          break;
        }
      } catch (err) {
        ownsLock = false;
        console.error("[BOOKING] Ownership check error; stopping new bookings:", err.message);
        break;
      }

      let txnErr = null;
      let bookingProcessed = false;

      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const completed = await withTransaction(async (session) => {
            // Re-check eligibility inside the transaction
            const current = await db.collection(COLLECTIONS.BOOKINGS).findOne({
              _id: booking._id,
              bookingStatus: "confirmed",
              paymentStatus: "paid",
              endDate: { $lt: now },
            }, { session });

            if (!current) {
              // Already completed by another process or no longer eligible
              return false;
            }

            const updated = await db.collection(COLLECTIONS.BOOKINGS).findOneAndUpdate(
              {
                _id: booking._id,
                bookingStatus: "confirmed",
                paymentStatus: "paid",
                endDate: { $lt: now },
              },
              { $set: { bookingStatus: "completed", updatedAt: now } },
              { returnDocument: "after", session }
            );

            if (!updated || !updated.value) {
              return false;
            }

            await queueCompletionEmails(db, updated.value, session);
            return true;
          });

          txnErr = null;
          if (completed) {
            modifiedCount += 1;
          }
          bookingProcessed = true;
          break; // Transaction completed successfully
        } catch (err) {
          txnErr = err;
          const isEmailOutboxDuplicate = err.code === 11000
            && err.keyPattern
            && err.keyPattern.bookingId === 1
            && err.keyPattern.recipientType === 1;

          if (!isEmailOutboxDuplicate || attempt === 2) {
            break; // Not retryable, or last attempt exhausted
          }

          // Exponential backoff before next attempt
          await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt) * 100));
        }
      }

      if (txnErr) {
        console.error("[CRON] Transaction failed for booking:", booking._id, txnErr.message);
        // Transaction aborted — booking status remains unchanged. Next cron run will retry.
      }
    }

    if (modifiedCount > 0) {
      console.log(`[CRON] Auto-completed ${modifiedCount} booking(s).`);
    }
    await db.collection(COLLECTIONS.CHECKOUT_INTENTS).updateMany(
      { status: "pending", expiresAt: { $lt: now } },
      { $set: { status: "expired", updatedAt: now } }
    );

    return { modifiedCount };
  } catch (err) {
    console.error("[CRON] Booking status updater error:", err.message);
    throw err;
  } finally {
    clearInterval(heartbeat);
    try {
      await releaseJobLock(BOOKING_LOCK, owner);
    } catch (releaseErr) {
      console.error("[CRON] Failed to release booking lock:", releaseErr.message);
    }
  }
}

export function startBookingStatusUpdater() {
  if (scheduled) {
    console.log("[CRON] Booking status updater already scheduled; skipping duplicate registration.");
    return;
  }
  scheduled = true;

  cron.schedule("0 * * * *", async () => {
    console.log("[CRON] Running booking status updater...");
    try {
      await runBookingStatusUpdate();
    } catch (err) {
      console.error("[CRON] Booking status updater error:", err.message);
    }
  });

  console.log("[CRON] Booking status updater scheduled (every hour).");
}
