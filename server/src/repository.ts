// ชั้นเข้าถึง MySQL ทั้งหมด — SQL ทุกคำสั่งใช้ placeholder เสมอ ไม่ต่อสตริงจาก input
import type {Pool} from "./db.js";
import {MOCK_DATA_SOURCE} from "./historyTypes.js";
import type {RawLabResult, RawNcdDiagnosis} from "./patientHistory.js";

type Row = Record<string, unknown>;

export interface UserRow {
  uid: string;
  displayName: string;
  role: string | null;
  isActive: boolean;
}

export interface PatientRow {
  patientId: string;
  hn: string;
  fullName: string;
  dataSource: string;
}

export interface Hba1cSummaryInput {
  patientId: string;
  fiscalYear: number;
  visitCount: number;
  intervalsDays: number[];
  intervalMinDays: number | null;
  intervalAvgDays: number | null;
  intervalMaxDays: number | null;
  summaryText: string | null;
  aiModel: string | null;
}

function toUser(r: Row): UserRow {
  return {
    uid: String(r.uid),
    displayName: String(r.display_name),
    role: (r.role as string | null) ?? null,
    isActive: Number(r.is_active) === 1,
  };
}

function toPatient(r: Row): PatientRow {
  const fullName = [r.pname, r.fname].filter(Boolean).join("") + (r.lname ? ` ${r.lname}` : "");
  return {patientId: String(r.hn), hn: String(r.hn), fullName: fullName.trim(), dataSource: MOCK_DATA_SOURCE};
}

/**
 * รหัสรายการใน lab_items ของ HOSxP → ชนิดผลตรวจมาตรฐานของแอป พร้อมหน่วยที่ยอมรับ (เทียบแบบไม่สนตัวพิมพ์/ช่องว่าง)
 * หน่วยที่แสดงอ่านจาก lab_items.lab_items_unit — ถ้า HOSxP เปลี่ยนเป็นหน่วยอื่นจะข้ามรายการนั้น ไม่แสดงค่าผิดหน่วย
 */
const LAB_ITEMS: Record<number, {testType: RawLabResult["testType"]; units: string[]}> = {
  185: {testType: "HbA1c", units: ["%"]},
  1838: {testType: "eGFR", units: ["ml/min/1.73mm", "ml/min/1.73m2", "ml/min/1.73m²"]},
  1664: {testType: "LDL", units: ["mg/dl"]},
};

const normalizeUnit = (u: string) => u.replace(/\s+/g, "").toLowerCase();

export function createRepository(pool: Pool) {
  const repo = {
    async getUser(uid: string): Promise<UserRow | undefined> {
      const [rows] = await pool.query("SELECT * FROM users WHERE uid = ?", [uid]);
      const row = (rows as Row[])[0];
      return row ? toUser(row) : undefined;
    },

    /** ไม่เขียนทับบัญชีที่มีอยู่แล้ว (INSERT IGNORE) — คืน true เมื่อสร้างใหม่ */
    async createPendingUser(uid: string, displayName: string): Promise<boolean> {
      const [result] = await pool.query(
        "INSERT IGNORE INTO users (uid, display_name, role, is_active) VALUES (?, ?, NULL, 0)",
        [uid, displayName],
      );
      return (result as {affectedRows: number}).affectedRows === 1;
    },

    async listPendingUsers(): Promise<UserRow[]> {
      const [rows] = await pool.query("SELECT * FROM users WHERE is_active = 0 AND role IS NULL ORDER BY display_name");
      return (rows as Row[]).map(toUser);
    },

    /** อ่านแล้วล็อกแถวใน transaction เดียวกับการเขียน กันอนุมัติซ้ำจาก Admin สองคนพร้อมกัน */
    async approveUser(
      targetUid: string,
      role: string,
      decide: (target: UserRow | undefined) => string | null,
    ): Promise<string | null> {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const [rows] = await conn.query("SELECT * FROM users WHERE uid = ? FOR UPDATE", [targetUid]);
        const row = (rows as Row[])[0];
        const failure = decide(row ? toUser(row) : undefined);
        if (failure) {
          await conn.rollback();
          return failure;
        }
        await conn.query("UPDATE users SET role = ?, is_active = 1 WHERE uid = ?", [role, targetUid]);
        await conn.commit();
        return null;
      } catch (error) {
        await conn.rollback();
        throw error;
      } finally {
        conn.release();
      }
    },

    // ข้อมูลผู้ป่วยมาจากตาราง HOSxP ใน trackncd (patient_id = HN) — ทั้งฐานเป็นข้อมูลจำลอง (NFR-01)
    async listPatients(): Promise<PatientRow[]> {
      const [rows] = await pool.query("SELECT hn, pname, fname, lname FROM patient ORDER BY fname, lname, hn");
      return (rows as Row[]).map(toPatient);
    },

    async findPatientsByHn(hn: string): Promise<PatientRow[]> {
      const [rows] = await pool.query("SELECT hn, pname, fname, lname FROM patient WHERE hn = ?", [hn]);
      return (rows as Row[]).map(toPatient);
    },

    async getPatient(patientId: string): Promise<PatientRow | undefined> {
      const [rows] = await pool.query("SELECT hn, pname, fname, lname FROM patient WHERE hn = ? LIMIT 1", [patientId]);
      const row = (rows as Row[])[0];
      return row ? toPatient(row) : undefined;
    },

    /** โรคเรื้อรังที่ขึ้นทะเบียนคลินิก (clinic_member + clinic.icd10) — วันที่วินิจฉัย = วันที่ขึ้นทะเบียน */
    async queryNcdDiagnoses(patientId: string): Promise<RawNcdDiagnosis[]> {
      const [rows] = await pool.query(
        `SELECT m.clinicmember_id, m.regdate, c.icd10, c.name
           FROM clinic_member m JOIN clinic c ON c.clinic = m.clinic
          WHERE m.hn = ? AND m.regdate IS NOT NULL AND c.icd10 IS NOT NULL
          ORDER BY m.regdate DESC`,
        [patientId],
      );
      return (rows as Row[]).map((r) => ({
        id: String(r.clinicmember_id),
        icd10Code: String(r.icd10),
        diagnosedAt: r.regdate as Date,
        ...(r.name ? {note: String(r.name)} : {}),
        dataSource: MOCK_DATA_SOURCE,
      }));
    },

    /** HbA1c/eGFR/LDL จาก lab_order (เฉพาะค่าที่เป็นตัวเลข) และความดันโลหิตจาก opdscreen */
    async queryLabResults(patientId: string, range: {start?: Date; end?: Date}): Promise<RawLabResult[]> {
      const labParams: unknown[] = [patientId, ...Object.keys(LAB_ITEMS).map(Number)];
      let labSql = `SELECT o.lab_order_number, o.lab_items_code, o.lab_order_result, h.order_date, i.lab_items_unit
          FROM lab_head h JOIN lab_order o ON o.lab_order_number = h.lab_order_number
          JOIN lab_items i ON i.lab_items_code = o.lab_items_code
         WHERE h.hn = ? AND o.lab_items_code IN (${Object.keys(LAB_ITEMS).map(() => "?").join(",")})
           AND h.order_date IS NOT NULL`;
      let bpSql = "SELECT vn, vstdate, bps, bpd FROM opdscreen WHERE hn = ? AND vstdate IS NOT NULL AND bps > 0 AND bpd > 0";
      const bpParams: unknown[] = [patientId];
      if (range.start) {
        labSql += " AND h.order_date >= ?";
        labParams.push(range.start);
        bpSql += " AND vstdate >= ?";
        bpParams.push(range.start);
      }
      if (range.end) {
        labSql += " AND h.order_date <= ?";
        labParams.push(range.end);
        bpSql += " AND vstdate <= ?";
        bpParams.push(range.end);
      }
      const [labRows] = await pool.query(labSql, labParams);
      const [bpRows] = await pool.query(bpSql, bpParams);
      const results: RawLabResult[] = [];
      for (const r of labRows as Row[]) {
        const text = String(r.lab_order_result ?? "").trim();
        const value = Number(text);
        if (text === "" || !Number.isFinite(value)) continue;
        const item = LAB_ITEMS[Number(r.lab_items_code)];
        const unit = String(r.lab_items_unit ?? "").trim();
        if (!item || !item.units.includes(normalizeUnit(unit))) continue;
        results.push({
          id: `${r.lab_order_number}-${r.lab_items_code}`,
          testType: item.testType,
          value,
          unit,
          testedAt: r.order_date as Date,
          dataSource: MOCK_DATA_SOURCE,
        });
      }
      for (const r of bpRows as Row[]) {
        const testedAt = r.vstdate as Date;
        results.push(
          {id: `bp-${r.vn}-s`, testType: "ความดันโลหิตซิสโตลิก", value: Number(r.bps), unit: "mmHg", testedAt, dataSource: MOCK_DATA_SOURCE},
          {id: `bp-${r.vn}-d`, testType: "ความดันโลหิตไดแอสโตลิก", value: Number(r.bpd), unit: "mmHg", testedAt, dataSource: MOCK_DATA_SOURCE},
        );
      }
      return results.sort((x, y) => y.testedAt.getTime() - x.testedAt.getTime());
    },

    /** NFR-06 — ผู้เรียกต้องปฏิบัติเป็น fail-safe: โยน error เมื่อเขียนไม่สำเร็จ */
    async writeAuditLog(entry: {userId: string; patientId: string; isAdminAccess: boolean}): Promise<void> {
      await pool.query(
        "INSERT INTO audit_log_records (user_id, patient_id, action, is_admin_access) VALUES (?, ?, ?, ?)",
        [entry.userId, entry.patientId, "ดูข้อมูลผู้ป่วย", entry.isAdminAccess ? 1 : 0],
      );
    },

    async saveHba1cSummary(s: Hba1cSummaryInput): Promise<void> {
      await pool.query(
        `INSERT INTO hba1c_visit_summaries
           (patient_id, fiscal_year, visit_count, intervals_days, interval_min_days, interval_avg_days,
            interval_max_days, summary_text, ai_model)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE visit_count = VALUES(visit_count), intervals_days = VALUES(intervals_days),
           interval_min_days = VALUES(interval_min_days), interval_avg_days = VALUES(interval_avg_days),
           interval_max_days = VALUES(interval_max_days), summary_text = VALUES(summary_text),
           ai_model = VALUES(ai_model), created_at = CURRENT_TIMESTAMP(3)`,
        [
          s.patientId, s.fiscalYear, s.visitCount, JSON.stringify(s.intervalsDays),
          s.intervalMinDays, s.intervalAvgDays, s.intervalMaxDays, s.summaryText, s.aiModel,
        ],
      );
    },
  };
  return repo;
}

export type Repository = ReturnType<typeof createRepository>;
