// FR-18 — สรุปการตรวจ HbA1c รายผู้ป่วยต่อปีงบประมาณ แล้วเขียนทับลงตาราง hba1c_visit_summaries
// ผล HbA1c อ่านผ่าน REST API เดียวกับหน้าประวัติ (server บันทึก audit log — NFR-06) แล้วเขียนผลผ่าน
// PUT /api/patients/:id/hba1c-summary (server/ — Express + MySQL)

import type {GenerativeModel} from "firebase/ai";

import {createModel} from "../ai/client";
import {GEMINI_MODEL_NAME} from "../ai/config";
import {apiFetch} from "../api";
import {historySource} from "../history/historyApi";
import {buildHba1cPrompt, computeVisitStats, fiscalYearOf, type VisitStats} from "./hba1cStats";

const HBA1C = "HbA1c";

const SYSTEM_INSTRUCTION =
  "คุณเป็นผู้ช่วยสรุปสถิติการตรวจ HbA1c ของผู้ป่วยหนึ่งรายในคลินิก เขียนภาษาไทยสั้นๆ 1-3 ประโยค " +
  "จากตัวเลขที่ได้รับเท่านั้น ห้ามคำนวณใหม่ ห้ามเดาข้อมูลเพิ่ม และห้ามให้คำแนะนำทางการแพทย์ " +
  "ถ้าตรวจ 0 ครั้ง ให้บอกว่าไม่มีผลตรวจในปีงบนี้ ถ้าตรวจ 1 ครั้ง ให้บอกว่ายังไม่มีข้อมูลพอประเมินความสม่ำเสมอ";

export interface Hba1cSummary extends VisitStats {
  fiscalYear: number;
  /** null เมื่อ AI ล้มเหลว — ตัวเลขยังถูกบันทึก */
  summaryText: string | null;
}

let model: GenerativeModel | null = null;

async function writeSummaryText(stats: VisitStats, fiscalYearBe: number): Promise<string | null> {
  try {
    model ??= createModel(SYSTEM_INSTRUCTION);
    const result = await model.generateContent(buildHba1cPrompt(stats, fiscalYearBe));
    return result.response.text().trim() || null;
  } catch {
    return null;
  }
}

export async function summarizeHba1c(patientId: string, today = new Date()): Promise<Hba1cSummary> {
  const fiscalYear = fiscalYearOf(today);

  // ขั้นที่ 1 — วันที่ตรวจ HbA1c (server กรองข้อมูลจำลอง/ชนิดผลตรวจมาตรฐาน; กรองช่วงปีงบในโค้ด)
  const {labResults} = await historySource.getLabResults({patientId});
  const testDates = labResults.filter((r) => r.testType === HBA1C).map((r) => new Date(r.testedAt));

  // ขั้นที่ 2 — จำนวน visit และระยะห่าง
  const stats = computeVisitStats(testDates, fiscalYear);

  // ขั้นที่ 3 — AI เขียนสรุป แล้วเขียนทับผลเดิมของผู้ป่วย/ปีงบเดียวกัน
  const summaryText = await writeSummaryText(stats, fiscalYear.year);
  await apiFetch<void>(`/api/patients/${encodeURIComponent(patientId)}/hba1c-summary`, {
    method: "PUT",
    body: {fiscalYear: fiscalYear.year, ...stats, summaryText, aiModel: GEMINI_MODEL_NAME},
  });
  return {fiscalYear: fiscalYear.year, ...stats, summaryText};
}
