// PRs side panel mod for Herdr: session-scoped multi-repo PR tracking, browsing,
// detail inspection, safe merge actions, and one-click Send-to-chat handoff.
import { View, div } from "gpui-kit";
import { h_flex, v_flex, InputState, TextareaState } from "gpui-base";
import {
  appHome,
  checking,
  exec,
  focused,
  hc,
  notify,
  panes,
  run,
  setShared,
  shared,
  spaces,
  watchFolder,
  window,
} from "herdr";
import { devlog } from "./devlog.js";
const log = devlog("prs");
const LOADED = new Date().toISOString(); // module code runs once per source version: a new value means a reload
import { colors, iconBtn, pillTab, timeAgo } from "./views/ui.js";
import {
  buildBlockersPrompt,
  buildCheckPrompt,
  buildCommentPrompt,
  buildDescriptionPrompt,
  buildIssuePrompt,
  prFullRef,
  resolveSessionContext,
  stageForChat,
} from "./views/handoff.js";
import { renderSessionView } from "./views/session.js";
import { renderBrowseView } from "./views/browse.js";
import { renderDetailView } from "./views/detail.js";

const REFRESH_MS = 60_000;
const TICK_MS = 500;
const CLI_TIMEOUT_MS = 20_000;
const hexId = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");

export default class PrsPanel extends View {
  init(_props, cx) {
    this.cache = new Map();
    this.lastSharedMirror = "";
    this.lastRefreshAt = 0;
    this.lastDetectCwd = "";
    this.refreshSeq = 0;
    this.browseSeq = 0;
    this.detailSeq = 0;
    this.folderWatch = null;
    this.pendingWatchRefresh = false;
    this.closed = false;

    this.state = {
      sessionKey: null,
      topTab: "session",
      prs: [],
      loading: false,
      busy: false,
      stale: false,
      staleAt: null,
      lastUpdated: null,
      error: null,
      detected: null,

      browseScope: "my",
      browseState: "open",
      browsePrs: [],
      browseRepo: null,
      browseLoading: false,
      browseError: null,
      browseLoadedOnce: false,

      selectedRef: null,
      selectedSummary: null,
      detail: null,
      detailLoading: false,
      detailError: null,
      detailTab: "overview",
      actionsOpen: false,
      actionBusy: false,
      mergeMethod: "squash",

      issuesOpen: true,
      reviewersOpen: true,
      descOpen: true,
      commentAuthor: "All",
      unresolvedOnly: true,
      replyThreadId: null,
    };

    this.linkInput = InputState.new({ placeholder: "Paste PR URL or owner/repo#N..." });
    this.linkInput.on("submit", (_e, cx) => this.submitQuickLink(cx));

    this.browseInput = InputState.new({ placeholder: "Filter by title, author, or #number..." });
    this.browseInput.on("submit", (_e, cx) => this.loadBrowse(cx));

    this.commentInput = InputState.new({ placeholder: "Comment on PR..." });
    this.commentInput.on("submit", (_e, cx) => {
      const pr = this.state.detail ?? this.state.selectedSummary;
      if (pr) this.submitComment(pr, cx);
    });

    this.replyInput = InputState.new({ placeholder: "Reply to thread..." });
    this.replyInput.on("submit", (_e, cx) => {
      const pr = this.state.detail ?? this.state.selectedSummary;
      if (pr && this.state.replyThreadId) this.submitReply(pr, this.state.replyThreadId, cx);
    });

    this.mergeSubjectInput = InputState.new({ placeholder: "Commit subject" });
    this.mergeBodyInput = TextareaState.new({ placeholder: "Optional commit body", rows: 3 });

    this.reviewerInput = InputState.new({ placeholder: "GitHub username" });
    this.reviewerInput.on("submit", (_e, cx) => this.requestReviewer(cx));

    if (checking()) return;
    log("init", { loaded: LOADED });
    log.watchGaps(cx);

    const ctx = this.currentSession();
    this.state.sessionKey = ctx.key;

    this.startWatch(cx);
    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
    this.refresh(cx, { force: true });
    this.detectBranch(cx);
  }

  close() {
    this.closed = true;
    log("close");
    void log.flush(true);
    try { this.folderWatch?.cancel(); } catch {}
    for (const st of [
      this.linkInput,
      this.browseInput,
      this.commentInput,
      this.replyInput,
      this.mergeSubjectInput,
      this.mergeBodyInput,
      this.reviewerInput,
    ]) {
      try { st?.release(); } catch {}
    }
  }

  currentSession() {
    return resolveSessionContext({
      focused: focused(),
      panes: panes(),
      chatPanes: shared("herdr-chat.panes"),
    });
  }

  activeCwd() {
    const foc = focused();
    if (foc?.cwd) return foc.cwd;
    const sp = spaces().find((s) => s.active);
    if (sp?.folder) return sp.folder;
    const p = panes().find((x) => x.focused && x.cwd);
    return p?.cwd ?? null;
  }

  async runCli(args) {
    try {
      const res = await exec(`${appHome()}/bin/herdr-prs`, args, { timeout: CLI_TIMEOUT_MS });
      const raw = (res.stdout || "").trim();
      let parsed = null;
      if (raw) {
        try { parsed = JSON.parse(raw); } catch {}
      }
      if (res.code === 0) {
        return { ok: true, data: parsed ?? {} };
      }
      const message = parsed?.error || (res.stderr || "").trim() || raw || `herdr-prs exited ${res.code}`;
      const code = parsed?.code || (/not logged in|auth login/i.test(message) ? "GH_UNAUTH" : /ENOENT|not installed|command not found/i.test(message) ? "GH_MISSING" : "CLI_ERROR");
      return { ok: false, error: { code, message } };
    } catch (err) {
      log.error("cli", err);
      const message = err instanceof Error ? err.message : String(err);
      const code = /ENOENT/i.test(message) ? "CLI_MISSING" : "NETWORK";
      return { ok: false, error: { code, message } };
    }
  }

  mirrorSessionShared(sessionKey, prs) {
    if (!sessionKey) return;
    const cur = shared("prs.sessions");
    const base = cur && typeof cur === "object" && !Array.isArray(cur) ? cur : {};
    const compact = (prs ?? []).map((p) => ({
      repo: p.repo,
      number: p.number,
      state: p.state,
      mergeBadge: p.mergeBadge ?? null,
    }));
    const next = { ...base, [sessionKey]: compact };
    const serialized = JSON.stringify(next);
    if (serialized === this.lastSharedMirror) return;
    this.lastSharedMirror = serialized;
    setShared("prs.sessions", next);
  }

  startWatch(cx) {
    const dir = `${appHome()}/data/prs`;
    cx.spawn(async (cx) => {
      while (!this.closed) {
        try {
          const watch = watchFolder(dir);
          this.folderWatch = watch;
          const changed = await watch;
          this.folderWatch = null;
          if (this.closed) return;
          if (Array.isArray(changed) && changed.length > 0) {
            if (window()?.visible === false) {
              this.pendingWatchRefresh = true;
            } else {
              this.refresh(cx, { force: true, silent: true });
            }
          }
        } catch {
          this.folderWatch = null;
          if (this.closed) return;
          await cx.sleep(5000);
        }
      }
    });
  }

  tick(cx) {
    if (this.closed) return;
    if (window()?.visible === false) return;

    const ctx = this.currentSession();
    const cwd = this.activeCwd() || "";

    if (ctx.key !== this.state.sessionKey) {
      this.state.sessionKey = ctx.key;
      const cached = ctx.key ? this.cache.get(ctx.key) : null;
      this.state.prs = cached ? cached.prs : [];
      this.state.stale = false;
      this.state.staleAt = null;
      this.state.error = null;
      this.state.selectedRef = null;
      this.state.selectedSummary = null;
      this.state.detail = null;
      this.state.actionsOpen = false;
      this.pendingWatchRefresh = false;
      cx.notify();
      this.refresh(cx, { force: true });
      this.detectBranch(cx);
      return;
    }

    if (cwd && cwd !== this.lastDetectCwd) {
      this.detectBranch(cx);
    }

    if (this.pendingWatchRefresh) {
      this.pendingWatchRefresh = false;
      this.refresh(cx, { force: true, silent: true });
      return;
    }

    if (this.state.sessionKey && Date.now() - this.lastRefreshAt >= REFRESH_MS) {
      this.refresh(cx, { silent: true });
    }
  }

  refresh(cx, { force = false, silent = false } = {}) {
    const key = this.state.sessionKey;
    if (!key) {
      this.state.prs = [];
      this.state.loading = false;
      this.state.error = null;
      cx.notify();
      return;
    }
    if (!force && window()?.visible === false) return;

    const seq = ++this.refreshSeq;
    this.lastRefreshAt = Date.now();
    if (!silent) {
      this.state.loading = true;
      cx.notify();
    }

    cx.spawn(async (cx) => {
      const res = await this.runCli(["status", "--session", key, "--json"]);
      if (this.closed || seq !== this.refreshSeq || this.state.sessionKey !== key) return;

      this.state.loading = false;
      if (res.ok) {
        const prs = Array.isArray(res.data?.prs) ? res.data.prs : [];
        const errors = Array.isArray(res.data?.errors) ? res.data.errors : [];
        const fatalErr = errors.find((e) => e?.code === "GH_MISSING" || e?.code === "GH_UNAUTH");

        if (fatalErr && prs.length === 0) {
          this.state.error = fatalErr;
          this.state.stale = false;
        } else {
          this.state.prs = prs;
          this.state.stale = false;
          this.state.staleAt = null;
          this.state.lastUpdated = Date.now();
          this.state.error = errors.length > 0 ? { code: errors[0].code || "PARTIAL", message: errors[0].error || errors[0].message || "Some PRs failed to refresh" } : null;
          this.cache.set(key, { prs, at: this.state.lastUpdated });
          this.mirrorSessionShared(key, prs);
        }

        if (this.state.selectedRef) {
          const updated = prs.find((p) => prFullRef(p) === this.state.selectedRef);
          if (updated) this.state.selectedSummary = updated;
        }
      } else {
        const cached = this.cache.get(key);
        if (cached && res.error.code !== "GH_MISSING" && res.error.code !== "GH_UNAUTH") {
          this.state.prs = cached.prs;
          this.state.stale = true;
          this.state.staleAt = cached.at;
          this.state.error = null;
        } else {
          this.state.error = res.error;
          this.state.stale = false;
        }
      }
      try { cx.notify(); } catch {}
    });

    if (this.state.selectedRef) {
      this.loadDetail(this.state.selectedRef, cx, { silent: true });
    }
  }

  detectBranch(cx) {
    const cwd = this.activeCwd();
    if (!cwd) return;
    this.lastDetectCwd = cwd;
    cx.spawn(async (cx) => {
      const res = await this.runCli(["detect", "--cwd", cwd, "--json"]);
      if (this.closed || this.lastDetectCwd !== cwd) return;
      if (res.ok) {
        this.state.detected = res.data ?? null;
        try { cx.notify(); } catch {}
      }
    });
  }

  submitQuickLink(cx) {
    const raw = this.linkInput.value().trim();
    if (!raw) return;
    this.linkPr(raw, cx, { clearInput: true });
  }

  linkPr(ref, cx, { clearInput = false } = {}) {
    const key = this.state.sessionKey;
    if (!key) {
      notify({ title: "No active session", body: "Focus a chat or terminal tab first.", level: "warning" });
      return;
    }
    this.state.busy = true;
    cx.notify();

    cx.spawn(async (cx) => {
      const res = await this.runCli(["link", "--session", key, "--json", "--", ref]);
      if (this.closed) return;
      this.state.busy = false;
      if (res.ok) {
        if (clearInput) this.linkInput.set_value("");
        const links = Array.isArray(res.data?.links) ? res.data.links : null;
        if (links) this.mirrorSessionShared(key, links);
        this.refresh(cx, { force: true });
      } else {
        notify({ title: "Could not link PR", body: res.error.message, level: "error" });
        try { cx.notify(); } catch {}
      }
    });
  }

  unlinkPr(ref, cx) {
    const key = this.state.sessionKey;
    if (!key) return;
    this.state.prs = this.state.prs.filter((p) => prFullRef(p) !== ref);
    if (this.state.selectedRef === ref) {
      this.state.selectedRef = null;
      this.state.selectedSummary = null;
      this.state.detail = null;
    }
    cx.notify();

    cx.spawn(async (cx) => {
      const res = await this.runCli(["unlink", ref, "--session", key, "--json"]);
      if (this.closed) return;
      if (res.ok) {
        this.cache.set(key, { prs: this.state.prs, at: Date.now() });
        this.mirrorSessionShared(key, this.state.prs);
      } else {
        notify({ title: "Could not unlink PR", body: res.error.message, level: "error" });
        this.refresh(cx, { force: true });
      }
    });
  }

  setTopTab(tab, cx) {
    this.state.topTab = tab;
    this.state.selectedRef = null;
    this.state.selectedSummary = null;
    this.state.detail = null;
    this.state.actionsOpen = false;
    cx.notify();
    if (tab === "browse" && !this.state.browseLoadedOnce) {
      this.loadBrowse(cx);
    }
  }

  setBrowseScope(scope, cx) {
    if (this.state.browseScope === scope) return;
    this.state.browseScope = scope;
    cx.notify();
    this.loadBrowse(cx);
  }

  setBrowseState(st, cx) {
    if (this.state.browseState === st) return;
    this.state.browseState = st;
    cx.notify();
    this.loadBrowse(cx);
  }

  loadBrowse(cx) {
    const seq = ++this.browseSeq;
    const scope = this.state.browseScope;
    const st = this.state.browseState;
    const query = this.browseInput.value().trim();
    const cwd = this.activeCwd();

    this.state.browseLoading = true;
    this.state.browseError = null;
    this.state.browseLoadedOnce = true;
    cx.notify();

    const args = ["browse", "--scope", scope, "--state", st, "--json"];
    if (query) args.push("--query", query);
    if (cwd) args.push("--cwd", cwd);

    cx.spawn(async (cx) => {
      const res = await this.runCli(args);
      if (this.closed || seq !== this.browseSeq) return;
      this.state.browseLoading = false;
      if (res.ok) {
        this.state.browsePrs = Array.isArray(res.data?.prs) ? res.data.prs : [];
        this.state.browseRepo = res.data?.repo ?? null;
        this.state.browseError = null;
      } else {
        this.state.browseError = res.error;
      }
      try { cx.notify(); } catch {}
    });
  }

  openDetail(pr, cx) {
    const ref = prFullRef(pr);
    this.state.selectedRef = ref;
    this.state.selectedSummary = pr;
    this.state.detail = null;
    this.state.detailError = null;
    this.state.detailTab = "overview";
    this.state.actionsOpen = false;
    this.state.replyThreadId = null;
    this.state.commentAuthor = "All";
    this.state.unresolvedOnly = true;
    this.mergeSubjectInput.set_value(`${pr.title || ref} (#${pr.number})`);
    this.mergeBodyInput.set_value("");
    this.commentInput.set_value("");
    this.replyInput.set_value("");
    cx.notify();
    this.loadDetail(ref, cx);
  }

  closeDetail(cx) {
    this.state.selectedRef = null;
    this.state.selectedSummary = null;
    this.state.detail = null;
    this.state.actionsOpen = false;
    this.state.replyThreadId = null;
    cx.notify();
  }

  loadDetail(ref, cx, { silent = false } = {}) {
    const seq = ++this.detailSeq;
    if (!silent) {
      this.state.detailLoading = true;
      this.state.detailError = null;
      cx.notify();
    }

    cx.spawn(async (cx) => {
      const res = await this.runCli(["detail", ref, "--json"]);
      if (this.closed || seq !== this.detailSeq || this.state.selectedRef !== ref) return;
      this.state.detailLoading = false;
      if (res.ok && res.data) {
        this.state.detail = res.data;
        this.state.detailError = null;
        if (!this.state.actionsOpen) {
          this.mergeSubjectInput.set_value(`${res.data.title || ref} (#${res.data.number})`);
        }
      } else if (!silent) {
        this.state.detailError = res.error;
      }
      try { cx.notify(); } catch {}
    });
  }

  setDetailTab(tab, cx) {
    this.state.detailTab = tab;
    cx.notify();
  }

  toggleActions(cx, forceValue = null) {
    this.state.actionsOpen = forceValue !== null ? forceValue : !this.state.actionsOpen;
    cx.notify();
  }

  setMergeMethod(method, cx) {
    this.state.mergeMethod = method;
    cx.notify();
  }

  toggleSection(key, cx) {
    this.state[key] = !this.state[key];
    cx.notify();
  }

  cycleCommentAuthor(authors, cx) {
    const idx = authors.indexOf(this.state.commentAuthor);
    this.state.commentAuthor = authors[(idx + 1) % authors.length] ?? "All";
    cx.notify();
  }

  toggleUnresolvedOnly(cx) {
    this.state.unresolvedOnly = !this.state.unresolvedOnly;
    cx.notify();
  }

  openReply(threadId, cx) {
    this.state.replyThreadId = this.state.replyThreadId === threadId ? null : threadId;
    this.replyInput.set_value("");
    cx.notify();
    if (this.state.replyThreadId) this.replyInput.focus();
  }

  runDetailMutation(args, successTitle, cx, { closeActions = false, clearInput = null } = {}) {
    const ref = this.state.selectedRef;
    if (!ref || this.state.actionBusy) return;
    this.state.actionBusy = true;
    cx.notify();

    cx.spawn(async (cx) => {
      const res = await this.runCli(args);
      if (this.closed) return;
      this.state.actionBusy = false;
      if (res.ok) {
        if (closeActions) this.state.actionsOpen = false;
        if (clearInput) clearInput.set_value("");
        this.state.replyThreadId = null;
        notify({ title: successTitle, body: ref, level: "success", timeout: 2500 });
        this.loadDetail(ref, cx, { silent: true });
        this.refresh(cx, { force: true, silent: true });
      } else {
        notify({ title: "Action failed", body: res.error.message, level: "error" });
      }
      try { cx.notify(); } catch {}
    });
  }

  submitComment(pr, cx) {
    const body = this.commentInput.value().trim();
    if (!body) return;
    this.runDetailMutation(["comment", prFullRef(pr), "--body", body, "--json"], "Comment posted", cx, {
      clearInput: this.commentInput,
    });
  }

  submitReply(pr, threadId, cx) {
    const body = this.replyInput.value().trim();
    if (!body) return;
    this.runDetailMutation(["reply", prFullRef(pr), "--thread", threadId, "--body", body, "--json"], "Reply posted", cx, {
      clearInput: this.replyInput,
    });
  }

  toggleResolveThread(pr, thread, cx) {
    const cmd = thread.isResolved ? "unresolve" : "resolve";
    const label = thread.isResolved ? "Thread unresolved" : "Thread resolved";
    this.runDetailMutation([cmd, prFullRef(pr), "--thread", thread.id, "--json"], label, cx);
  }

  mergeCurrentPr(method, cx) {
    const pr = this.state.detail ?? this.state.selectedSummary;
    if (!pr?.headOid) {
      notify({ title: "Missing head commit SHA", body: "Refresh PR details before merging.", level: "warning" });
      return;
    }
    const args = ["merge", prFullRef(pr), "--method", method, "--head-oid", pr.headOid, "--json"];
    if (method !== "rebase") {
      const subj = this.mergeSubjectInput.value().trim();
      const body = this.mergeBodyInput.value().trim();
      if (subj) args.push("--subject", subj);
      if (body) args.push("--body", body);
    }
    this.runDetailMutation(args, "Pull request merged", cx, { closeActions: true });
  }

  enableAutoMerge(method, cx) {
    const pr = this.state.detail ?? this.state.selectedSummary;
    if (!pr?.headOid) {
      notify({ title: "Missing head commit SHA", body: "Refresh PR details before enabling auto-merge.", level: "warning" });
      return;
    }
    const args = ["auto-merge", prFullRef(pr), "--method", method, "--head-oid", pr.headOid, "--json"];
    if (method !== "rebase") {
      const subj = this.mergeSubjectInput.value().trim();
      const body = this.mergeBodyInput.value().trim();
      if (subj) args.push("--subject", subj);
      if (body) args.push("--body", body);
    }
    this.runDetailMutation(args, "Auto-merge enabled", cx, {
      closeActions: true,
    });
  }

  cancelAutoMerge(cx) {
    const pr = this.state.detail ?? this.state.selectedSummary;
    if (!pr) return;
    this.runDetailMutation(["cancel-auto-merge", prFullRef(pr), "--json"], "Auto-merge cancelled", cx, {
      closeActions: true,
    });
  }

  closeOrReopenPr(action, cx) {
    const pr = this.state.detail ?? this.state.selectedSummary;
    if (!pr) return;
    this.runDetailMutation([action, prFullRef(pr), "--json"], action === "close" ? "Pull request closed" : "Pull request reopened", cx, {
      closeActions: true,
    });
  }

  requestReviewer(cx) {
    const pr = this.state.detail ?? this.state.selectedSummary;
    const reviewer = this.reviewerInput.value().trim().replace(/^@/, "");
    if (!pr || !reviewer) return;
    this.runDetailMutation(["request-review", prFullRef(pr), "--reviewer", reviewer, "--json"], `Requested review from @${reviewer}`, cx, {
      clearInput: this.reviewerInput,
    });
  }

  deliverToChat(payload, cx) {
    const ctx = this.currentSession();
    if (ctx.kind === "chat") {
      const next = stageForChat({
        stageList: shared("herdr-chat.stage"),
        target: ctx,
        title: payload.title,
        subtitle: payload.subtitle,
        text: payload.text,
      });
      setShared("herdr-chat.stage", next);
      notify({ title: "Sent to chat", body: payload.title, level: "success", timeout: 2500 });
      return;
    }

    if (ctx.terminal) {
      const term = ctx.terminal;
      cx.spawn(async () => {
        try {
          const res = await hc(["send", term, payload.text]);
          if (res.code === 0) {
            notify({ title: "Sent to terminal", body: payload.title, level: "success", timeout: 2500 });
            return;
          }
        } catch {}
        notify({ title: "Could not send to terminal", body: "Copied PR prompt to clipboard instead.", level: "warning" });
      });
      cx.write_to_clipboard(payload.text);
      return;
    }

    // No chat pane or terminal in focus: stage into a fresh herdr-chat tab.
    cx.write_to_clipboard(payload.text);
    const chat = `c-${hexId(8)}`;
    const next = stageForChat({
      stageList: shared("herdr-chat.stage"),
      target: { pane: null, chat },
      title: payload.title,
      subtitle: payload.subtitle,
      text: payload.text,
    });
    setShared("herdr-chat.stage", next);
    const foc = focused();
    const cwd = this.activeCwd();
    run("tab.new", {
      ...(foc?.space ? { space: foc.space } : {}),
      name: "PR chat",
      mod: "chat",
      props: { chat, ...(cwd ? { cwd } : {}) },
    });
    notify({ title: "Opened chat with PR context", body: payload.title, level: "success", timeout: 2500 });
  }

  sendBlockersToChat(prs, cx) {
    this.deliverToChat(buildBlockersPrompt(prs), cx);
  }

  sendCommentsToChat(pr, threads, cx) {
    this.deliverToChat(buildCommentPrompt(pr, threads), cx);
  }

  sendChecksToChat(pr, checks, cx) {
    this.deliverToChat(buildCheckPrompt(pr, checks), cx);
  }

  sendIssueToChat(pr, issue, cx) {
    this.deliverToChat(buildIssuePrompt(pr, issue), cx);
  }

  sendDescriptionToChat(pr, cx) {
    this.deliverToChat(buildDescriptionPrompt(pr), cx);
  }

  render() {
    const c = colors();
    const s = this.state;
    const inDetail = Boolean(s.selectedRef);
    const sessionTag = s.sessionKey ? (s.sessionKey.length > 16 ? `${s.sessionKey.slice(0, 15)}…` : s.sessionKey) : "no session";
    const footerStatus = s.loading
      ? "Refreshing…"
      : s.stale
        ? "Offline (cached)"
        : s.lastUpdated
          ? `Updated ${timeAgo(s.lastUpdated)}`
          : "Synced";

    const header = h_flex()
      .flex_none()
      .h(40)
      .pl(12)
      .pr(10)
      .gap(4)
      .items_center()
      .border_b_1()
      .border_color(c.border)
      .child(
        pillTab(
          "tab-session",
          "Session",
          s.topTab === "session" && !inDetail,
          (_e, cx) => this.setTopTab("session", cx),
          s.prs.length,
          c,
        ),
      )
      .child(
        pillTab(
          "tab-browse",
          "Browse",
          s.topTab === "browse" && !inDetail,
          (_e, cx) => this.setTopTab("browse", cx),
          null,
          c,
        ),
      )
      .child(div().flex_1())
      .child(
        div()
          .truncate()
          .font_family(c.monoFont)
          .text_size(11)
          .text_color(c.dim)
          .child(sessionTag),
      )
      .child(
        iconBtn(
          "prs-refresh",
          "refresh",
          "Refresh PRs",
          (_e, cx) => {
            if (s.topTab === "browse" && !inDetail) this.loadBrowse(cx);
            else {
              this.refresh(cx, { force: true });
              this.detectBranch(cx);
            }
          },
          { c, size: 24, iconSize: 13 },
        ),
      );

    const content = inDetail
      ? renderDetailView(this)
      : s.topTab === "browse"
        ? renderBrowseView(this)
        : renderSessionView(this);

    const footer = h_flex()
      .flex_none()
      .h(30)
      .px(12)
      .gap(8)
      .items_center()
      .border_t_1()
      .border_color(c.border)
      .text_size(11)
      .text_color(c.dim)
      .child(div().truncate().font_family(c.monoFont).child("data/prs/sessions.json"))
      .child(div().ml_auto().flex_none().child(footerStatus));

    return v_flex()
      .id("prs-panel")
      .size_full()
      .bg(c.bg)
      .text_color(c.fg)
      .text_size(13)
      .child(header)
      .child(content)
      .child(footer);
  }
}
