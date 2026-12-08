// REST API แทน callable Cloud Functions + การอ่าน/เขียน Firestore ตรงจาก Client (ใช้ MySQL เป็นฐานข้อมูล)
// สิทธิ์ทุก endpoint ตรวจที่นี่ฝั่งเซิร์ฟเวอร์ (NFR-02): Firebase ID token → email_verified → users.is_active/role
import express, {type NextFunction, type Request, type Response} from "express";

import {checkPatientAccess, type AccessCheckResult} from "./accessControl.js";
import {checkApproval} from "./approval.js";
import {requireAuth, type TokenVerifier} from "./auth.js";
import {MOCK_DATA_SOURCE} from "./historyTypes.js";
import {getLabResults, getNcdDiagnoses, type OperationResult} from "./patientHistory.js";
import type {Repository} from "./repository.js";

const HN_PATTERN = /^\d{7}$/;
const STATUS: Record<string, number> = {
  "permission-denied": 403,
  "not-found": 404,
  "invalid-argument": 400,
  internal: 500,
};

function sendResult<T>(res: Response, result: OperationResult<T>): void {
  if (result.ok) res.json(result.data);
  else res.status(STATUS[result.code] ?? 500).json({code: result.code, message: result.message});
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface AppDeps {
  repo: Repository;
  verify: TokenVerifier;
  logError?: (message: string, error: unknown) => void;
}

export function createApp({repo, verify, logError = (m, e) => console.error(m, e)}: AppDeps) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({limit: "2mb"}));

  const auth = requireAuth(verify);
  const forbidden = (res: Response) => res.status(403).json({code: "permission-denied", message: "ไม่มีสิทธิ์เข้าถึงข้อมูลนี้"});

  // ต้องผ่าน email_verified + is_active + role ที่อนุญาต (FR-09, NFR-02)
  async function accessOf(req: Request): Promise<AccessCheckResult> {
    const user = req.caller ? await repo.getUser(req.caller.uid) : undefined;
    return checkPatientAccess(req.caller, user && {isActive: user.isActive, role: user.role});
  }

  const requireActive = async (req: Request, res: Response, next: NextFunction) => {
    if (!(await accessOf(req)).ok) return forbidden(res);
    next();
  };

  const requireAdmin = async (req: Request, res: Response, next: NextFunction) => {
    const access = await accessOf(req);
    if (!access.ok || !access.isAdmin) return forbidden(res);
    next();
  };

  // ----- บัญชีผู้ใช้ -----

  // สมัครใหม่: Client สร้างบัญชี Firebase Auth แล้วเรียกที่นี่ด้วย token ของบัญชีนั้น (ยังไม่ต้องยืนยันอีเมล)
  // บัญชีใหม่ไม่มี role และ is_active=0 จนกว่า Admin จะอนุมัติ (FR-08) — role จาก body ไม่ถูกอ่านเลย
  app.post("/api/register", auth, async (req, res) => {
    const uid = req.caller!.uid;
    const created = await repo.createPendingUser(uid, req.caller!.email ?? uid);
    res.status(created ? 201 : 200).json({created});
  });

  app.get("/api/me", auth, async (req, res) => {
    const user = await repo.getUser(req.caller!.uid);
    if (!user) return res.status(404).json({code: "not-found", message: "ไม่พบบัญชีผู้ใช้"});
    res.json({displayName: user.displayName, role: user.role, isActive: user.isActive});
  });

  // ----- ผู้ป่วย (Operation 0) -----

  app.get("/api/patients", auth, requireActive, async (_req, res) => {
    res.json({patients: await repo.listPatients()});
  });

  app.get("/api/patients/search", auth, requireActive, async (req, res) => {
    const hn = typeof req.query.hn === "string" ? req.query.hn.trim() : "";
    if (!HN_PATTERN.test(hn)) return res.status(400).json({code: "invalid-argument", message: "HN ไม่ถูกต้อง"});
    res.json({patients: await repo.findPatientsByHn(hn)});
  });

  app.get("/api/patients/:id", auth, requireActive, async (req, res) => {
    const patient = await repo.getPatient(String(req.params.id));
    if (!patient || patient.dataSource !== MOCK_DATA_SOURCE) {
      return res.status(404).json({code: "not-found", message: "ไม่พบผู้ป่วยที่ระบุ"});
    }
    res.json({patient});
  });

  // ----- ประวัติวินิจฉัย/ผล lab (Operation 1/2) — audit log fail-safe ก่อนอ่านเสมอ (NFR-06) -----

  const historyDeps = {
    getCallerUser: async (uid: string) => {
      const user = await repo.getUser(uid);
      return user && {isActive: user.isActive, role: user.role};
    },
    getPatient: (id: string) => repo.getPatient(id),
    writeAuditLog: (entry: {userId: string; patientId: string; isAdminAccess: boolean}) => repo.writeAuditLog(entry),
    logError,
  };

  app.get("/api/patients/:id/diagnoses", auth, async (req, res) => {
    sendResult(res, await getNcdDiagnoses({patientId: req.params.id}, req.caller, {
      ...historyDeps,
      queryNcdDiagnoses: (id) => repo.queryNcdDiagnoses(id),
    }));
  });

  app.get("/api/patients/:id/labs", auth, async (req, res) => {
    const {dateStart, dateEnd} = req.query;
    sendResult(res, await getLabResults(
      {patientId: req.params.id, dateStart, dateEnd},
      req.caller,
      {...historyDeps, queryLabResults: (id, range) => repo.queryLabResults(id, range)},
    ));
  });

  // FR-18 — เขียนทับสรุป HbA1c ของผู้ป่วย/ปีงบเดียวกัน (ตัวเลขคำนวณที่ Client ส่วนข้อความจาก AI)
  app.put("/api/patients/:id/hba1c-summary", auth, requireActive, async (req, res) => {
    const patient = await repo.getPatient(String(req.params.id));
    if (!patient || patient.dataSource !== MOCK_DATA_SOURCE) {
      return res.status(404).json({code: "not-found", message: "ไม่พบผู้ป่วยที่ระบุ"});
    }
    const b: unknown = req.body;
    const intOrNull = (v: unknown) => (v === null ? null : Number.isInteger(v) ? (v as number) : undefined);
    if (
      !isRecord(b) || !Number.isInteger(b.fiscalYear) || !Number.isInteger(b.visitCount) ||
      !Array.isArray(b.intervalsDays) || !b.intervalsDays.every((n) => Number.isInteger(n)) ||
      intOrNull(b.intervalMinDays) === undefined || intOrNull(b.intervalMaxDays) === undefined ||
      !(b.intervalAvgDays === null || typeof b.intervalAvgDays === "number") ||
      !(b.summaryText === null || typeof b.summaryText === "string") ||
      !(b.aiModel === null || typeof b.aiModel === "string")
    ) {
      return res.status(400).json({code: "invalid-argument", message: "ข้อมูลไม่ถูกต้อง"});
    }
    await repo.saveHba1cSummary({
      patientId: patient.patientId,
      fiscalYear: b.fiscalYear as number,
      visitCount: b.visitCount as number,
      intervalsDays: b.intervalsDays as number[],
      intervalMinDays: b.intervalMinDays as number | null,
      intervalAvgDays: b.intervalAvgDays as number | null,
      intervalMaxDays: b.intervalMaxDays as number | null,
      summaryText: b.summaryText as string | null,
      aiModel: b.aiModel as string | null,
    });
    res.status(204).end();
  });

  // ----- Admin: อนุมัติบัญชี (Operation 10/11) -----

  app.get("/api/admin/pending-users", auth, requireAdmin, async (_req, res) => {
    const users = await repo.listPendingUsers();
    res.json({accounts: users.map((u) => ({uid: u.uid, displayName: u.displayName}))});
  });

  app.post("/api/admin/approve", auth, requireAdmin, async (req, res) => {
    const body: unknown = req.body;
    const targetUid = isRecord(body) && typeof body.uid === "string" ? body.uid : "";
    const role = isRecord(body) ? body.role : undefined;
    if (!targetUid) return res.status(400).json({code: "invalid-argument", message: "ข้อมูลไม่ถูกต้อง"});
    const callerUid = req.caller!.uid;
    // ตรวจกติกาที่ไม่ต้องใช้ข้อมูลในฐานก่อน เพื่อไม่ต้องเปิด transaction โดยไม่จำเป็น
    const early = checkApproval({role: null, isActive: false}, role, targetUid, callerUid);
    if (early === "self" || early === "invalid-role") return res.status(400).json({code: early});
    const failure = await repo.approveUser(targetUid, role as string, (target) =>
      checkApproval(target && {role: target.role, isActive: target.isActive}, role, targetUid, callerUid));
    if (failure) return res.status(failure === "not-found" ? 404 : 409).json({code: failure});
    res.status(204).end();
  });

  // Express 5 ส่ง error จาก async handler มาที่นี่ — ไม่รั่วรายละเอียดภายในให้ Client
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    logError("unhandled error", error);
    res.status(500).json({code: "internal", message: "ไม่สามารถดำเนินการได้ในขณะนี้ กรุณาลองใหม่อีกครั้ง"});
  });

  return app;
}
