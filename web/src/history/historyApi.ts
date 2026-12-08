// Operation 1 (getNcdDiagnoses) / Operation 2 (getLabResults) — api-spec.md
//
// เรียก REST API (server/ — Express + MySQL) ซึ่งตรวจสิทธิ์และบันทึก audit log แบบ fail-safe ก่อนอ่านข้อมูลเสมอ
// (NFR-06) แล้วกรองขอบเขต ICD-10/testType/ช่วงเวลา — ฝั่ง Client ตรวจช่วงเวลาซ้ำก่อนส่งเพื่อให้ได้ข้อความทันที

import {apiFetch} from "../api";
import {HistoryError, normalizeHistoryError} from "./historyErrors";
import {validateDateRange} from "./historyFilters";
import type {
  GetLabResultsRequest,
  GetLabResultsResponse,
  GetNcdDiagnosesRequest,
  GetNcdDiagnosesResponse,
} from "./historyTypes";

export interface HistorySource {
  getNcdDiagnoses(req: GetNcdDiagnosesRequest): Promise<GetNcdDiagnosesResponse>;
  getLabResults(req: GetLabResultsRequest): Promise<GetLabResultsResponse>;
}

export const historySource: HistorySource = {
  async getNcdDiagnoses({patientId}) {
    try {
      return await apiFetch<GetNcdDiagnosesResponse>(`/api/patients/${encodeURIComponent(patientId)}/diagnoses`);
    } catch (error) {
      throw normalizeHistoryError(error);
    }
  },

  async getLabResults({patientId, dateStart, dateEnd}) {
    // แปลงวันที่ล้วนเป็นเวลาต้นวัน/ท้ายวันตามเวลาท้องถิ่นของผู้ใช้ก่อนส่ง — server ตีความวันที่ล้วนเป็น UTC
    const range = validateDateRange(dateStart, dateEnd);
    if (!range.valid) throw new HistoryError("invalid-argument");
    const params = new URLSearchParams();
    if (range.start) params.set("dateStart", range.start.toISOString());
    if (range.end) params.set("dateEnd", range.end.toISOString());
    const query = params.size > 0 ? `?${params}` : "";
    try {
      return await apiFetch<GetLabResultsResponse>(`/api/patients/${encodeURIComponent(patientId)}/labs${query}`);
    } catch (error) {
      throw normalizeHistoryError(error);
    }
  },
};
