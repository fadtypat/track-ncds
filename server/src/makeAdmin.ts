// สร้าง/ตั้งบัญชี Admin คนแรกในตาราง users (บัญชี Firebase Auth ต้องสมัครไว้แล้ว — UID ดูได้ที่ Firebase Console > Authentication)
// ใช้: npm run make-admin -- <uid> <อีเมล>
import {createPool} from "./db.js";

const [uid, email] = process.argv.slice(2);
if (!uid || !email) {
  console.error("usage: npm run make-admin -- <firebase-uid> <email>");
  process.exit(1);
}
const pool = createPool();
await pool.query(
  "INSERT INTO users (uid, display_name, role, is_active) VALUES (?, ?, 'admin', 1) " +
    "ON DUPLICATE KEY UPDATE role = 'admin', is_active = 1",
  [uid, email],
);
console.log(`ตั้ง ${email} (${uid}) เป็น admin แล้ว`);
await pool.end();
