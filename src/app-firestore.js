import express from "express";
import admin from "firebase-admin";
import cors from "cors";
import "dotenv/config";

const app = express();
app.use(cors());
app.use(express.json());

// --- Firebase Admin 초기화(ENV에서 불러오기) ---
const projectId = process.env.FIREBASE_PROJECT_ID;
const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n"); // \n 복원

if (!projectId || !clientEmail || !privateKey) {
  console.error(
    "❌ FIREBASE_* 환경변수 누락(FIREBASE_PROJECT_ID/CLIENT_EMAIL/PRIVATE_KEY)"
  );
  process.exit(1);
}

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({ projectId, clientEmail, privateKey }),
  });
}

const db = admin.firestore();
const todosCol = db.collection("todos");

// --- 헬스체크/연결 확인 ---
app.get("/", (req, res) => res.send("OK"));
app.get("/api/ping", (req, res) => res.json({ pong: true }));

// --- Firestore 연동 예시: /api/todos ---
app.get("/api/todos", async (_req, res) => {
  try {
    const snap = await todosCol.orderBy("createdAt", "desc").limit(100).get();
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    res.json(items);
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Internal Error" });
  }
});

app.post("/api/todos", async (req, res) => {
  try {
    const { title = "", completed = false } = req.body || {};
    if (!title.trim())
      return res.status(400).json({ message: "title is required" });

    const now = admin.firestore.FieldValue.serverTimestamp();
    const doc = await todosCol.add({
      title: String(title),
      completed: Boolean(completed),
      createdAt: now,
      updatedAt: now,
    });
    const snap = await doc.get();
    res.status(201).json({ id: doc.id, ...snap.data() });
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Internal Error" });
  }
});

app.patch("/api/todos/:id", async (req, res) => {
  try {
    const { title, completed } = req.body || {};
    const ref = todosCol.doc(req.params.id);
    const found = await ref.get();
    if (!found.exists) return res.status(404).json({ message: "Not Found" });

    const patch = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
    if (title !== undefined) patch.title = String(title);
    if (completed !== undefined) patch.completed = Boolean(completed);

    await ref.update(patch);
    const updated = await ref.get();
    res.json({ id: updated.id, ...updated.data() });
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Internal Error" });
  }
});

app.delete("/api/todos/:id", async (req, res) => {
  try {
    const ref = todosCol.doc(req.params.id);
    const found = await ref.get();
    if (!found.exists) return res.status(404).json({ message: "Not Found" });
    await ref.delete();
    res.status(204).send();
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Internal Error" });
  }
});

// --- Render가 주는 포트 사용 ---
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`✅ listening on ${PORT}`));
