import {getApps, initializeApp} from "firebase-admin/app";
import {getAuth} from "firebase-admin/auth";
import type {NextFunction, Request, Response} from "express";

import type {CallerAuth} from "./accessControl.js";

export type TokenVerifier = (idToken: string) => Promise<{uid: string; emailVerified: boolean; email?: string}>;

/** ตรวจ Firebase ID token ด้วย project ID เท่านั้น (ใช้ public key ของ Google ไม่ต้องมี service account) */
export function firebaseTokenVerifier(projectId: string): TokenVerifier {
  if (getApps().length === 0) initializeApp({projectId});
  return async (idToken) => {
    const decoded = await getAuth().verifyIdToken(idToken);
    return {uid: decoded.uid, emailVerified: decoded.email_verified === true, email: decoded.email};
  };
}

export interface Caller extends CallerAuth {
  email?: string;
}

declare module "express-serve-static-core" {
  interface Request {
    caller?: Caller;
  }
}

export function requireAuth(verify: TokenVerifier) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const match = /^Bearer (.+)$/.exec(req.header("authorization") ?? "");
    if (!match) {
      res.status(401).json({code: "unauthenticated", message: "กรุณาเข้าสู่ระบบ"});
      return;
    }
    try {
      req.caller = await verify(match[1]);
      next();
    } catch {
      res.status(401).json({code: "unauthenticated", message: "กรุณาเข้าสู่ระบบ"});
    }
  };
}
