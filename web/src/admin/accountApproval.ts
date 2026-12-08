// Operation 10 (listUserAccounts) และ 11 (approveUserAccount) — เรียก REST API (server/ — Express + MySQL)
// ที่ตรวจสิทธิ์ Admin ฝั่งเซิร์ฟเวอร์และตรวจสถานะล่าสุดใน transaction เดียวกับการเขียน
// ข้อจำกัดเทียบกับ api-spec: ยังไม่มี audit log ของการอนุมัติ และอ่านอีเมล/สถานะยืนยันอีเมลของผู้อื่นไม่ได้
// (ข้อมูลอยู่ใน Firebase Authentication) — รายการรออนุมัติจึงแสดงชื่อที่บันทึกตอนสมัคร (= อีเมล)

import {ApiError, apiFetch} from "../api";

// Operation 11 กำหนดได้เฉพาะแพทย์/พยาบาล — "admin" ต้องผ่าน Operation 12 เท่านั้น
export const APPROVABLE_ROLES = ["แพทย์", "พยาบาล"] as const;
export type ApprovableRole = (typeof APPROVABLE_ROLES)[number];

export interface PendingAccount {
  uid: string;
  displayName: string;
}

export type ApprovalFailure = "not-found" | "already-approved" | "invalid-role" | "self";

export class ApprovalError extends Error {
  readonly reason: ApprovalFailure;

  constructor(reason: ApprovalFailure) {
    super(reason);
    this.reason = reason;
  }
}

export const APPROVAL_MESSAGES: Record<ApprovalFailure, string> = {
  "not-found": "ไม่พบผู้ใช้งานนี้ในระบบ",
  "already-approved": "บัญชีนี้ได้รับการอนุมัติแล้ว หากต้องการเปลี่ยนบทบาทหรือระงับบัญชีให้ใช้หน้าจัดการผู้ใช้งาน",
  "invalid-role": "กรุณาเลือกบทบาทแพทย์หรือพยาบาล",
  self: "ไม่สามารถอนุมัติบัญชีของตนเองได้",
};

/** บัญชีรออนุมัติ = ไม่มี role และ isActive=false (FR-08) */
export function isPendingApproval(data: {role?: unknown; isActive?: unknown} | undefined): boolean {
  if (!data) return false;
  return data.isActive !== true && (data.role === undefined || data.role === null || data.role === "");
}

export function checkApproval(
  target: {role?: unknown; isActive?: unknown} | undefined,
  role: string,
  targetUid: string,
  callerUid: string,
): ApprovalFailure | null {
  if (targetUid === callerUid) return "self";
  if (!(APPROVABLE_ROLES as readonly string[]).includes(role)) return "invalid-role";
  if (!target) return "not-found";
  if (!isPendingApproval(target)) return "already-approved";
  return null;
}

// Operation 10 ตัวกรอง "เฉพาะที่รอการอนุมัติ"
export async function listPendingAccounts(): Promise<PendingAccount[]> {
  const {accounts} = await apiFetch<{accounts: PendingAccount[]}>("/api/admin/pending-users");
  return accounts;
}

const FAILURES: readonly string[] = ["not-found", "already-approved", "invalid-role", "self"];

// Operation 11 — server ตรวจสถานะล่าสุดใน transaction เดียวกับการเขียน กันอนุมัติซ้ำจาก Admin สองคนพร้อมกัน
export async function approveAccount(targetUid: string, role: string, callerUid: string): Promise<void> {
  // ตรวจกติกาที่ไม่ต้องพึ่งข้อมูลในฐานก่อน เพื่อให้ตอบทันทีโดยไม่เรียก API
  const early = checkApproval({isActive: false}, role, targetUid, callerUid);
  if (early === "self" || early === "invalid-role") throw new ApprovalError(early);
  try {
    await apiFetch<void>("/api/admin/approve", {method: "POST", body: {uid: targetUid, role}});
  } catch (error) {
    if (error instanceof ApiError && FAILURES.includes(error.code)) throw new ApprovalError(error.code as ApprovalFailure);
    throw error;
  }
}
