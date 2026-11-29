import nodemailer from "nodemailer";
import { randomUUID } from "node:crypto";
import cron from "node-cron";
import { getDB } from "../config/db.js";
import { COLLECTIONS } from "../config/indexes.js";
import { acquireJobLock, releaseJobLock, renewJobLock } from "./jobLock.js";

function createTransporter() {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    return null;
  }
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || "smtp.gmail.com",
    port: parseInt(process.env.SMTP_PORT) || 587,
    secure: false,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 30000,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
}

function bookingConfirmationTemplate({ recipientName, equipmentName, startDate, endDate, quantity, totalPrice, role }) {
  const roleText = role === "owner" ? "A customer has booked your equipment." : "Your booking has been confirmed.";
  return {
    subject: `Booking Confirmed: ${equipmentName}`,
    html: `
      <div style="font-family: Inter, sans-serif; max-width: 600px; margin: 0 auto; background: #0A0A0A; color: #F0EDE8; padding: 32px; border-radius: 12px;">
        <div style="text-align: center; margin-bottom: 32px;">
          <h1 style="color: #E8B84B; font-size: 24px; margin: 0;">RentGear</h1>
          <p style="color: #9A9A9A; margin: 8px 0 0;">Equipment Rental Platform</p>
        </div>
        <div style="background: #141414; border-radius: 8px; padding: 24px; border: 1px solid #252525;">
          <h2 style="color: #E8B84B; margin-top: 0;">Booking Confirmed ✓</h2>
          <p>Hi ${recipientName},</p>
          <p>${roleText}</p>
          <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
            <tr><td style="padding: 8px; color: #9A9A9A; border-bottom: 1px solid #252525;">Equipment</td><td style="padding: 8px; border-bottom: 1px solid #252525;">${equipmentName}</td></tr>
            <tr><td style="padding: 8px; color: #9A9A9A; border-bottom: 1px solid #252525;">Start Date</td><td style="padding: 8px; border-bottom: 1px solid #252525;">${new Date(startDate).toDateString()}</td></tr>
            <tr><td style="padding: 8px; color: #9A9A9A; border-bottom: 1px solid #252525;">End Date</td><td style="padding: 8px; border-bottom: 1px solid #252525;">${new Date(endDate).toDateString()}</td></tr>
            <tr><td style="padding: 8px; color: #9A9A9A; border-bottom: 1px solid #252525;">Quantity</td><td style="padding: 8px; border-bottom: 1px solid #252525;">${quantity}</td></tr>
            <tr><td style="padding: 8px; color: #9A9A9A; font-weight: bold;">Total</td><td style="padding: 8px; color: #E8B84B; font-weight: bold;">$${totalPrice.toFixed(2)}</td></tr>
          </table>
        </div>
        <p style="color: #6B6B6B; font-size: 12px; text-align: center; margin-top: 24px;">© ${new Date().getFullYear()} RentGear — Equipment Rental Platform</p>
      </div>
    `,
  };
}

function bookingCompletionTemplate({ recipientName, equipmentName, startDate, endDate, quantity, totalPrice, role }) {
  const roleText = role === "owner" ? "A rental for your equipment has been completed." : "Your rental has been completed.";
  return {
    subject: `Rental Completed: ${equipmentName}`,
    html: `
      <div style="font-family: Inter, sans-serif; max-width: 600px; margin: 0 auto; background: #0A0A0A; color: #F0EDE8; padding: 32px; border-radius: 12px;">
        <div style="text-align: center; margin-bottom: 32px;">
          <h1 style="color: #E8B84B; font-size: 24px; margin: 0;">RentGear</h1>
          <p style="color: #9A9A9A; margin: 8px 0 0;">Equipment Rental Platform</p>
        </div>
        <div style="background: #141414; border-radius: 8px; padding: 24px; border: 1px solid #252525;">
          <h2 style="color: #E8B84B; margin-top: 0;">Rental Completed ✓</h2>
          <p>Hi ${recipientName},</p>
          <p>${roleText}</p>
          <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
            <tr><td style="padding: 8px; color: #9A9A9A; border-bottom: 1px solid #252525;">Equipment</td><td style="padding: 8px; border-bottom: 1px solid #252525;">${equipmentName}</td></tr>
            <tr><td style="padding: 8px; color: #9A9A9A; border-bottom: 1px solid #252525;">Start Date</td><td style="padding: 8px; border-bottom: 1px solid #252525;">${new Date(startDate).toDateString()}</td></tr>
            <tr><td style="padding: 8px; color: #9A9A9A; border-bottom: 1px solid #252525;">End Date</td><td style="padding: 8px; border-bottom: 1px solid #252525;">${new Date(endDate).toDateString()}</td></tr>
            <tr><td style="padding: 8px; color: #9A9A9A; border-bottom: 1px solid #252525;">Quantity</td><td style="padding: 8px; border-bottom: 1px solid #252525;">${quantity}</td></tr>
            <tr><td style="padding: 8px; color: #9A9A9A; font-weight: bold;">Total</td><td style="padding: 8px; color: #E8B84B; font-weight: bold;">$${totalPrice.toFixed(2)}</td></tr>
          </table>
        </div>
        <p style="color: #6B6B6B; font-size: 12px; text-align: center; margin-top: 24px;">© ${new Date().getFullYear()} RentGear — Equipment Rental Platform</p>
      </div>
    `,
  };
}

export async function queueBookingEmails(db, bookingId, intent) {
  const equipment = await db.collection(COLLECTIONS.EQUIPMENT).findOne({ _id: intent.equipmentId });
  const renterProfile = await db.collection(COLLECTIONS.PROFILES).findOne({ betterAuthUserId: intent.userId });
  const ownerProfile = await db.collection(COLLECTIONS.PROFILES).findOne({ betterAuthUserId: intent.ownerId });

  const emailsToQueue = [];

  if (renterProfile?.email) {
    emailsToQueue.push({
      bookingId,
      recipientType: "renter",
      recipientEmail: renterProfile.email,
      recipientName: renterProfile.name,
      template: "booking_confirmation",
      status: "pending",
      attempts: 0,
      metadata: {
        recipientName: renterProfile.name,
        equipmentName: equipment?.name || "Equipment",
        startDate: intent.startDate,
        endDate: intent.endDate,
        quantity: intent.quantity,
        totalPrice: intent.totalPrice,
        role: "renter",
      },
      createdAt: new Date(),
    });
  }

  if (ownerProfile?.email) {
    emailsToQueue.push({
      bookingId,
      recipientType: "owner",
      recipientEmail: ownerProfile.email,
      recipientName: ownerProfile.name,
      template: "booking_confirmation",
      status: "pending",
      attempts: 0,
      metadata: {
        recipientName: ownerProfile.name,
        equipmentName: equipment?.name || "Equipment",
        startDate: intent.startDate,
        endDate: intent.endDate,
        quantity: intent.quantity,
        totalPrice: intent.totalPrice,
        role: "owner",
      },
      createdAt: new Date(),
    });
  }

  if (emailsToQueue.length > 0) {
    await db.collection(COLLECTIONS.EMAIL_OUTBOX).insertMany(emailsToQueue);
  }
}

const LEASE_MS = 240000;
const BATCH_LIMIT = 5;
const EMAIL_LEASE_MS = 240000;
const HEARTBEAT_INTERVAL_MS = 60000;
const MAX_EXECUTION_MS = 240000;

export async function processPendingEmails() {
  const lock = await acquireJobLock(EMAIL_LOCK, EMAIL_LEASE_MS);
  if (!lock.acquired) {
    console.log("[EMAIL] Email processor skipped: lock not acquired.");
    return { skipped: true };
  }

  const owner = lock.owner;
  let ownsLock = true;
  const startedAt = Date.now();

  const heartbeat = setInterval(async () => {
    try {
      const ok = await renewJobLock(EMAIL_LOCK, owner, EMAIL_LEASE_MS);
      if (!ok) {
        ownsLock = false;
        console.warn("[EMAIL] Lost job lock ownership; stopping new claims.");
      }
    } catch (err) {
      ownsLock = false;
      console.error("[EMAIL] Heartbeat error; stopping new claims:", err.message);
    }
  }, HEARTBEAT_INTERVAL_MS);

  try {
    const transporter = createTransporter();
    if (!transporter) {
      console.log("[EMAIL] SMTP not configured. Email notifications disabled.");
      return { processed: 0 };
    }

    const db = getDB();
    let processed = 0;

    for (let i = 0; i < BATCH_LIMIT; i += 1) {
      if (!ownsLock) break;
      if (Date.now() - startedAt >= MAX_EXECUTION_MS) {
        console.log("[EMAIL] Execution deadline reached; stopping new claims.");
        break;
      }

      const now = new Date();

      const recovered = await db.collection(COLLECTIONS.EMAIL_OUTBOX).findOneAndUpdate(
        {
          status: "processing",
          leaseExpiresAt: { $lt: now },
          attempts: { $gte: 3 },
        },
        {
          $set: {
            status: "failed",
            lastError: "Lease expired after maximum attempts",
            lastAttemptAt: now,
            updatedAt: now,
          },
        },
        { returnDocument: "after" }
      );
      if (recovered && recovered.value) {
        continue;
      }

      const workerId = randomUUID();
      const leaseExpiresAt = new Date(now.getTime() + LEASE_MS);

      const claimed = await db.collection(COLLECTIONS.EMAIL_OUTBOX).findOneAndUpdate(
        {
          $or: [
            { status: "pending", attempts: { $lt: 3 } },
            { status: "processing", leaseExpiresAt: { $lt: now }, attempts: { $lt: 3 } },
          ],
        },
        {
          $set: {
            status: "processing",
            workerId,
            leaseExpiresAt,
            claimedAt: now,
            updatedAt: now,
          },
          $inc: { attempts: 1 },
        },
        { returnDocument: "after", sort: { createdAt: 1 } }
      );

      if (!claimed || !claimed.value) break;

      const email = claimed.value;

      try {
        const templateFn = email.template === "booking_completion" ? bookingCompletionTemplate : bookingConfirmationTemplate;
        const { subject, html } = templateFn(email.metadata);
        await transporter.sendMail({
          from: `"RentGear" <${process.env.SMTP_USER}>`,
          to: email.recipientEmail,
          subject,
          html,
        });

        const updateResult = await db.collection(COLLECTIONS.EMAIL_OUTBOX).updateOne(
          { _id: email._id, workerId: email.workerId },
          { $set: { status: "sent", sentAt: new Date(), updatedAt: new Date() } }
        );

        if (updateResult.modifiedCount === 0) {
          console.warn("[EMAIL] Lost ownership while marking sent; skipping.");
        } else {
          processed += 1;
        }
      } catch (sendErr) {
        const failed = email.attempts >= 3;
        const updateResult = await db.collection(COLLECTIONS.EMAIL_OUTBOX).updateOne(
          { _id: email._id, workerId: email.workerId },
          {
            $set: {
              status: failed ? "failed" : "pending",
              lastError: sendErr.message,
              lastAttemptAt: new Date(),
              updatedAt: new Date(),
            },
          }
        );

        if (updateResult.modifiedCount === 0) {
          console.warn("[EMAIL] Lost ownership while updating failure state; skipping.");
        }
      }
    }

    return { processed };
  } catch (err) {
    console.error("[EMAIL] Processor error:", err.message);
    throw err;
  } finally {
    clearInterval(heartbeat);
    try {
      await releaseJobLock(EMAIL_LOCK, owner);
    } catch (releaseErr) {
      console.error("[EMAIL] Failed to release email lock:", releaseErr.message);
    }
  }
}

export async function queueCompletionEmails(db, booking, session) {
  const txnOpts = session ? { session } : {};

  const equipment = await db.collection(COLLECTIONS.EQUIPMENT).findOne({ _id: booking.equipmentId }, txnOpts);
  const renterProfile = await db.collection(COLLECTIONS.PROFILES).findOne({ betterAuthUserId: booking.userId }, txnOpts);
  const ownerProfile = await db.collection(COLLECTIONS.PROFILES).findOne({ _id: booking.ownerId }, txnOpts);

  if (!renterProfile || !renterProfile.email) {
    const err = new Error(`Missing renter profile for booking ${booking._id}`);
    err.code = "MISSING_RENTER_PROFILE";
    throw err;
  }

  if (!ownerProfile || !ownerProfile.email) {
    const err = new Error(`Missing owner profile for booking ${booking._id}`);
    err.code = "MISSING_OWNER_PROFILE";
    throw err;
  }

  const now = new Date();

  const emailsToQueue = [
    {
      bookingId: booking._id,
      recipientType: "renter_completion",
      recipientEmail: renterProfile.email,
      recipientName: renterProfile.name,
      template: "booking_completion",
      status: "pending",
      attempts: 0,
      metadata: {
        recipientName: renterProfile.name,
        equipmentName: equipment?.name || "Equipment",
        startDate: booking.startDate,
        endDate: booking.endDate,
        quantity: booking.quantity,
        totalPrice: booking.totalPrice,
        role: "renter",
      },
      createdAt: now,
    },
    {
      bookingId: booking._id,
      recipientType: "owner_completion",
      recipientEmail: ownerProfile.email,
      recipientName: ownerProfile.name,
      template: "booking_completion",
      status: "pending",
      attempts: 0,
      metadata: {
        recipientName: ownerProfile.name,
        equipmentName: equipment?.name || "Equipment",
        startDate: booking.startDate,
        endDate: booking.endDate,
        quantity: booking.quantity,
        totalPrice: booking.totalPrice,
        role: "owner",
      },
      createdAt: now,
    },
  ];

  for (const email of emailsToQueue) {
    await db.collection(COLLECTIONS.EMAIL_OUTBOX).updateOne(
      { bookingId: email.bookingId, recipientType: email.recipientType },
      { $setOnInsert: email },
      { upsert: true, ...txnOpts }
    );
  }
}

let emailScheduled = false;

export function startEmailProcessor() {
  const transporter = createTransporter();

  if (!transporter) {
    console.log("[EMAIL] SMTP not configured. Email notifications disabled.");
    return;
  }

  if (emailScheduled) {
    console.log("[EMAIL] Email processor already scheduled; skipping duplicate registration.");
    return;
  }
  emailScheduled = true;

  cron.schedule("*/5 * * * *", async () => {
    try {
      await processPendingEmails();
    } catch (err) {
      console.error("[EMAIL] Processor error:", err.message);
    }
  });

  console.log("[EMAIL] Email processor scheduled (every 5 minutes).");
}
