import express from "express";
import cors from "cors";
import mysql from "mysql2/promise";
import fs from "fs";
import "dotenv/config";

const app = express();
const PORT = process.env.PORT || 4000;

// ===== DB Pool (Aiven/일반 MySQL 둘 다 커버) =====
function createPool() {
  const base = {
    host: process.env.MYSQL_HOST || "127.0.0.1",
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || "root",
    password: process.env.MYSQL_PASSWORD || "",
    database: process.env.MYSQL_DB || "defaultdb",
    waitForConnections: true,
    connectionLimit: 5,
    namedPlaceholders: true,
  };

  // Aiven 등 SSL 필요 시 MYSQL_CA_PATH 지정
  if (process.env.MYSQL_CA_PATH && fs.existsSync(process.env.MYSQL_CA_PATH)) {
    base.ssl = { ca: fs.readFileSync(process.env.MYSQL_CA_PATH, "utf8") };
  }
  return mysql.createPool(base);
}

const pool = createPool();

// ===== 미들웨어 =====
app.use(
  cors({
    origin: process.env.CORS_ORIGIN?.split(",") || "*", // 필요 시 도메인 고정
    credentials: true,
  })
);
app.use(express.json());

// ===== 부트스트랩: 테이블 보장 =====
async function ensureTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS todos_task (
      id INT PRIMARY KEY,
      title VARCHAR(255) NOT NULL,
      completed TINYINT(1) NOT NULL DEFAULT 0,
      createdAt DATETIME NOT NULL,
      KEY idx_completed_createdAt (completed, createdAt),
      KEY idx_createdAt (createdAt)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);
}

// ===== 유틸 =====
const isoToMysqlDatetime = (iso) => {
  const d = new Date(iso ?? Date.now());
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(
    d.getUTCDate()
  )} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
};

// ===== Routes =====

// 헬스체크
app.get("/healthz", (_, res) =>
  res.json({ ok: true, now: new Date().toISOString() })
);

// 목록 조회(페이징/필터 옵션)
app.get("/api/todos", async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(
      100,
      Math.max(1, Number(req.query.pageSize || 20))
    );
    const completed = req.query.completed; // "true" | "false" | undefined
    const q = req.query.q?.trim();

    const where = [];
    const params = {};
    if (completed === "true") {
      where.push("completed = 1");
    }
    if (completed === "false") {
      where.push("completed = 0");
    }
    if (q) {
      where.push("title LIKE :q");
      params.q = `%${q}%`;
    }

    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const [[{ total }]] = await pool.query(
      `SELECT COUNT(*) AS total FROM todos_task ${whereSql}`,
      params
    );

    const rows = await pool
      .query(
        `SELECT id, title, completed, createdAt
       FROM todos_task
       ${whereSql}
       ORDER BY createdAt DESC
       LIMIT :limit OFFSET :offset`,
        { ...params, limit: pageSize, offset: (page - 1) * pageSize }
      )
      .then(([r]) => r);

    res.json({ data: rows, page, pageSize, total });
  } catch (e) {
    next(e);
  }
});

// 단건 조회
app.get("/api/todos/:id", async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const [rows] = await pool.query(
      "SELECT id, title, completed, createdAt FROM todos_task WHERE id = :id",
      { id }
    );
    if (!rows.length) return res.status(404).json({ message: "Not found" });
    res.json(rows[0]);
  } catch (e) {
    next(e);
  }
});

// 생성
app.post("/api/todos", async (req, res, next) => {
  try {
    const { id, title, completed = false, createdAt } = req.body || {};
    if (id == null || !title)
      return res.status(400).json({ message: "id, title 필수" });

    await pool.query(
      `INSERT INTO todos_task (id, title, completed, createdAt)
       VALUES (:id, :title, :completed, :createdAt)
       ON DUPLICATE KEY UPDATE
         title = VALUES(title),
         completed = VALUES(completed),
         createdAt = VALUES(createdAt)`,
      {
        id,
        title: String(title),
        completed: completed ? 1 : 0,
        createdAt: createdAt
          ? isoToMysqlDatetime(createdAt)
          : isoToMysqlDatetime(),
      }
    );

    const [row] = await pool
      .query(
        "SELECT id, title, completed, createdAt FROM todos_task WHERE id = :id",
        { id }
      )
      .then(([r]) => [r[0]]);
    res.status(201).json(row);
  } catch (e) {
    next(e);
  }
});

// 수정(전체 필드)
app.put("/api/todos/:id", async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { title, completed, createdAt } = req.body || {};
    if (title == null || completed == null)
      return res.status(400).json({ message: "title, completed 필수" });

    await pool.query(
      `UPDATE todos_task
       SET title = :title,
           completed = :completed,
           createdAt = :createdAt
       WHERE id = :id`,
      {
        id,
        title: String(title),
        completed: completed ? 1 : 0,
        createdAt: createdAt
          ? isoToMysqlDatetime(createdAt)
          : isoToMysqlDatetime(),
      }
    );

    const [row] = await pool
      .query(
        "SELECT id, title, completed, createdAt FROM todos_task WHERE id = :id",
        { id }
      )
      .then(([r]) => [r[0]]);
    if (!row) return res.status(404).json({ message: "Not found" });
    res.json(row);
  } catch (e) {
    next(e);
  }
});

// 부분 수정(예: completed 토글)
app.patch("/api/todos/:id", async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    // 현재값 읽고 토글
    const [[row]] = await pool.query(
      "SELECT completed FROM todos_task WHERE id = :id",
      { id }
    );
    if (!row) return res.status(404).json({ message: "Not found" });

    const nextCompleted =
      req.body?.completed != null
        ? req.body.completed
          ? 1
          : 0
        : row.completed
        ? 0
        : 1;

    await pool.query(
      `UPDATE todos_task
       SET completed = :completed
       WHERE id = :id`,
      { id, completed: nextCompleted }
    );

    const [after] = await pool
      .query(
        "SELECT id, title, completed, createdAt FROM todos_task WHERE id = :id",
        { id }
      )
      .then(([r]) => [r[0]]);
    res.json(after);
  } catch (e) {
    next(e);
  }
});

// 삭제
app.delete("/api/todos/:id", async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const [r] = await pool.query("DELETE FROM todos_task WHERE id = :id", {
      id,
    });
    if (r.affectedRows === 0)
      return res.status(404).json({ message: "Not found" });
    res.status(204).end();
  } catch (e) {
    next(e);
  }
});

// ===== 에러 핸들러 =====
app.use((err, req, res, _next) => {
  console.error("[ERROR]", err);
  res.status(500).json({ message: "Internal Server Error" });
});

// ===== 서버 시작 =====
ensureTable()
  .then(() => {
    app.listen(PORT, () => console.log(`API on http://localhost:${PORT}`));
  })
  .catch((e) => {
    console.error("Boot error:", e);
    process.exit(1);
  });
