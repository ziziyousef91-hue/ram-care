import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from "@firebase/rules-unit-testing";
import { doc, setDoc, updateDoc, deleteDoc } from "firebase/firestore";

let testEnv;

after(async () => {
  await testEnv?.cleanup();
});

test("Firestore requires a server-owned slot lock for active booking states", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const rules = await readFile(new URL("../firestore.rules", import.meta.url), "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: "demo-ram-clinics-booking-slot-lock",
    firestore: { rules },
  });

  const branch = "الفرع الرئيسي";
  const date = "2032-03-11";
  const time = "16:00";
  const lockRef = db => doc(db, "ram_care_booking_slot_locks", branch, "dates", date, "times", time);
  const bookingRef = (db, id) => doc(db, "ram_care_bookings", id);
  const baseBooking = {
    name: "Synthetic Booking",
    phone: "01000000000",
    branch,
    visitType: "كشف جديد",
    date,
    time,
    status: "في انتظار تأكيد الريسبشن",
    arrived: false,
    updatedAt: "2032-03-10T08:00:00.000Z",
  };

  await testEnv.withSecurityRulesDisabled(async context => {
    const adminDb = context.firestore();
    await setDoc(doc(adminDb, "ram_care_users", "reception-test"), {
      role: "reception",
      active: true,
    });
    await setDoc(doc(adminDb, "ram_care_security_config", "staffCollectionsV1"), {
      contactsReady: true,
      bookingsReady: true,
      medicalReady: true,
      treatmentReady: true,
    });
    await setDoc(bookingRef(adminDb, "booking-A"), baseBooking);
    await setDoc(bookingRef(adminDb, "booking-B"), { ...baseBooking, name: "Synthetic Booking B" });
  });

  const staffDb = testEnv.authenticatedContext("reception-test", {
    email_verified: true,
  }).firestore();

  // A client cannot create the lock itself or bypass it by setting status to confirmed.
  await assertFails(setDoc(lockRef(staffDb), {
    bookingId: "booking-A",
    branch,
    date,
    time,
    active: true,
    updatedAt: "2032-03-10T08:00:00.000Z",
  }));
  await assertFails(updateDoc(bookingRef(staffDb, "booking-A"), {
    status: "مؤكد",
    updatedAt: "2032-03-10T08:01:00.000Z",
  }));
  await assertFails(setDoc(bookingRef(staffDb, "booking-C"), {
    ...baseBooking,
    status: "مؤكد",
  }));

  // Only the trusted server can create this exact branch/date/time reservation.
  await testEnv.withSecurityRulesDisabled(async context => {
    await setDoc(lockRef(context.firestore()), {
      bookingId: "booking-A",
      branch,
      date,
      time,
      active: true,
      updatedAt: "2032-03-10T08:02:00.000Z",
    });
  });

  await assertSucceeds(updateDoc(bookingRef(staffDb, "booking-A"), {
    status: "مؤكد",
    updatedAt: "2032-03-10T08:03:00.000Z",
  }));

  // A client cannot cancel or delete an active reservation without atomically
  // releasing the server-owned lock through the Worker endpoint.
  await assertFails(updateDoc(bookingRef(staffDb, "booking-A"), {
    status: "ملغي",
    arrived: false,
    updatedAt: "2032-03-10T08:04:00.000Z",
  }));
  await assertFails(deleteDoc(bookingRef(staffDb, "booking-A")));

  // A pending booking may be cancelled normally because it owns no slot.
  await assertSucceeds(updateDoc(bookingRef(staffDb, "booking-B"), {
    status: "ملغي",
    updatedAt: "2032-03-10T08:05:00.000Z",
  }));
});
