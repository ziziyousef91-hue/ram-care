function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    },
  });
}

const SYNTHETIC_APPOINTMENTS = Object.freeze([
  Object.freeze({
    appointmentId: "SYNTH-APT-001",
    patientLabel: "Synthetic patient A",
    date: "2030-01-15",
    time: "09:00",
    status: "synthetic",
    dataSource: "synthetic-only",
  }),
  Object.freeze({
    appointmentId: "SYNTH-APT-002",
    patientLabel: "Synthetic patient B",
    date: "2030-01-15",
    time: "10:30",
    status: "synthetic",
    dataSource: "synthetic-only",
  }),
]);

/**
 * Returns hard-coded fictional fixtures to validate route handling and response
 * shape. It never reads, writes, or returns Firebase/Firestore/clinic records.
 */
export async function onRequest(context) {
  if (context.request.method !== "GET") {
    return json(
      { error: "method_not_allowed", allowedMethods: ["GET"], prototypeOnly: true },
      405,
      { allow: "GET" },
    );
  }

  return json({
    mode: "prototype-only",
    productionReady: false,
    dataSource: "synthetic-only",
    appointments: SYNTHETIC_APPOINTMENTS,
  });
}
