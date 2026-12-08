// Operation 11 — กติกาอนุมัติบัญชี (ตรงกับ web/src/admin/accountApproval.ts) ตรวจซ้ำฝั่งเซิร์ฟเวอร์เสมอ
export const APPROVABLE_ROLES = ["แพทย์", "พยาบาล"] as const;

export type ApprovalFailure = "not-found" | "already-approved" | "invalid-role" | "self";

export function checkApproval(
  target: {role: string | null; isActive: boolean} | undefined,
  role: unknown,
  targetUid: string,
  callerUid: string,
): ApprovalFailure | null {
  if (targetUid === callerUid) return "self";
  if (typeof role !== "string" || !(APPROVABLE_ROLES as readonly string[]).includes(role)) return "invalid-role";
  if (!target) return "not-found";
  // รออนุมัติ = ไม่มี role และ isActive=false (FR-08)
  if (target.isActive || target.role) return "already-approved";
  return null;
}
