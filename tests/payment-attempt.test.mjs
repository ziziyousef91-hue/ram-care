import test from "node:test";
import assert from "node:assert/strict";
import { getOrCreatePaymentAttempt } from "../public/payment-attempt.js";

test("payment retry reuses the same id for an unchanged submission", () => {
  let generated = 0;
  const createId = () => "pay_test_" + (++generated);
  const first = getOrCreatePaymentAttempt(null, '{"amount":75,"patient":"test"}', createId);
  const retry = getOrCreatePaymentAttempt(first, '{"amount":75,"patient":"test"}', createId);
  assert.strictEqual(retry, first);
  assert.equal(retry.id, "pay_test_1");
  assert.equal(generated, 1, "retry must not mint a second payment ID");
});

test("editing a payment starts a new idempotency attempt", () => {
  let generated = 0;
  const createId = () => "pay_test_" + (++generated);
  const first = getOrCreatePaymentAttempt(null, "amount=75", createId);
  const edited = getOrCreatePaymentAttempt(first, "amount=100", createId);
  assert.notEqual(edited.id, first.id);
  assert.equal(edited.id, "pay_test_2");
  assert.equal(generated, 2);
});

test("clearing a successful attempt allows a later identical payment to receive a new ID", () => {
  let generated = 0;
  const createId = () => "pay_test_" + (++generated);
  const first = getOrCreatePaymentAttempt(null, "same-details", createId);
  const later = getOrCreatePaymentAttempt(null, "same-details", createId);
  assert.notEqual(later.id, first.id);
  assert.equal(later.id, "pay_test_2");
});
