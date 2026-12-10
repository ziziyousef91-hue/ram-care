// Split patient records into least-privilege Firestore documents.
// Keep each document limited to the fields needed by its intended workflow.
const GROUPS = ["contacts", "admin", "medical", "treatment", "finance", "receptionNotes"];

function text(value, max = 10000) {
  return typeof value === "string" ? value.slice(0, max) : "";
}
function money(value) {
  const number = Number(value ?? 0);
  return Number.isFinite(number) && number >= 0 ? Math.round(number * 100) / 100 : 0;
}
function payments(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(p => p && typeof p === "object" && typeof p.id === "string"
      && Number.isFinite(Number(p.amount)) && Number(p.amount) > 0)
    .map(p => ({
      id: text(p.id, 160),
      amount: Math.round(Number(p.amount) * 100) / 100,
      date: text(p.date, 10),
      method: text(p.method, 80),
      reference: text(p.reference, 160),
      note: text(p.note, 500),
      createdAt: text(p.createdAt, 40),
      createdBy: text(p.createdBy, 160)
    }));
}

export function splitPatientRecord(patient) {
  if (!patient || typeof patient !== "object" || Array.isArray(patient)) {
    throw new TypeError("Patient record must be an object.");
  }
  const id = text(patient.id, 512).trim();
  if (!id || id.includes("/") || id === "." || id === ".." || /^__.*__$/.test(id)) {
    throw new TypeError("Patient record has an invalid document ID.");
  }
  const updatedAt = text(patient.updatedAt, 40) || new Date().toISOString();
  const documents = {
    contacts: {
      name: text(patient.name, 150).trim(),
      phone: text(patient.phone, 30).trim(),
      updatedAt
    },
    admin: {
      address: text(patient.address, 500),
      age: text(patient.age, 20),
      job: text(patient.job, 200),
      branch: text(patient.branch, 160),
      type: text(patient.type, 160),
      doctor: text(patient.doctor, 200),
      stage: text(patient.stage, 160),
      updatedAt
    },
    medical: {
      history: text(patient.history),
      diagnosis: text(patient.diagnosis, 5000),
      updatedAt
    },
    treatment: {
      treatmentPlan: text(patient.treatment),
      sessionsPlan: text(patient.sessionsPlan, 5000),
      updatedAt
    },
    finance: {
      examFee: money(patient.examFee),
      medsCost: money(patient.medsCost),
      payments: payments(patient.payments),
      updatedAt
    },
    receptionNotes: {
      receptionNotes: text(patient.receptionNotes, 5000),
      updatedAt
    }
  };
  return { id, documents };
}

export function composePatientRecord(id, parts = {}) {
  const safeId = text(id, 512);
  const contacts = parts.contacts && typeof parts.contacts === "object" ? parts.contacts : {};
  const admin = parts.admin && typeof parts.admin === "object" ? parts.admin : {};
  const medical = parts.medical && typeof parts.medical === "object" ? parts.medical : {};
  const treatment = parts.treatment && typeof parts.treatment === "object" ? parts.treatment : {};
  const finance = parts.finance && typeof parts.finance === "object" ? parts.finance : {};
  const reception = parts.receptionNotes && typeof parts.receptionNotes === "object" ? parts.receptionNotes : {};
  const timestamps = [contacts.updatedAt, admin.updatedAt, medical.updatedAt, treatment.updatedAt, finance.updatedAt, reception.updatedAt]
    .filter(value => typeof value === "string" && value.length);
  const latest = timestamps.sort().at(-1) || "";
  return {
    id: safeId,
    name: text(contacts.name, 150),
    phone: text(contacts.phone, 30),
    address: text(admin.address, 500),
    age: text(admin.age, 20),
    job: text(admin.job, 200),
    branch: text(admin.branch, 160),
    type: text(admin.type, 160),
    doctor: text(admin.doctor, 200),
    stage: text(admin.stage, 160),
    history: text(medical.history),
    diagnosis: text(medical.diagnosis, 5000),
    treatment: text(treatment.treatmentPlan),
    sessionsPlan: text(treatment.sessionsPlan, 5000),
    examFee: money(finance.examFee),
    medsCost: money(finance.medsCost),
    payments: payments(finance.payments),
    receptionNotes: text(reception.receptionNotes, 5000),
    updatedAt: latest
  };
}

export const PATIENT_DOCUMENT_GROUPS = Object.freeze([...GROUPS]);
