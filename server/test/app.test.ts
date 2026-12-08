import type {AddressInfo} from "node:net";

import {afterAll, beforeAll, describe, expect, it} from "vitest";

import {createApp} from "../src/app.js";
import type {Repository, UserRow} from "../src/repository.js";

const MOCK = "ข้อมูลจำลอง";

const users: Record<string, UserRow> = {
  doctor: {uid: "doctor", displayName: "d", role: "แพทย์", isActive: true},
  admin: {uid: "admin", displayName: "a", role: "admin", isActive: true},
  pending: {uid: "pending", displayName: "p", role: null, isActive: false},
  target: {uid: "target", displayName: "t", role: null, isActive: false},
};
const audit: unknown[] = [];
let auditFails = false;

const repo = {
  getUser: async (uid: string) => users[uid],
  createPendingUser: async () => true,
  listPendingUsers: async () => [users.pending, users.target],
  approveUser: async (uid: string, role: string, decide: (t: UserRow | undefined) => string | null) => {
    const failure = decide(users[uid]);
    if (!failure) users[uid] = {...users[uid], role, isActive: true};
    return failure;
  },
  listPatients: async () => [{patientId: "p1", hn: "9900001", fullName: "ทดสอบ", dataSource: MOCK}],
  findPatientsByHn: async () => [],
  getPatient: async (id: string) => (id === "p1" ? {patientId: "p1", hn: "9900001", fullName: "ทดสอบ", dataSource: MOCK}
    : id === "real" ? {patientId: "real", hn: "1234567", fullName: "x", dataSource: "HOSxP"} : undefined),
  queryNcdDiagnoses: async () => [
    {id: "1", icd10Code: "E11.9", diagnosedAt: new Date("2026-01-01T00:00:00Z"), dataSource: MOCK},
    {id: "2", icd10Code: "K21.9", diagnosedAt: new Date("2026-02-01T00:00:00Z"), dataSource: MOCK},
  ],
  queryLabResults: async () => [],
  writeAuditLog: async (e: unknown) => {
    if (auditFails) throw new Error("db down");
    audit.push(e);
  },
} as unknown as Repository;

// token = uid, ขึ้นต้น "unverified-" = อีเมลยังไม่ยืนยัน
const verify = async (token: string) => {
  if (token === "bad") throw new Error("invalid");
  const unverified = token.startsWith("unverified-");
  return {uid: unverified ? token.slice(11) : token, emailVerified: !unverified};
};

let base = "";
let close: () => void;

beforeAll(async () => {
  const server = createApp({repo, verify, logError: () => undefined}).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
afterAll(() => close());

const call = (path: string, token?: string, init: RequestInit = {}) =>
  fetch(base + path, {
    ...init,
    headers: {...(token ? {authorization: `Bearer ${token}`} : {}), "content-type": "application/json"},
  });

describe("การยืนยันตัวตนและสิทธิ์", () => {
  it("ไม่มี/token ไม่ถูกต้อง → 401", async () => {
    expect((await call("/api/patients")).status).toBe(401);
    expect((await call("/api/patients", "bad")).status).toBe(401);
  });

  it("บัญชีรออนุมัติ / อีเมลยังไม่ยืนยัน / ไม่มีในฐาน → 403", async () => {
    expect((await call("/api/patients", "pending")).status).toBe(403);
    expect((await call("/api/patients", "unverified-doctor")).status).toBe(403);
    expect((await call("/api/patients", "ghost")).status).toBe(403);
  });

  it("แพทย์ที่อนุมัติแล้วดูรายชื่อผู้ป่วยได้ แต่เรียก endpoint ของ Admin ไม่ได้", async () => {
    const res = await call("/api/patients", "doctor");
    expect(res.status).toBe(200);
    expect((await res.json()).patients).toHaveLength(1);
    expect((await call("/api/admin/pending-users", "doctor")).status).toBe(403);
  });
});

describe("ค้นหา/ดูผู้ป่วย", () => {
  it("HN ไม่ใช่ตัวเลข 7 หลัก → 400", async () => {
    expect((await call("/api/patients/search?hn=12", "doctor")).status).toBe(400);
  });

  it("ผู้ป่วยที่ไม่ใช่ข้อมูลจำลองถูกปฏิเสธเหมือนไม่พบ (NFR-01)", async () => {
    expect((await call("/api/patients/real", "doctor")).status).toBe(404);
    expect((await call("/api/patients/real/diagnoses", "doctor")).status).toBe(404);
  });
});

describe("ประวัติวินิจฉัย + audit log (NFR-06)", () => {
  it("บันทึก audit log ก่อนคืนข้อมูล และกรองรหัสนอกขอบเขต", async () => {
    audit.length = 0;
    const res = await call("/api/patients/p1/diagnoses", "admin");
    expect(res.status).toBe(200);
    const {diagnoses} = await res.json();
    expect(diagnoses.map((d: {icd10Code: string}) => d.icd10Code)).toEqual(["E11.9"]);
    expect(audit).toEqual([{userId: "admin", patientId: "p1", isAdminAccess: true}]);
  });

  it("เขียน audit log ไม่สำเร็จ → 500 และไม่คืนข้อมูลผู้ป่วย (fail-safe)", async () => {
    auditFails = true;
    const res = await call("/api/patients/p1/diagnoses", "doctor");
    auditFails = false;
    expect(res.status).toBe(500);
    expect(await res.json()).not.toHaveProperty("diagnoses");
  });

  it("ช่วงวันที่ไม่ถูกต้อง → 400", async () => {
    expect((await call("/api/patients/p1/labs?dateStart=2026-02-01&dateEnd=2026-01-01", "doctor")).status).toBe(400);
  });
});

describe("อนุมัติบัญชี", () => {
  const approve = (uid: string, role: unknown, token = "admin") =>
    call("/api/admin/approve", token, {method: "POST", body: JSON.stringify({uid, role})});

  it("ปฏิเสธบทบาท admin / อนุมัติตนเอง / ไม่พบผู้ใช้", async () => {
    expect((await approve("target", "admin")).status).toBe(400);
    expect((await approve("admin", "แพทย์")).status).toBe(400);
    expect((await approve("ghost", "แพทย์")).status).toBe(404);
  });

  it("อนุมัติสำเร็จครั้งแรก ครั้งที่สองได้ 409", async () => {
    expect((await approve("target", "พยาบาล")).status).toBe(204);
    expect((await approve("target", "แพทย์")).status).toBe(409);
  });
});
