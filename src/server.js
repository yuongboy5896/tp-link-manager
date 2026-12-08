import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { URL } from "node:url";
import { loadConfig, passwordSafeSummary, ROOT } from "./config.js";
import { RouterClient } from "./router-client.js";
import { MockStore } from "./mock-store.js";

const cfg = loadConfig();
const backend = cfg.mock
  ? new MockStore()
  : new RouterClient(cfg);

const PUBLIC = path.join(ROOT, "public");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 1_000_000) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("JSON 解析失败"));
      }
    });
    req.on("error", reject);
  });
}

function serveStatic(req, res, pathname) {
  let rel = pathname === "/" ? "/index.html" : pathname;
  rel = decodeURIComponent(rel).replace(/\0/g, "");
  if (rel.includes("..")) {
    sendJson(res, 400, { error: "非法路径" });
    return;
  }
  const filePath = path.join(PUBLIC, rel);
  if (!filePath.startsWith(PUBLIC)) {
    sendJson(res, 400, { error: "非法路径" });
    return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    sendJson(res, 404, { error: "未找到" });
    return;
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
}

async function handleApi(req, res, pathname) {
  try {
    if (req.method === "GET" && pathname === "/api/status") {
      return sendJson(res, 200, {
        ...passwordSafeSummary(cfg),
        mode: cfg.mock ? "mock" : "live",
        product: "TL-7DR7270",
        tip: cfg.mock
          ? cfg.config_exists
            ? "当前为 mock 模式（检查 config.json 中的密码是否已填写，或 mock 是否为 true）"
            : "未找到 config.json。请复制 config.example.json 为 config.json 并填写密码后重启。"
          : "已连接真实路由器模式（密码不会返回给前端）",
      });
    }

    if (req.method === "GET" && pathname === "/api/devices") {
      const devices = await backend.listDevices();
      return sendJson(res, 200, { devices });
    }

    if (req.method === "GET" && pathname === "/api/policy") {
      const url = new URL(req.url, "http://local");
      const mac = url.searchParams.get("mac") || "";
      if (!mac) return sendJson(res, 400, { error: "缺少 mac" });
      const policy = await backend.getDevicePolicy(mac);
      return sendJson(res, 200, { policy });
    }

    if (req.method === "PUT" && pathname === "/api/policy/duration") {
      const body = await readBody(req);
      if (!body.confirm) {
        return sendJson(res, 400, {
          error: "修改路由器规则前请确认（confirm: true）",
        });
      }
      if (!body.mac) return sendJson(res, 400, { error: "缺少 mac" });
      const result = await backend.setOnlineDuration(body.mac, body);
      return sendJson(res, 200, result);
    }

    if (req.method === "PUT" && pathname === "/api/policy/apps") {
      const body = await readBody(req);
      if (!body.confirm) {
        return sendJson(res, 400, {
          error: "修改路由器规则前请确认（confirm: true）",
        });
      }
      if (!body.mac) return sendJson(res, 400, { error: "缺少 mac" });
      const result = await backend.setAppControl(body.mac, body);
      return sendJson(res, 200, result);
    }

    if (req.method === "GET" && pathname === "/api/time-rules") {
      const url = new URL(req.url, "http://local");
      const mac = url.searchParams.get("mac") || "";
      const rules = await backend.listTimeRules(mac || undefined);
      return sendJson(res, 200, { rules });
    }

    if (req.method === "POST" && pathname === "/api/time-rules") {
      const body = await readBody(req);
      if (!body.confirm) {
        return sendJson(res, 400, {
          error: "修改路由器规则前请确认（confirm: true）",
        });
      }
      const result = await backend.createTimeRule(body);
      return sendJson(res, 200, result);
    }

    if (req.method === "PUT" && pathname.startsWith("/api/time-rules/")) {
      const key = decodeURIComponent(pathname.slice("/api/time-rules/".length));
      const body = await readBody(req);
      if (!body.confirm) {
        return sendJson(res, 400, {
          error: "修改路由器规则前请确认（confirm: true）",
        });
      }
      const result = await backend.updateTimeRule(key, body);
      return sendJson(res, 200, result);
    }

    if (req.method === "DELETE" && pathname.startsWith("/api/time-rules/")) {
      const key = decodeURIComponent(pathname.slice("/api/time-rules/".length));
      const body = await readBody(req).catch(() => ({}));
      if (!body.confirm) {
        return sendJson(res, 400, {
          error: "删除路由器规则前请确认（confirm: true）",
        });
      }
      const result = await backend.deleteTimeRule(key);
      return sendJson(res, 200, result);
    }

    if (req.method === "POST" && pathname === "/api/ping") {
      const result = await backend.ping();
      return sendJson(res, 200, result);
    }

    sendJson(res, 404, { error: "未知接口" });
  } catch (err) {
    sendJson(res, 500, {
      error: err.message || String(err),
      code: err.code,
    });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://local");
  const pathname = url.pathname;

  if (pathname.startsWith("/api/")) {
    await handleApi(req, res, pathname);
    return;
  }
  serveStatic(req, res, pathname);
});

server.listen(cfg.listen_port, cfg.listen_host, () => {
  const summary = passwordSafeSummary(cfg);
  console.log("TP-Link Manager 已启动");
  console.log(`  打开: http://${cfg.listen_host}:${cfg.listen_port}/`);
  console.log(`  模式: ${summary.mock ? "mock（本地假数据）" : "live（真实路由器）"}`);
  console.log(`  路由: ${summary.router_host}`);
  if (summary.mock && !summary.has_real_password) {
    console.log(
      "  提示: 复制 config.example.json → config.json，填写 router_password 后重启即可切到真机。"
    );
  }
});
