// HTTP 入口：/webhook（LINE 事件）、/healthz（健康檢查）、/assets（Flex hero 圖等靜態檔）。
// 兩個一定要照做的地方：
//   1. webhook 必須先用 raw body 驗簽章，驗過才 JSON.parse（先 parse 再驗會因序列化差異驗不過）
//   2. 必須先回 200 再處理事件；LINE 要求快速回應，處理慢會被判定逾時甚至停用 webhook
//      Verify 按鈕送出的是 events: []，也要回 200
import express from "express";
import { config } from "./config.js";
import { createLineClient } from "./line/client.js";
import { openDb } from "./db.js";
import { createApp } from "./app.js";

const line = createLineClient(config.line);
const db = openDb(config.dataDir);
const app = createApp({ line, db, config });

const server = express();
server.disable("x-powered-by");

server.get("/", (_req, res) => res.type("text/plain").send("line-bot-template ok"));
server.use("/assets", express.static("assets", { maxAge: "1d", immutable: false }));
server.get("/healthz", (_req, res) => res.json({
  ok: true,
  stores: app.stores.length,
  demoMode: config.demoMode,
  aiEnabled: Boolean(config.ai.geminiApiKey && config.ai.dailyLimit > 0),
  aiDailyLimit: config.ai.dailyLimit,
}));

server.post("/webhook", express.raw({ type: "*/*", limit: "2mb" }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
  if (!line.verifySignature(raw, req.get("x-line-signature"))) return res.status(401).send("bad signature");
  let body;
  try {
    body = JSON.parse(raw.toString("utf8") || "{}");
  } catch {
    return res.status(400).send("bad json");
  }
  res.status(200).end(); // 先回 200，事件非同步處理
  for (const ev of Array.isArray(body.events) ? body.events : []) {
    app.handleEvent(ev).catch((e) => console.error("[handleEvent]", e));
  }
});

// 內部管理 API：拿 channel secret 當 bearer，只給你自己／後台用，不要對外公開
server.get("/api/bindings", auth, (_req, res) => res.json(db.listBindings()));

function auth(req, res, next) {
  if ((req.get("authorization") || "") === `Bearer ${config.line.channelSecret}`) return next();
  return res.status(401).json({ error: "unauthorized" });
}

server.listen(config.port, () => {
  console.log(`line-bot-template listening on :${config.port}（帳號 ${app.stores.length} 個，DEMO_MODE=${config.demoMode ? 1 : 0}）`);
});
