import * as githubProvider from "./github.mjs";

const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const SHORTHAND_RE = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)#([1-9][0-9]*)$/;
const URL_PATH_RE = /^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/pull\/([1-9][0-9]*)(?:\/(?:files|commits|checks|changes))?\/?$/;

export class PrsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PrsError";
    this.code = code;
  }
}

function validateParts(owner, name, numStr) {
  const repo = `${owner}/${name}`;
  if (!REPO_RE.test(repo) || owner === "." || owner === ".." || name === "." || name === "..") {
    throw new PrsError("INVALID", `Invalid repository in PR reference: ${repo}`);
  }
  if (!/^[1-9][0-9]*$/.test(String(numStr))) {
    throw new PrsError("INVALID", `Invalid PR number: ${numStr}`);
  }
  const number = Number(numStr);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new PrsError("INVALID", `Invalid PR number: ${numStr}`);
  }
  return { host: "github", repo, owner, name, number };
}

export function parsePrRef(input) {
  if (input && typeof input === "object" && typeof input.repo === "string" && input.number !== undefined) {
    const [owner, name, ...extra] = input.repo.trim().split("/");
    if (!owner || !name || extra.length > 0) {
      throw new PrsError("INVALID", `Invalid PR repo: ${input.repo}`);
    }
    const parsed = validateParts(owner, name, String(input.number));
    if (input.host && input.host !== "github") {
      throw new PrsError("UNSUPPORTED_HOST", `Unsupported PR host: ${input.host}`);
    }
    return parsed;
  }

  if (typeof input !== "string" || !input.trim()) {
    throw new PrsError("INVALID", "PR reference must be a non-empty string (<owner>/<repo>#<num> or GitHub PR URL).");
  }
  const trimmed = input.trim();

  const shortMatch = SHORTHAND_RE.exec(trimmed);
  if (shortMatch) {
    return validateParts(shortMatch[1], shortMatch[2], shortMatch[3]);
  }

  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new PrsError("INVALID", `Invalid PR reference "${trimmed}". Expected <owner>/<repo>#<num> or https://github.com/<owner>/<repo>/pull/<num>.`);
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new PrsError("INVALID", `Unsupported URL scheme in PR reference: ${trimmed}`);
  }
  if (url.hostname.toLowerCase() !== "github.com") {
    throw new PrsError("INVALID", `Unsupported host "${url.hostname}" in PR reference. Expected github.com.`);
  }

  const pathMatch = URL_PATH_RE.exec(url.pathname);
  if (!pathMatch) {
    throw new PrsError("INVALID", `Invalid GitHub PR URL "${trimmed}". Expected https://github.com/<owner>/<repo>/pull/<num>.`);
  }
  return validateParts(pathMatch[1], pathMatch[2], pathMatch[3]);
}

export function getProvider(host = "github") {
  if (host === "github") return githubProvider;
  throw new PrsError("UNSUPPORTED_HOST", `Unsupported PR host "${host}". Only "github" is currently supported.`);
}
