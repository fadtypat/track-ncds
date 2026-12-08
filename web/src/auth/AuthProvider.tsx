import {onAuthStateChanged, reload, signOut, type User} from "firebase/auth";
import {createContext, useCallback, useContext, useEffect, useState, type ReactNode} from "react";

import {ApiError, apiFetch} from "../api";
import {auth} from "../firebase";

// สถานะบัญชีตาม State Diagram ใน detailed-design/user-authentication-email-password.md
export type AccountState =
  | {status: "loading"}
  | {status: "signed-out"}
  | {status: "unverified"; user: User}
  | {status: "pending-approval"; user: User}
  | {status: "active"; user: User; displayName: string; role: string};

const ALLOWED_ROLES = ["แพทย์", "พยาบาล", "admin"];

interface AuthContextValue {
  state: AccountState;
  refresh(): Promise<void>;
  logout(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

async function resolveState(user: User | null): Promise<AccountState> {
  if (!user) return {status: "signed-out"};
  // FR-09 — ยังไม่ยืนยันอีเมลห้ามใช้ฟีเจอร์อื่น (ฝั่งเซิร์ฟเวอร์ตรวจ email_verified ซ้ำด้วย)
  if (!user.emailVerified) return {status: "unverified", user};

  // role/isActive อยู่ในตาราง users (MySQL) เท่านั้น ไม่มีใน token (decision area 18)
  let data: {displayName?: string; role?: string | null; isActive?: boolean};
  try {
    data = await apiFetch<typeof data>("/api/me");
  } catch (error) {
    // ยังไม่มีแถวใน users = ยังไม่ผ่านการอนุมัติ; ข้อผิดพลาดอื่นให้ผู้เรียก (apply) ตัดสินแบบ fail-closed
    if (error instanceof ApiError && error.status === 404) return {status: "pending-approval", user};
    throw error;
  }
  if (data.isActive !== true || !data.role || !ALLOWED_ROLES.includes(data.role)) {
    return {status: "pending-approval", user};
  }
  return {status: "active", user, displayName: String(data.displayName ?? user.email), role: data.role};
}

export function AuthProvider({children}: {children: ReactNode}) {
  const [state, setState] = useState<AccountState>({status: "loading"});

  const apply = useCallback(async (user: User | null) => {
    try {
      setState(await resolveState(user));
    } catch {
      // อ่าน users/{uid} ไม่ได้ ถือว่ายังไม่ผ่านการอนุมัติ (fail-closed)
      setState(user ? {status: "pending-approval", user} : {status: "signed-out"});
    }
  }, []);

  useEffect(() => onAuthStateChanged(auth, (user) => void apply(user)), [apply]);

  const refresh = useCallback(async () => {
    const user = auth.currentUser;
    if (user) {
      await reload(user);
      // บังคับออก ID token ใหม่ให้ email_verified ใน token ตรงกับสถานะล่าสุด
      await user.getIdToken(true);
    }
    await apply(auth.currentUser);
  }, [apply]);

  const logout = useCallback(() => signOut(auth), []);

  return <AuthContext.Provider value={{state, refresh, logout}}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
