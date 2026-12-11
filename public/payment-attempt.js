// Small pure helper so payment retry behavior can be tested without Firebase or browser APIs.
export function getOrCreatePaymentAttempt(previousAttempt, signature, createId) {
  if (typeof signature !== "string" || !signature) {
    throw new TypeError("A non-empty payment request signature is required.");
  }
  if (
    previousAttempt &&
    previousAttempt.signature === signature &&
    typeof previousAttempt.id === "string" &&
    previousAttempt.id.trim()
  ) {
    return previousAttempt;
  }
  if (typeof createId !== "function") {
    throw new TypeError("A payment ID factory is required.");
  }
  const id = createId();
  if (typeof id !== "string" || !id.trim()) {
    throw new TypeError("The payment ID factory must return a non-empty string.");
  }
  return { signature, id };
}
