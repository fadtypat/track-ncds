import mysql from "mysql2/promise";

// timezone "Z": DATETIME ทุกคอลัมน์เก็บเป็น UTC เสมอ ไม่พึ่ง timezone ของเครื่องที่รัน
export function createPool(env: NodeJS.ProcessEnv = process.env): mysql.Pool {
  return mysql.createPool({
    host: env.DB_HOST ?? "127.0.0.1",
    port: Number(env.DB_PORT ?? 3306),
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME ?? "track_ncds",
    charset: "utf8mb4",
    timezone: "Z",
    connectionLimit: 10,
  });
}

export type Pool = mysql.Pool;
