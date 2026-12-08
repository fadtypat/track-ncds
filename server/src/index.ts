import {createApp} from "./app.js";
import {firebaseTokenVerifier} from "./auth.js";
import {createPool} from "./db.js";
import {createRepository} from "./repository.js";

const port = Number(process.env.PORT ?? 3001);
const app = createApp({
  repo: createRepository(createPool()),
  verify: firebaseTokenVerifier(process.env.FIREBASE_PROJECT_ID ?? "track-ncds"),
});

// bind เฉพาะ localhost — ยังเป็นข้อมูลจำลองและยังไม่มี TLS/การป้องกันระดับ production
app.listen(port, "127.0.0.1", () => console.log(`track-ncds API listening on http://127.0.0.1:${port}`));
