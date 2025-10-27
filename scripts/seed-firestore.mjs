import fs from "node:fs/promises";
import admin from "firebase-admin";
import "dotenv/config";

const projectId = process.env.FIREBASE_PROJECT_ID;
const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");

if (!projectId || !clientEmail || !privateKey) {
  console.error("ENV(FIREBASE_*) 설정이 비었습니다.");
  process.exit(1);
}

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({ projectId, clientEmail, privateKey }),
  });
}
const db = admin.firestore();

const FILE_PATH = process.argv[2] ?? "seed-todos.json"; // 경로 인자로도 받을 수 있게
const COLLECTION = "todos";
const CHUNK = 400; // Firestore 배치 한도 500, 여유분 고려

async function main() {
  const buf = await fs.readFile(FILE_PATH, "utf8");
  /** @type {Array<Record<string, any>>} */
  const items = JSON.parse(buf);

  // 데이터 정규화(필요 시): createdAt/updatedAt 자동 추가
  const now = admin.firestore.FieldValue.serverTimestamp();
  const docs = items.map((it) => ({
    title: String(it.title ?? ""),
    completed: Boolean(it.completed ?? false),
    userId: it.userId ?? null, // 있으면 유지
    createdAt: now,
    updatedAt: now,
  }));

  // 배치로 쪼개서 업로드
  for (let i = 0; i < docs.length; i += CHUNK) {
    const slice = docs.slice(i, i + CHUNK);
    const batch = db.batch();
    for (const d of slice) {
      const ref = db.collection(COLLECTION).doc(); // it.id가 있으면 .doc(it.id)
      batch.set(ref, d);
    }
    await batch.commit();
    console.log(
      `Inserted ${Math.min(i + CHUNK, docs.length)} / ${docs.length}`
    );
  }
  console.log("Seed complete.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
