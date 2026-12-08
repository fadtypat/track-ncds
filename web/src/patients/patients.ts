// Operation 0 — ค้นหา/แสดงรายชื่อผู้ป่วย (FR-05, FR-06)
// ตั้งแต่ 2026-09-25 ทุกบทบาท (แพทย์/พยาบาล/admin) เห็นผู้ป่วยทุกราย ไม่ใช้ PatientAssignment แล้ว (ดู ACL.md)
// ข้อมูลอยู่ใน MySQL เข้าถึงผ่าน server/ (REST API) — server กรองเฉพาะ data_source = "ข้อมูลจำลอง" (NFR-01)
// และตรวจสิทธิ์/อีเมลยืนยัน/บัญชีใช้งานได้ซ้ำฝั่งเซิร์ฟเวอร์

import {ApiError, apiFetch} from "../api";

export const MOCK_DATA_SOURCE = "ข้อมูลจำลอง";

export interface Patient {
  patientId: string;
  hn: string;
  fullName: string;
}

// HN ต้องเป็นตัวเลขล้วน 7 หลัก — ตรวจหลังกดค้นหาเท่านั้น ไม่ตรวจระหว่างพิมพ์ (FR-06)
const HN_PATTERN = /^\d{7}$/;

export function isValidHn(input: string): boolean {
  return HN_PATTERN.test(input);
}

export type HnSearchResult =
  | {status: "invalid-hn"}
  | {status: "not-found"}
  | {status: "found"; patients: Patient[]};

interface PatientDto extends Patient {
  dataSource?: string;
}

function toPatient(p: PatientDto): Patient {
  return {patientId: p.patientId, hn: p.hn, fullName: p.fullName};
}

export async function listPatients(): Promise<Patient[]> {
  const {patients} = await apiFetch<{patients: PatientDto[]}>("/api/patients");
  return patients.map(toPatient).sort((a, b) => a.fullName.localeCompare(b.fullName, "th"));
}

// ใช้แสดงหัวหน้าจอประวัติผู้ป่วย (Phase 3) — คืน null เมื่อไม่พบ หรือพบแต่ไม่ใช่ dataSource จำลอง (NFR-01)
export async function getPatientById(patientId: string): Promise<Patient | null> {
  try {
    const {patient} = await apiFetch<{patient: PatientDto}>(`/api/patients/${encodeURIComponent(patientId)}`);
    return toPatient(patient);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export async function searchPatientByHn(input: string): Promise<HnSearchResult> {
  const hn = input.trim();
  if (!isValidHn(hn)) return {status: "invalid-hn"};
  const {patients} = await apiFetch<{patients: PatientDto[]}>(`/api/patients/search?hn=${encodeURIComponent(hn)}`);
  if (patients.length === 0) return {status: "not-found"};
  return {status: "found", patients: patients.map(toPatient)};
}
