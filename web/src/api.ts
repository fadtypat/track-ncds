// ตัวเรียก REST API (server/ — Express + MySQL) พร้อมแนบ Firebase ID token ทุกครั้ง
// ค่าเริ่มต้นเรียกผ่าน path สัมพัทธ์ /api ซึ่ง Vite dev server proxy ไปที่ server ในเครื่อง (vite.config.ts)

import {auth} from "./firebase";

const API_BASE = import.meta.env.VITE_API_BASE ?? "";

export class ApiError extends Error {
  readonly status: number;
  /** code จาก body ของ API เช่น "permission-denied", "not-found", "already-approved" */
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export async function apiFetch<T>(path: string, init: {method?: string; body?: unknown} = {}): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new ApiError(401, "unauthenticated");
  const token = await user.getIdToken();

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body !== undefined ? {"content-type": "application/json"} : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    // เชื่อมต่อ API ไม่ได้ (server ไม่ทำงาน/เครือข่ายล่ม)
    throw new ApiError(0, "network");
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {code?: unknown};
    throw new ApiError(response.status, typeof body.code === "string" ? body.code : "internal");
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}
