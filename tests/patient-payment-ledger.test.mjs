import test from "node:test";
import assert from "node:assert/strict";
import { appendPaymentIdempotently } from "../patient-payment-ledger.js";

const payment = {
  id: "pay_stable_001",
  amount: 25.5,
  date: "2026-12-09",
  method: "cash",
  reference: "receipt-1",
  note: "synthetic test"
};

test("adds a payment once and leaves the original finance record unchanged", () => {
  const source = {
    examFee: 100,
    medsCost: 20,
    payments: [{ id: "pay_old", amount: 10, date: "2026-12-08", method: "card" }]
  };
  const before = structuredClone(source);
  const result = appendPaymentIdempotently(source, payment);
  assert.equal(result.duplicate, false);
  assert.deepEqual(result.payments.map(item => item.id), ["pay_old", payment.id]);
  assert.equal(result.totalPaid, 35.5);
  assert.deepEqual(source, before);
});

test("retrying the exact same payment ID and contents is an idempotent no-op", () => {
  const source = { examFee: 100, medsCost: 0, payments: [{ ...payment }] };
  const result = appendPaymentIdempotently(source, { ...payment });
  assert.equal(result.duplicate, true);
  assert.equal(result.payments.length, 1);
  assert.equal(result.totalPaid, 25.5);
});

test("reusing a payment ID for different contents is a conflict", () => {
  const source = { payments: [{ ...payment }] };
  assert.throws(
    () => appendPaymentIdempotently(source, { ...payment, amount: 99 }),
    /Payment ID conflict/
  );
});

test("requires a stable payment ID before an idempotent write", () => {
  assert.throws(
    () => appendPaymentIdempotently({ payments: [] }, {
      amount: 1, date: "2026-12-09", method: "cash"
    }),
    /Payment ID is required/
  );
});

test("rejects malformed payments and overflowing totals", () => {
  assert.throws(
    () => appendPaymentIdempotently({ payments: [] }, { ...payment, amount: -1 }),
    /finite non-negative number/
  );
  assert.throws(
    () => appendPaymentIdempotently({
      payments: [{ id: "large", amount: Number.MAX_VALUE, date: "2026-12-09", method: "cash" }]
    }, { ...payment, amount: Number.MAX_VALUE }),
    /total payments must remain finite|total charges must remain finite/
  );
});
