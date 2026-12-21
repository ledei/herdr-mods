#!/usr/bin/env node
// Dev watcher for the Herdr app. Personal tooling: logs stay outside the repo.
// Pings `herdr-app status` and writes a line when herdr is slow, hung, restarted,
// or reports mod errors. Usage: node watcher.mjs [--every 10] [--hang 5]
import { spawn, execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, statSync, renameSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
};
const EVERY_MS = arg("every", 10) * 1000;
const HANG_MS = arg("hang", 5) * 1000;
const SLOW_MS = 1500;
const HOME = process.env.HERDR_APP_HOME || join(homedir(), ".config", "herdr-app");
const DIR = join(HOME, "data", "devlog");
const FILE = join(DIR, "watcher.log");
const APP = process.env.HERDR_APP_BIN || join(homedir(), ".local", "bin", "herdr-app");
const MAX_BYTES = 1_000_000;

mkdirSync(DIR, { recursive: true });

function log(line) {
  try {
    if (existsSync(FILE) && statSync(FILE).size > MAX_BYTES) renameSync(FILE, `${FILE}.1`);
    appendFileSync(FILE, `${new Date().toISOString()} ${line}\n`);
  } catch {}
}

function sh(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", timeout: 4000 }).trim();
  } catch {
    return "";
  }
}

function appProcess() {
  const out = sh("ps", ["-axo", "pid=,pcpu=,rss=,etime=,comm="]);
  for (const l of out.split("\n")) {
    if (l.includes("/Herdr.app/Contents/MacOS/Herdr")) {
      const [pid, cpu, rss, etime] = l.trim().split(/\s+/);
      return { pid, cpu, rssMb: Math.round(Number(rss) / 1024), etime };
    }
  }
  return null;
}

function countProcs(pattern) {
  const out = sh("pgrep", ["-f", pattern]);
  return out ? out.split("\n").length : 0;
}

function ping() {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(APP, ["status"], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ms: Date.now() - t0, ...r });
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ hung: true });
    }, HANG_MS);
    child.stdout.on("data", (d) => (out += d));
    child.on("close", (code) => {
      let status = null;
      try { status = JSON.parse(out); } catch {}
      finish({ code, status });
    });
    child.on("error", (e) => finish({ error: String(e) }));
  });
}

let lastPid = null;
let hungSince = null;
let lastErrKey = "";

log(`watcher start every=${EVERY_MS / 1000}s hang=${HANG_MS / 1000}s`);

async function tick() {
  const proc = appProcess();
  if (!proc) {
    if (lastPid !== "none") log("herdr app not running");
    lastPid = "none";
    return;
  }
  if (lastPid && lastPid !== proc.pid) log(`herdr restarted: pid ${lastPid} -> ${proc.pid}`);
  lastPid = proc.pid;

  const r = await ping();
  const facts = `cpu=${proc.cpu}% rss=${proc.rssMb}MB up=${proc.etime} chat-hosts=${countProcs("herdr-chat/host/main.ts")} mcp=${countProcs(" mcp")}`;
  if (r.hung || r.error) {
    if (!hungSince) {
      hungSince = Date.now();
      log(`HUNG: status gave no answer in ${HANG_MS / 1000}s ${r.error ?? ""} | ${facts}`);
    }
    return;
  }
  if (hungSince) {
    log(`RECOVERED after ~${Math.round((Date.now() - hungSince) / 1000)}s | ${facts}`);
    hungSince = null;
  } else if (r.ms > SLOW_MS) {
    log(`SLOW: status took ${r.ms}ms | ${facts}`);
  }
  const errors = r.status?.errors ?? [];
  const key = JSON.stringify(errors);
  if (key !== lastErrKey) {
    lastErrKey = key;
    if (errors.length) log(`ERRORS: ${JSON.stringify(errors).slice(0, 1500)} | ${facts}`);
    else log("errors cleared");
  }
}

let busy = false;
setInterval(async () => {
  if (busy) return;
  busy = true;
  try { await tick(); } catch (e) { log(`watcher error: ${e}`); }
  busy = false;
}, EVERY_MS);
tick();
