import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, "..");
export const CONFIG_PATH = path.join(ROOT, "config.json");
export const EXAMPLE_PATH = path.join(ROOT, "config.example.json");

const DEFAULTS = {
  router_host: "192.168.0.1",
  router_password: "",
  listen_host: "127.0.0.1",
  listen_port: 8787,
  mock: false,
  request_timeout_ms: 10000,
};

function placeholderPassword(value) {
  if (!value || typeof value !== "string") return true;
  const v = value.trim();
  return (
    v.length === 0 ||
    v.includes("填写") ||
    v.includes("CHANGE") ||
    v === "your_password_here"
  );
}

export function loadConfig(argv = process.argv.slice(2)) {
  const forceMock = argv.includes("--mock");
  let fileCfg = {};

  if (fs.existsSync(CONFIG_PATH)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    } catch (err) {
      throw new Error(`无法解析 config.json：${err.message}`);
    }
  }

  const cfg = { ...DEFAULTS, ...fileCfg };
  cfg.listen_port = Number(cfg.listen_port) || DEFAULTS.listen_port;
  cfg.request_timeout_ms =
    Number(cfg.request_timeout_ms) || DEFAULTS.request_timeout_ms;

  const missingPassword = placeholderPassword(cfg.router_password);
  cfg.mock = Boolean(forceMock || cfg.mock || missingPassword);
  cfg.has_real_password = !missingPassword;
  cfg.config_exists = fs.existsSync(CONFIG_PATH);

  // Never keep raw password on the exported object for logging helpers.
  return cfg;
}

export function passwordSafeSummary(cfg) {
  return {
    router_host: cfg.router_host,
    listen: `${cfg.listen_host}:${cfg.listen_port}`,
    mock: cfg.mock,
    config_exists: cfg.config_exists,
    has_real_password: cfg.has_real_password,
  };
}
