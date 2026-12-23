// Agent tool requests (PROTOCOL.md §2-§6): one group's requests run one at a time, each on a tab of that group only.
import AppKit
import WebKit

let agentWorld = WKContentWorld.world(name: "herdr-agent")

struct Failure: Error { let msg: String; init(_ m: String) { msg = m } }
func jsMessage(_ e: Error) -> String { oneLine(((e as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String) ?? e.localizedDescription) }
func num(_ v: Any?) -> Double? { (v as? NSNumber)?.doubleValue }

// One `req`: exactly one `res`, whatever races (a completion against its deadline).
final class Job {
  let conn: Conn
  let id: Any
  let tool: String
  let args: [String: Any]
  let arrived = Date() // the deadline counts from here, so time in the queue counts too
  weak var group: Group?
  weak var tab: Tab?
  var done = false
  var guarded = false
  var onDone: (() -> Void)?
  var ran: (([String: Any], @escaping ([String: Any]) -> Void) -> Void)? // a try that ran: `tryRan` may change its answer
  init(conn: Conn, id: Any, tool: String, args: [String: Any]) { self.conn = conn; self.id = id; self.tool = tool; self.args = args }
  func reply(_ data: Any) { finish(["ok": true, "data": data]) }
  func fail(_ e: String) { finish(["ok": false, "error": oneLine(e)]) }
  func drop() { done = true; onDone?(); onDone = nil } // its agent left: nobody to answer
  private func finish(_ r: [String: Any]) {
    guard !done else { return }
    done = true
    let answer = { [self] (r: [String: Any]) in
      var m = r; m["ev"] = "res"; m["id"] = id
      conn.send(m)
      onDone?(); onDone = nil
    }
    let send = { [self] in if r["ok"] as? Bool == true, let ran = ran { ran(r, answer) } else { answer(r) } }
    if guarded { clipEnd(send) } else { send() }
  }
}

// MARK: clipboard guard (user decision 3): what a page writes during an agent action is undone

var clipDepth = 0
var clipSaved: [[(NSPasteboard.PasteboardType, Data)]] = []
var clipCount = 0
var clipWrites = 0 // how often a page wrote it: a copy counts as a change, see `markNow`
func clipSave() {
  let pb = NSPasteboard.general
  clipSaved = (pb.pasteboardItems ?? []).map { it in it.types.compactMap { t in it.data(forType: t).map { (t, $0) } } }
  clipCount = pb.changeCount
}
func clipBegin() { if clipDepth == 0 { clipSave() }; clipDepth += 1 }
// Restores the saved items if anything wrote the pasteboard since they were saved.
func clipRestore() {
  let pb = NSPasteboard.general
  guard pb.changeCount != clipCount else { return }
  clipWrites += 1
  pb.clearContents()
  let items = clipSaved.map { kept -> NSPasteboardItem in let it = NSPasteboardItem(); for (t, d) in kept { it.setData(d, forType: t) }; return it }
  if !items.isEmpty { pb.writeObjects(items) }
  clipCount = pb.changeCount // the restore is not a page's write
}
// Waits 300 ms for the page's async handlers, restores, then answers. The guard stays open 1.5 s in all: WebKit keeps
// a click's user gesture through timers of up to about 1 s, so a page's late write is undone too.
func clipEnd(_ then: @escaping () -> Void) {
  DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { clipRestore(); then() }
  DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
    clipRestore()
    clipDepth -= 1
    if clipDepth == 0 { clipSaved = [] }
  }
}
// Our own write (a user's pick) during a guard is the new state to keep.
func clipRefresh() { if clipDepth > 0 { clipSave() } }

// MARK: console and network rings

final class LogHandler: NSObject, WKScriptMessageHandler {
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    guard let t = tabsById.values.first(where: { $0.web === m.webView }), let b = m.body as? [String: Any] else { return }
    // The page can post here too, so every field is checked; its entries are page data either way.
    func str(_ k: String) -> Any { (b[k] as? String).map { String($0.prefix(2048)) } ?? NSNull() }
    if b["k"] as? String == "s" { t.heard += 1; return } // a request starts; the ring gets it when it ended
    if b["k"] as? String == "c" {
      let level = b["level"] as? String ?? ""
      t.record(&t.consoleRing, ["level": ["log", "info", "warn", "error", "debug", "exception"].contains(level) ? level : "log",
                                "text": String((b["text"] as? String ?? "").prefix(2048)), "source": String((b["source"] as? String ?? "").prefix(2048)),
                                "time": num(b["time"]) ?? Date().timeIntervalSince1970 * 1000])
    } else {
      t.record(&t.networkRing, ["method": str("method"), "url": String((b["url"] as? String ?? "").prefix(2048)), "status": (b["status"] as? NSNumber).map { $0.intValue } ?? NSNull(),
                                "type": String((b["type"] as? String ?? "other").prefix(64)), "failed": str("failed")])
    }
  }
}
let logHandler = LogHandler()

// MARK: requests

let toolLimit: [String: Double] = ["tabs": 15, "navigate": 30, "screenshot": 15, "ax": 15, "click": 15, "type": 15, "key": 15,
                                   "form_input": 15, "scroll": 15, "get_page_text": 15, "javascript": 12, "console": 15,
                                   "network": 15, "wait": 30, "select_element": 120, "view": 15, "mark": 15]
func limit(_ j: Job) -> Double { j.tool == "wait" ? min(30, max(0, num(j.args["timeout_ms"]) ?? 10000) / 1000) : toolLimit[j.tool] ?? 15 }
func secs(_ s: Double) -> String { s == s.rounded() ? "\(Int(s))" : String(format: "%g", s) }

func agentRequest(_ c: Conn, _ m: [String: Any]) {
  let tool = m["tool"] as? String ?? ""
  let j = Job(conn: c, id: m["id"] ?? NSNull(), tool: tool, args: m["args"] as? [String: Any] ?? [:])
  guard toolLimit[tool] != nil else { j.fail("unknown tool \"\(tool)\""); return }
  if tool == "view" { view(c, j); return } // reads no tab of the caller's: it must not create its group
  let g = agentGroup(c)
  g.name = c.name
  j.group = g
  if tool == "select_element" { selectElement(g, j); return } // its wait does not hold up the queue
  g.queue.append(j)
  pump(g)
}

func pump(_ g: Group) {
  while closingSince == nil, !g.running, !g.queue.isEmpty {
    let j = g.queue.removeFirst()
    guard j.conn.open else { continue } // dropped: Rust's reconnect-and-retry must never repeat a click
    let lim = limit(j), end = j.arrived.addingTimeInterval(lim)
    guard Date() < end else { timedOut(j); continue }
    g.running = true; g.inflight += 1; g.used = Date()
    j.onDone = { g.running = false; g.inflight -= 1; g.used = Date(); g.lastDone = Date(); DispatchQueue.main.async { pump(g) } }
    DispatchQueue.main.asyncAfter(deadline: .now() + end.timeIntervalSinceNow) { if !j.done { timedOut(j) } }
    run(g, j)
  }
}

func timedOut(_ j: Job) {
  switch (j.tool, j.tab) {
  case ("navigate", let t?): j.reply(page(t))
  case ("wait", _): j.fail("text not on the page after \(Int(num(j.args["timeout_ms"]) ?? 10000)) ms")
  case ("javascript", let t?): runaway(t, j)
  default: j.fail("\(j.tool) timed out after \(secs(limit(j))) s")
  }
}

func page(_ t: Tab) -> [String: Any] { ["url": t.web.url?.absoluteString ?? "", "title": t.web.title ?? ""] }

func agentURLOK(_ u: String) -> Bool {
  let l = u.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  return l == "about:blank" || l.hasPrefix("http://") || l.hasPrefix("https://") || l.hasPrefix("data:")
}
let urlRefused = "agents may open http, https, about:blank and data: pages only"
func agentURL(_ u: String) -> URL? { agentURLOK(u) ? URL(string: u.trimmingCharacters(in: .whitespacesAndNewlines)) : nil }

func run(_ g: Group, _ j: Job) {
  let a = j.args
  if j.tool == "tabs" { tabsTool(g, j); return }
  let t: Tab
  if let id = a["drive"] as? String { // the person's tab, taken with herdr-panel take (Rust routed it; the map must agree)
    guard driveAllowed(g, id) else { j.fail(driveRefused); return }
    guard let x = groups["user"]?.tabs.first(where: { $0.id == id }) else { j.fail(driveGone(id)); return }
    t = x
  } else if let n = a["tab"] as? NSNumber {
    guard let x = g.tabs.first(where: { $0.num == n.intValue }) else { j.fail("no tab \(n.intValue); call tabs to list them"); return }
    t = x
  } else {
    guard let x = g.active else { j.fail("no tab is open"); return }
    t = x
  }
  j.tab = t
  if acts.contains(j.tool) {
    if let why = pausedReason(t, g) { j.fail(why); return }
    tryComes(t, g, j) { act(t, g, j) }
  } else if j.tool == "mark", let why = stoppedReason(t, g, j) { j.fail(why) // drawing needs the same permission, but is no try
  } else { act(t, g, j) }
}

func act(_ t: Tab, _ g: Group, _ j: Job) {
  let a = j.args
  if ["ax", "screenshot", "get_page_text"].contains(j.tool) { t.looked = ms(Date()) }
  if a["drive"] != nil { cursorBegin(t, j) }
  if ["click", "key", "type", "form_input", "javascript"].contains(j.tool) { clipBegin(); j.guarded = true }
  switch j.tool {
  case "navigate": navigate(t, j)
  case "screenshot": screenshot(t, j)
  case "ax": lib(t, j, "ax", ["root": a["root"] ?? NSNull(), "boxes": a["boxes"] as? Bool ?? false])
  case "click": click(t, j)
  case "type": lib(t, j, "type", ["ref": a["ref"] ?? NSNull(), "text": a["text"] as? String ?? "", "clear": a["clear"] as? Bool ?? false])
  case "key": keys(t, j)
  case "form_input": lib(t, j, "form", ["ref": a["ref"] ?? NSNull(), "value": a["value"] ?? NSNull()])
  case "scroll": lib(t, j, "scroll", ["ref": a["ref"] ?? NSNull(), "x": a["x"] ?? NSNull(), "y": a["y"] ?? NSNull(), "dx": num(a["dx"]) ?? 0, "dy": num(a["dy"]) ?? 0])
  case "get_page_text": lib(t, j, "text", [:])
  case "javascript": javascript(t, j)
  case "console": j.reply(["entries": t.consoleRing]); if a["clear"] as? Bool == true { t.consoleRing = [] }
  case "network": j.reply(["entries": t.networkRing]); if a["clear"] as? Bool == true { t.networkRing = [] }
  case "wait": waitText(t, j)
  case "mark": drawMarks(t, g, j)
  default: j.fail("unknown tool \"\(j.tool)\"")
  }
}

// Runs one agentLib function in the private world; its {error} becomes the request's error.
func lib(_ t: Tab, _ fn: String, _ a: [String: Any], _ done: @escaping (Result<[String: Any], Failure>) -> Void) {
  t.web.callAsyncJavaScript(agentLib, arguments: ["fn": fn, "A": a, "base": t.nextRef], in: nil, in: agentWorld) { r in
    switch r {
    case .failure(let e): done(.failure(Failure(jsMessage(e))))
    case .success(let v):
      guard let s = v as? String, let d = s.data(using: .utf8), var o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else {
        done(.failure(Failure("the page gave no answer"))); return
      }
      if let n = o.removeValue(forKey: "next") as? NSNumber { t.nextRef = max(t.nextRef, n.intValue) }
      if let e = o["error"] as? String { done(.failure(Failure(e))) } else { done(.success(o)) }
    }
  }
}
func lib(_ t: Tab, _ j: Job, _ fn: String, _ a: [String: Any]) {
  lib(t, fn, a) { r in switch r { case .success(let o): j.reply(o); case .failure(let e): j.fail(e.msg) } }
}

// A private-world round trip: WebKit sends queued input events one by one, so n of these mean n events were handled.
func barrier(_ t: Tab, _ n: Int, _ done: @escaping () -> Void) {
  guard n > 0 else { done(); return }
  t.web.callAsyncJavaScript("return 0", arguments: [:], in: nil, in: agentWorld) { _ in barrier(t, n - 1, done) }
}

// MARK: tabs and navigation

func tabsTool(_ g: Group, _ j: Job) {
  let a = j.args
  let id = (a["id"] as? NSNumber)?.intValue
  switch a["action"] as? String ?? "list" {
  case "list": break
  case "new":
    if let no = replacesPaused(g) { j.fail(no); return }
    guard g.tabs.count < 9 else { j.fail("At most 9 tabs"); return }
    var url: URL?
    if let u = a["url"] as? String { guard let x = agentURL(u) else { j.fail(urlRefused); return }; url = x }
    let t = openTab(g)
    if let u = url { t.web.load(URLRequest(url: u)) } else { loadBlank(t) }
    activate(t)
  case "close":
    let n = id ?? g.active?.num ?? 0
    guard let t = g.tabs.first(where: { $0.num == n }) else { j.fail("no tab \(n)"); return }
    if let p = pausedNow(t) { j.fail(refuse(p, t, g)); return }
    closeTab(t)
  case "select":
    guard let n = id else { j.fail("id is required"); return }
    guard let t = g.tabs.first(where: { $0.num == n }) else { j.fail("no tab \(n)"); return }
    if t !== g.active, let no = replacesPaused(g) { j.fail(no); return }
    clipBegin(); j.guarded = true
    activate(t)
  case let x: j.fail("action must be list, new, close or select, not \"\(x)\""); return
  }
  j.reply(g.tabs.map { ["id": $0.num, "title": $0.web.title ?? "", "url": $0.web.url?.absoluteString ?? "", "active": $0 === g.active] })
}

// Answers once the load finished or failed, or a same-document change happened; at 30 s `timedOut` answers.
func navigate(_ t: Tab, _ j: Job) {
  let w = t.web
  let start: () -> WKNavigation?
  if let s = j.args["url"] as? String {
    guard let u = agentURL(s) else { j.fail(urlRefused); return }
    start = { w.load(URLRequest(url: u)) }
  } else {
    switch j.args["action"] as? String {
    case "back"?: guard w.canGoBack else { j.fail("no page to go back to"); return }; start = { w.goBack() }
    case "forward"?: guard w.canGoForward else { j.fail("no page to go forward to"); return }; start = { w.goForward() }
    case "reload"?: start = { w.reload() }
    default: j.fail("give url, or action \"back\" | \"forward\" | \"reload\""); return
    }
  }
  // WebKit may send the title after didFinish: a round trip to the page lets it arrive before the answer reads it.
  let wait = NavWait(from: w.url) { failed in barrier(t, 1) { var d = page(t); if let f = failed { d["failed"] = f }; j.reply(d) } }
  t.navWait = wait
  wait.nav = start()
}

/// One pixel per CSS px, or with `onScreen` as many as the page takes on the person's display. What lies over the page (the
/// cursor) is not in it: a view of ours that should be, is drawn right after `img.draw`.
func screenshot(_ t: Tab, _ j: Job, onScreen: Bool = false, _ done: (([String: Any]) -> Void)? = nil) {
  let w = t.web, b = w.bounds
  let cfg = WKSnapshotConfiguration()
  cfg.rect = b
  let z = onScreen ? 1 / (w.window?.backingScaleFactor ?? 1) : max(0.1, w.pageZoom)
  let W = Int((b.width / z).rounded()), H = Int((b.height / z).rounded())
  cfg.snapshotWidth = NSNumber(value: Double(W))
  w.takeSnapshot(with: cfg) { img, err in
    // Snapshots come at the screen's scale even with snapshotWidth: draw again at the size wanted.
    guard let img = img, W > 0, H > 0, let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: W, pixelsHigh: H, bitsPerSample: 8, samplesPerPixel: 4,
                                                                    hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else {
      j.fail("screenshot failed: \(err?.localizedDescription ?? "no image")"); return
    }
    rep.size = NSSize(width: W, height: H)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current?.imageInterpolation = .high
    img.draw(in: NSRect(x: 0, y: 0, width: W, height: H), from: .zero, operation: .copy, fraction: 1)
    if onScreen, let l = t.marks, let cg = NSGraphicsContext.current?.cgContext { // the agents' own pictures leave the marks out
      cg.translateBy(x: 0, y: CGFloat(H)); cg.scaleBy(x: CGFloat(W) / b.width, y: -CGFloat(H) / b.height)
      NSGraphicsContext.current = NSGraphicsContext(cgContext: cg, flipped: true)
      l.draw(l.bounds)
    }
    NSGraphicsContext.restoreGraphicsState()
    guard let png = rep.representation(using: .png, properties: [:]) else { j.fail("screenshot failed: no PNG"); return }
    let d: [String: Any] = ["data": png.base64EncodedString(), "w": W, "h": H, "mimeType": "image/png"]
    if let done = done { done(d) } else { j.reply(d) }
  }
}

// MARK: input: the view's own event methods, never window.sendEvent or CGEvents, and never a key window

func modFlags(_ bits: Int) -> NSEvent.ModifierFlags {
  var f: NSEvent.ModifierFlags = []
  if bits & 1 != 0 { f.insert(.option) }
  if bits & 2 != 0 { f.insert(.control) }
  if bits & 4 != 0 { f.insert(.command) }
  if bits & 8 != 0 { f.insert(.shift) }
  return f
}

// The pick takes trusted clicks and Escape: an agent's would pick (or cancel) for the user, so they wait until it ends.
func pickingOn(_ t: Tab) -> Bool { pickActive && pickTab === t }
let pickRefused = "the user is selecting an element in this tab (Select is on): clicks and keys are refused until the pick ends"

// NSEvent's factory takes no button number and WebKit reads it: a middle click must say 2.
final class MiddleButtonEvent: NSEvent { override var buttonNumber: Int { 2 } }

func click(_ t: Tab, _ j: Job) {
  let a = j.args
  let button = a["button"] as? String ?? "left"
  let clicks = max(1, min(3, (a["clicks"] as? NSNumber)?.intValue ?? 1))
  let flags = modFlags((a["mods"] as? NSNumber)?.intValue ?? 0)
  let go: (Double, Double) -> Void = { x, y in
    guard !pickingOn(t) else { j.fail(pickRefused); return }
    if let g = j.group, let why = stoppedReason(t, g, j) { j.fail(why); return } // finding the ref took a moment
    let w = t.web
    w.noMenuUntil = Date().addingTimeInterval(limit(j) + 0.5) // a hung page's barrier never ends: the menu must come back
    let z = max(0.1, w.pageZoom) // CSS px to view points: a user tab in mobile view is zoomed
    let p = w.convert(NSPoint(x: x * z, y: y * z), to: nil) // WKWebView is flipped: CSS y goes down, like the view's
    if j.args["drive"] != nil { cursorMove(t, x * z, y * z) }
    let wn = w.window?.windowNumber ?? 0
    var ts = ProcessInfo.processInfo.systemUptime
    let (down, up): (NSEvent.EventType, NSEvent.EventType) = button == "right" ? (.rightMouseDown, .rightMouseUp) : button == "middle" ? (.otherMouseDown, .otherMouseUp) : (.leftMouseDown, .leftMouseUp)
    func ev(_ type: NSEvent.EventType, _ n: Int) -> NSEvent? {
      ts += 0.01
      let e = NSEvent.mouseEvent(with: type, location: p, modifierFlags: flags, timestamp: ts, windowNumber: wn, context: nil, eventNumber: 0, clickCount: n, pressure: type == down ? 1 : 0)
      if let e = e, button == "middle", type != .mouseMoved, object_getClass(e) == NSEvent.self { object_setClass(e, MiddleButtonEvent.self) }
      return e
    }
    if let e = ev(.mouseMoved, 0) { w.mouseMoved(with: e) }
    for n in 1...clicks {
      guard let d = ev(down, n), let u = ev(up, n) else { continue }
      switch button {
      case "right": w.rightMouseDown(with: d); w.rightMouseUp(with: u)
      case "middle": w.otherMouseDown(with: d); w.otherMouseUp(with: u)
      default: w.mouseDown(with: d); w.mouseUp(with: u)
      }
    }
    barrier(t, 1 + 2 * clicks) { w.noMenuUntil = Date().addingTimeInterval(0.5); j.reply(["x": x, "y": y]) }
  }
  if let r = a["ref"] {
    lib(t, "point", ["ref": r]) { res in
      switch res {
      case .success(let o): go(num(o["x"]) ?? 0, num(o["y"]) ?? 0)
      case .failure(let e): j.fail(e.msg)
      }
    }
  } else if let x = num(a["x"]), let y = num(a["y"]) { go(x, y) }
  else { j.fail("give ref, or x and y (viewport CSS px, as in the screenshot)") }
}

// The mac virtual key for each DOM `code` herdr-browser sends (keys::named_key and char_code).
let keyCodes: [String: UInt16] = [
  "KeyA": 0x00, "KeyS": 0x01, "KeyD": 0x02, "KeyF": 0x03, "KeyH": 0x04, "KeyG": 0x05, "KeyZ": 0x06, "KeyX": 0x07, "KeyC": 0x08,
  "KeyV": 0x09, "KeyB": 0x0B, "KeyQ": 0x0C, "KeyW": 0x0D, "KeyE": 0x0E, "KeyR": 0x0F, "KeyY": 0x10, "KeyT": 0x11, "KeyO": 0x1F,
  "KeyU": 0x20, "KeyI": 0x22, "KeyP": 0x23, "KeyL": 0x25, "KeyJ": 0x26, "KeyK": 0x28, "KeyN": 0x2D, "KeyM": 0x2E,
  "Digit1": 0x12, "Digit2": 0x13, "Digit3": 0x14, "Digit4": 0x15, "Digit6": 0x16, "Digit5": 0x17, "Digit9": 0x19, "Digit7": 0x1A,
  "Digit8": 0x1C, "Digit0": 0x1D, "Equal": 0x18, "Minus": 0x1B, "BracketRight": 0x1E, "BracketLeft": 0x21, "Quote": 0x27,
  "Semicolon": 0x29, "Backslash": 0x2A, "Comma": 0x2B, "Slash": 0x2C, "Period": 0x2F, "Backquote": 0x32, "Space": 0x31,
  "Enter": 0x24, "Tab": 0x30, "Backspace": 0x33, "Escape": 0x35, "Delete": 0x75, "Home": 0x73, "PageUp": 0x74, "End": 0x77,
  "PageDown": 0x79, "ArrowLeft": 0x7B, "ArrowRight": 0x7C, "ArrowDown": 0x7D, "ArrowUp": 0x7E,
]
func fn(_ c: Int) -> String { String(UnicodeScalar(UInt16(c)).map(Character.init) ?? " ") }
let namedChars: [String: String] = [
  "Enter": "\r", "Tab": "\t", "Escape": "\u{1b}", "Backspace": "\u{7f}", "Delete": fn(NSDeleteFunctionKey),
  "ArrowUp": fn(NSUpArrowFunctionKey), "ArrowDown": fn(NSDownArrowFunctionKey), "ArrowLeft": fn(NSLeftArrowFunctionKey),
  "ArrowRight": fn(NSRightArrowFunctionKey), "Home": fn(NSHomeFunctionKey), "End": fn(NSEndFunctionKey),
  "PageUp": fn(NSPageUpFunctionKey), "PageDown": fn(NSPageDownFunctionKey),
]

enum Chord { case selectAll, undo, redo }
// An agent's keyDown, remembered until WebKit hands it back as unused (HerdrApp.sendEvent).
final class AgentKey {
  let event: NSEvent
  weak var web: WKWebView?
  let chord: Chord?
  let at = Date()
  init(_ e: NSEvent, _ w: WKWebView, _ c: Chord?) { event = e; web = w; chord = c }
  // The page did not take an editing chord: do what the Edit menu would, on this view only.
  func unused() {
    guard let w = web, let c = chord else { return }
    switch c {
    case .selectAll: w.selectAll(nil)
    case .undo: w.undoManager?.undo()
    case .redo: w.undoManager?.redo()
    }
  }
}
var agentKeys: [AgentKey] = []

func keys(_ t: Tab, _ j: Job) {
  let ks = (j.args["keys"] as? [[String: Any]]) ?? []
  for k in ks { // a second check behind herdr-browser's
    let key = k["key"] as? String ?? "", code = k["code"] as? String ?? "", mods = (k["mods"] as? NSNumber)?.intValue ?? 0
    if mods & 6 != 0 && (["KeyC", "KeyV", "KeyX"].contains(code) || ["c", "v", "x"].contains(key.lowercased())) {
      j.fail("\"\(key)\" with cmd/ctrl is paste, copy or cut, which agents may not use: it touches the user's clipboard. Use browser_type to enter text."); return
    }
  }
  func press(_ i: Int) {
    guard i < ks.count else { j.reply([String: Any]()); return }
    guard !pickingOn(t) else { j.fail(pickRefused); return }
    if let g = j.group, let why = stoppedReason(t, g, j) {
      j.fail(i == 0 ? why : why.replacingOccurrences(of: "Nothing was done.", with: "\(i) of \(ks.count) keys were pressed, the rest were not.")); return
    }
    let k = ks[i], w = t.web
    let key = k["key"] as? String ?? "", code = k["code"] as? String ?? "", mods = (k["mods"] as? NSNumber)?.intValue ?? 0
    var flags = modFlags(mods)
    let chars = namedChars[key] ?? k["text"] as? String ?? ""
    if namedChars[key] != nil && !["Enter", "Tab", "Escape", "Backspace"].contains(key) { flags.formUnion(key.hasPrefix("Arrow") ? [.function, .numericPad] : [.function]) }
    let lower = key.lowercased()
    let chord: Chord? = mods & 4 == 0 ? nil : lower == "a" ? .selectAll : lower == "z" ? (mods & 8 != 0 ? .redo : .undo) : lower == "y" ? .redo : nil
    let now = ProcessInfo.processInfo.systemUptime
    let wn = w.window?.windowNumber ?? 0
    func ev(_ type: NSEvent.EventType, _ ts: Double) -> NSEvent? {
      NSEvent.keyEvent(with: type, location: .zero, modifierFlags: flags, timestamp: ts, windowNumber: wn, context: nil, characters: chars,
                       charactersIgnoringModifiers: chars.lowercased(), isARepeat: false, keyCode: keyCodes[code] ?? 0)
    }
    guard let d = ev(.keyDown, now), let u = ev(.keyUp, now + 0.03) else { press(i + 1); return }
    agentKeys.removeAll { Date().timeIntervalSince($0.at) > 120 } // a page that hung hands them back late: not the person's
    agentKeys.append(AgentKey(d, w, chord)); agentKeys.append(AgentKey(u, w, nil))
    w.keyDown(with: d); w.keyUp(with: u)
    barrier(t, 2) { press(i + 1) }
  }
  press(0)
}

// MARK: javascript, wait

func javascript(_ t: Tab, _ j: Job) {
  let code = j.args["code"] as? String ?? ""
  let live = { !j.done && t.onTerminate == nil } // a killed runaway's error is not the answer
  // An expression or statements? Asked in the agent's world, where the page cannot reach, and without running the code
  // (the function is never called). Then it runs once, in that form: no error, the page's own included, runs it again.
  let probe = "return typeof (async function () { return (" + code + "\n) })"
  t.web.callAsyncJavaScript(probe, arguments: [:], in: nil, in: agentWorld) { r in
    guard live() else { return }
    if let g = j.group, let why = stoppedReason(t, g, j) { j.fail(why); return }
    switch r {
    case .success: expression()
    case .failure(let e):
      let msg = jsMessage(e)
      if msg.hasPrefix("SyntaxError") { statements() } else { j.fail(msg) }
    }
  }
  func expression() {
    let body = "try { return {v: JSON.stringify(await (" + code + "\n))} } catch (e) { return {e: String(e)} }"
    t.web.callAsyncJavaScript(body, arguments: [:], in: nil, in: .page) { r in
      guard live() else { return }
      switch r {
      case .success(let v):
        let o = v as? [String: Any] ?? [:]
        if let e = o["e"] as? String { j.fail(e); return }
        guard let s = o["v"] as? String, let d = s.data(using: .utf8) else { j.reply(NSNull()); return }
        j.reply((try? JSONSerialization.jsonObject(with: d, options: [.fragmentsAllowed])) ?? NSNull())
      case .failure(let e): j.fail(jsMessage(e))
      }
    }
  }
  func statements() {
    t.web.evaluateJavaScript(code, in: nil, in: .page) { r in
      guard live() else { return }
      switch r {
      case .success(let v):
        if v is NSNull { j.reply(NSNull()) } else if JSONSerialization.isValidJSONObject([v]) { j.reply(v) } else { j.fail("unsupported result type") }
      case .failure(let e):
        if (e as NSError).domain == WKError.errorDomain, (e as NSError).code == WKError.javaScriptResultTypeIsUnsupported.rawValue { j.reply(NSNull()) } // undefined
        else { j.fail(jsMessage(e)) }
      }
    }
  }
}

// A script still running at the deadline wedges its view, and a discarded view leaves its web process spinning, so
// the process is killed and the tab reloads. Only when no other tab shares that process; else it is killed once the
// last tab in it closes (`tabGone`).
var wedgedPids = Set<pid_t>()
func runaway(_ t: Tab, _ j: Job) {
  guard let pid = webPid(t.web), !tabsById.values.contains(where: { $0 !== t && webPid($0.web) == pid }) else {
    if let p = webPid(t.web) { wedgedPids.insert(p) }
    j.fail("javascript did not finish in 12 s and is still running; close the tab with browser_tabs"); return
  }
  let answer = { j.fail("javascript did not finish in 12 s; the tab was stopped and reloaded") }
  t.onTerminate = answer
  kill(pid, SIGKILL)
  DispatchQueue.main.asyncAfter(deadline: .now() + 5) { if t.onTerminate != nil { t.onTerminate = nil; t.web.reload(); answer() } }
}

// After tabs closed (already out of `tabsById`): a wedged process no tab is left in is killed. `pid` is read from the
// closed view itself, so it is always a web process of ours.
func tabGone(_ pid: pid_t?) {
  guard let p = pid, wedgedPids.contains(p), !tabsById.values.contains(where: { webPid($0.web) == p }) else { return }
  wedgedPids.remove(p)
  kill(p, SIGKILL)
}

func waitText(_ t: Tab, _ j: Job) {
  let text = j.args["text"] as? String ?? ""
  func poll() {
    guard !j.done else { return }
    t.web.callAsyncJavaScript("return !!document.body && document.body.innerText.includes(text)", arguments: ["text": text], in: nil, in: agentWorld) { r in
      if case .success(let v) = r, (v as? Bool) == true { j.reply(["found": true]); return }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { poll() }
    }
  }
  poll()
}

// MARK: select_element (§6): the user picks in the panel, the element goes to the agent

func selectElement(_ g: Group, _ j: Job) {
  guard Date() < leaseUntil else { j.fail("select_element needs the herdr Browser panel open: the user picks the element there"); return }
  guard g.id == shownGroup, let cur = current else {
    j.fail("select_element needs the herdr Browser panel to show your tabs; it shows another browser now (it follows the herdr tab the user looks at)"); return
  }
  if let p = pausedNow(cur) { j.fail(refuse(p, cur, g)); return }
  g.inflight += 1; g.used = Date()
  j.onDone = { g.inflight -= 1; g.used = Date(); g.lastDone = Date() }
  if pickWaiters.isEmpty { toPanels(["ev": "selecting", "on": true, "agent": j.conn.name], legacy: false) }
  pickWaiters.append(j)
  DispatchQueue.main.asyncAfter(deadline: .now() + 120) {
    guard !j.done else { return }
    pickWaiters.removeAll { $0 === j }
    j.fail("no element was picked within 120 s")
    waiterGone(turnOff: true)
  }
  if !pickActive {
    pickByAgent = true
    setPick(cur, true) { ok in
      guard !ok, !j.done else { return }
      pickActive = false
      pickWaiters.removeAll { $0 === j }
      j.fail("Select element could not start")
      waiterGone(turnOff: false)
    }
  }
}

// MARK: view (§8): what the user sees in the panel, on a tab the user pointed at. Read-only: no input, no script.

/// Where the page is, for `herdr-panel shot`, in points from the top left of Herdr's window: `page` the web view (inset in
/// mobile view), `clip` our window, the part of it on screen, `bg` its colour around the page, `herdr` Herdr's window, `tab`
/// which tab it is, as the panel names it, `changed` when the panel last showed something else (ms). Nil while the page is not on screen; a hidden tab has none.
func pagePlace(_ t: Tab) -> [String: Any]? {
  guard winShown, t.web.window === win, let h = herdrWindow()?.bounds, let c = win.contentView else { return nil }
  let screenH = NSScreen.screens.first?.frame.height ?? 0
  noteShown()
  func box(_ r: NSRect) -> [String: Double] {
    let s = win.convertToScreen(c.convert(r, to: nil))
    return ["x": s.minX - h.minX, "y": screenH - s.maxY - h.minY, "w": s.width, "h": s.height]
  }
  return ["page": box(t.web.frame), "clip": box(c.bounds), "bg": hexOf(win.backgroundColor), "tab": pauseKey(t), "changed": shownChanged, "herdr": ["w": h.width, "h": h.height]]
}

/// When what the panel shows, or whether agents may see it, last changed: another tab, page or address, or the sharing. A page
/// shown for a moment between two views leaves its mark here; `herdr-panel shot` compares.
var shownChanged = ms(Date()), shownKey = ""
func noteShown() {
  let key = [shownGroup, current?.id ?? "", current?.web.url?.absoluteString ?? "", current?.committedURL?.absoluteString ?? "", current.map(userVisible) == true ? "1" : ""].joined(separator: "\n")
  if key != shownKey { shownKey = key; shownChanged = max(ms(Date()), shownChanged + 1) }
}

var viewing = 0 // in flight: a closing panel waits for them too
func view(_ c: Conn, _ j: Job) {
  guard Date() < leaseUntil else { j.fail("view needs the herdr Browser panel open: it shows what the user sees there"); return }
  guard shownGroup == "user" || shownGroup == c.group else {
    j.fail("the Browser panel shows another agent's tabs now; view shows only the user's tabs or your own"); return
  }
  guard let cur = current, cur.web.url != nil else { j.fail("the Browser panel shows no page"); return }
  guard let url = loaded(cur) else { j.fail("the page is loading; call browser_view again"); return }
  let own = shownGroup == c.group // an agent's own tabs need no session: it can screenshot them anyway
  if !own {
    guard siteHost(url) != nil else { j.fail("the Browser panel shows no web page"); return }
    guard userVisible(cur) else {
      j.fail("the user has not pointed at this tab; ask them to pick something with Select in the Browser panel (it lets agents see that tab for 15 minutes)"); return
    }
  }
  let placed = j.args["place"] as? Bool == true, at = placed ? pagePlace(cur) : nil
  if placed && at == nil { j.fail("the page in the Browser panel is not on screen now"); return }
  viewing += 1
  j.onDone = { viewing -= 1 }
  DispatchQueue.main.asyncAfter(deadline: .now() + limit(j)) { if !j.done { timedOut(j) } }
  var extra: [String: Any] = ["url": url.absoluteString, "title": cur.web.title ?? "", "own": own]
  if let p = cur.pick { extra["pick"] = ["xml": p.xml, "url": p.url, "at": ms(p.at)] }
  if let at = at { extra["place"] = at }
  screenshot(cur, j, onScreen: placed) { d in
    // The panel moved on while the snapshot was taken: the picture may be of a page agents may no longer see.
    guard current === cur, loaded(cur) == url, own || userVisible(cur) else { j.fail("the page in the Browser panel changed; call view again"); return }
    if placed, at! as NSDictionary != pagePlace(cur) as NSDictionary? { j.fail("the page in the Browser panel moved; call view again"); return }
    j.reply(d.merging(extra) { $1 })
  }
}

// MARK: the pause (PROTOCOL.md §10; the rules are panel/lib/owners.js, "the pause")

/// Tools that act on a tab: a pause refuses them. The others only read or wait.
let acts: Set<String> = ["navigate", "click", "type", "key", "form_input", "scroll", "javascript"]
/// This run of herdr-web. An own tab's id starts again at a1 in the next run, so a pause of another run is not this tab's.
let helperId = (0..<8).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
struct Pause { let at: Int; var stuck = false; var tried: String? }
/// Our own stop, from the person's click until the map answers. `ask`: its report. `refused`: the agents refused by it.
struct Stop { let at: Int; let ask: [String: Any]; var refused: [String] = []; var shown = false; var files: [URL] = [] }
var stepped: [String: Stop] = [:] // by pause key
var filedRefusals = Set<String>()
var lastOwners: [String: Any] = [:]

/// panel-header's map now; the last good one while the file is missing or broken, so that never ends a pause.
func ownersMap() -> [String: Any] {
  if let d = try? Data(contentsOf: webDir.deletingLastPathComponent().appendingPathComponent("panel/owners.json")),
     let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any], o["tabs"] is [String: Any], o["quests"] is [String: Any] { lastOwners = o }
  return lastOwners
}
func pauseKey(_ t: Tab) -> String { t.agent ? "browser-agent:\(t.group?.id ?? ""):\(t.id)" : t.id }
func clearedAt(_ o: [String: Any], _ key: String) -> Int { ((o["cleared"] as? [String: Any])?[key] as? NSNumber)?.intValue ?? 0 }

/// The map's pause on this tab. An own tab's only when it is of this run.
func mapPause(_ o: [String: Any], _ t: Tab) -> [String: Any]? {
  guard let p = (o["paused"] as? [String: Any])?[pauseKey(t)] as? [String: Any], !t.agent || p["helper"] as? String == helperId else { return nil }
  return p
}

/// The pause on this tab now, or nil. Our own stop holds, however long, until the map answers it: from then on the map decides.
func pausedNow(_ t: Tab) -> Pause? {
  let o = ownersMap(), key = pauseKey(t)
  if let p = mapPause(o, t) {
    stepped[key]?.shown = true
    return Pause(at: (p["at"] as? NSNumber)?.intValue ?? 0, stuck: p["why"] as? String == "stuck", tried: p["tried"] as? String)
  }
  if let s = stepped[key], !s.shown, clearedAt(o, key) < s.at { return Pause(at: s.at, stuck: s.ask["why"] as? String == "stuck", tried: s.ask["tried"] as? String) }
  stepped[key] = nil
  return nil
}

/// Files our own stop again every 2 s until the map answers it: a header that was away, or lost the first file, still reads
/// it. The refusals the map lacks go after it, or Continue would not wake those agents.
func remind(_ t: Tab, _ key: String, _ at: Int) {
  DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak t] in
    guard let s = stepped[key], s.at == at else { return }
    guard let t = t, tabsById[t.id] === t, pausedNow(t) != nil else { stepped[key] = nil; return }
    let p = mapPause(ownersMap(), t)
    let woken = (p?["held"] as? [[String: Any]] ?? []).filter { $0["refused"] as? Bool == true }.compactMap { $0["by"] as? String }
    let now = ms(Date())
    var files = s.files
    if p == nil { files.append(fileAsk(s.ask, at: at, filed: now)) }
    for term in s.refused where !woken.contains(term) { files.append(fileAsk(["op": "refused", "key": key, "terminal": term], at: now, filed: now + 1)) }
    if p != nil { stepped[key] = nil; return }
    while files.count > 10 { try? FileManager.default.removeItem(at: files.removeFirst()) } // a header that never reads them
    stepped[key]?.files = files
    remind(t, key, at)
  }
}

/// Why this agent may not put another of its tabs in front, or nil: the person sees its paused page, and may be typing in it.
func replacesPaused(_ g: Group) -> String? {
  guard g.id == shownGroup, let cur = g.active, let p = pausedNow(cur) else { return nil }
  return refuse(p, cur, g)
}

/// Why this agent may not act on the tab now, or nil. The first action after a pause ended is refused once, unless the
/// agent read the page since.
func pausedReason(_ t: Tab, _ g: Group) -> String? {
  if let p = pausedNow(t) { return refuse(p, t, g) }
  guard clearedAt(ownersMap(), pauseKey(t)) > t.looked else { return nil }
  t.looked = ms(Date())
  return "The pause on this tab is over, and the page may have changed. Nothing was done: read the page again (browser_read_page) before you act."
}

/// Why a request that waited a moment may not act any more: the person took the tab back, or paused it.
func stoppedReason(_ t: Tab, _ g: Group, _ j: Job) -> String? {
  if let id = j.args["drive"] as? String, !driveAllowed(g, id) { return driveRefused }
  return pausedReason(t, g)
}

/// owners.js isPaused's text, word for word. The refusal is reported, once per pause and agent: then Continue wakes it.
func refuse(_ p: Pause, _ t: Tab, _ g: Group) -> String {
  if let term = g.terminal, filedRefusals.insert("\(term)|\(pauseKey(t))|\(p.at)").inserted {
    let at = max(ms(Date()), p.at + 1) // sorts after the pause's own file
    fileAsk(["op": "refused", "key": pauseKey(t), "terminal": term], at: at, filed: at)
    stepped[pauseKey(t)]?.refused.append(term)
  }
  let why = p.stuck ? "Paused as stuck: \(p.tried.map { "\($0), and nothing changed" } ?? "the last actions changed nothing")." : "Paused: the person stepped in on this tab."
  return "\(why) Nothing was done. Do not retry and do not work around it: end your turn and wait until the person presses Continue (you get a message). Then read the page again before you act\(p.stuck ? ", and try something else" : "; it may have changed")."
}

/// The person clicked or typed in this tab: an agent that uses it stops now. Its own tab, or the person's tab it drives.
func stepIn(_ t: Tab) {
  guard pausedNow(t) == nil else { return }
  let key = pauseKey(t), at = ms(Date())
  var ask: [String: Any] = ["op": "pause", "key": key, "why": "person"]
  if t.agent {
    guard let term = t.group?.terminal else { return } // no terminal, no bar: nobody could press Continue
    ask["terminal"] = term; ask["helper"] = helperId
  } else {
    guard let e = (ownersMap()["tabs"] as? [String: Any])?[key] as? [String: Any], let d = e["driver"] as? String, d != "user" else { return }
  }
  stop(t, key, at, ask)
}
/// Stops the agents on this tab now, and reports it until the map answers.
func stop(_ t: Tab, _ key: String, _ at: Int, _ ask: [String: Any]) {
  stepped[key] = Stop(at: at, ask: ask)
  setMarks(t, []) // the bar has no Clear marks while it is paused
  fileAsk(ask, at: at, filed: at)
  remind(t, key, at)
}

// MARK: stuck: three tries in a row that change nothing (owners.js tryBegin, tryRan and TRY_ELSE; keep them the same)

/// One agent's tries on one tab since the last change. `run`: [word, act]; `once`: acts that may run once more after
/// Continue; `no`: acts that did and changed nothing again. `mark`, `heard`, `at`: how the tab was when the last one came, and when.
struct Tries { var run: [[String]] = []; var once: [String] = []; var no: [String] = []; var mark: String?; var heard = 0; var at = 0 }
let tryWord = ["navigate": "page load", "click": "click", "type": "text input", "form_input": "text input", "key": "key press", "scroll": "scroll", "javascript": "script"]
let tryElse = "You did exactly this before and it changed nothing, again. Nothing was done. Try something else: another element, another way, or read again what is there. This action works again once something has changed."
/// A slow answer to the third try: a click on a local or near server is answered well within this. Its first 300 ms are clipEnd's.
let settle = 1.0

/// What the page looks like now (agentjs.swift H.mark), how many tabs its agent has and how many copies pages made; nil when that cannot be told: the
/// page loads, hangs, or shows what a script cannot read.
func markNow(_ t: Tab, _ done: @escaping (String?) -> Void) {
  var once = false
  let end = { (m: String?) in if !once { once = true; done(m) } }
  guard !t.web.isLoading else { end(nil); return }
  DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { end(nil) }
  lib(t, "mark", [:]) { r in
    if case .success(let o) = r, let m = o["mark"] as? String, !t.web.isLoading { end("\(m) \(t.group?.tabs.count ?? 0) \(clipWrites)") } else { end(nil) }
  }
}

/// An agent's action comes: runs `go`, or refuses it when it did the same before to no avail. Only counted where Continue can
/// wake the agent: it has a terminal, and panel-header keeps a map.
func tryComes(_ t: Tab, _ g: Group, _ j: Job, _ go: @escaping () -> Void) {
  guard let term = g.terminal, ownersMap()["tabs"] != nil else { go(); return }
  markNow(t) { m in
    guard !j.done else { return }
    guard tabsById[t.id] === t else { j.fail("the tab was closed"); return }
    if let why = stoppedReason(t, g, j) { j.fail(why); return } // looking took a moment
    var s = t.tries[term] ?? Tries()
    if m == nil || m != s.mark || t.heard != s.heard { s = Tries() }
    if clearedAt(ownersMap(), pauseKey(t)) > s.at { s.run = [] } // the person may have fixed something
    s.mark = m; s.heard = t.heard; s.at = ms(Date())
    t.tries[term] = s
    let args = j.args.filter { !["tab", "drive"].contains($0.key) }
    let act = j.tool + String(decoding: (try? JSONSerialization.data(withJSONObject: args, options: [.sortedKeys])) ?? Data(), as: UTF8.self)
    if s.no.contains(act) { j.fail(tryElse); return }
    j.ran = { r, answer in tryRan(t, g, term, j, act, r, answer) }
    go()
  }
}

/// It ran and is about to be answered with `r`. When it is the third in a row that changed nothing, also after a moment for
/// a slow change: the tab is paused, and that is the answer.
func tryRan(_ t: Tab, _ g: Group, _ term: String, _ j: Job, _ act: String, _ r: [String: Any], _ answer: @escaping ([String: Any]) -> Void) {
  let tool = j.tool
  guard var s = t.tries[term], tabsById[t.id] === t else { answer(r); return }
  if tool == "form_input", (r["data"] as? [String: Any])?["same"] as? Bool == true { answer(r); return } // the field held it already: no try
  if tool == "javascript", let v = r["data"], !(v is NSNull) { t.tries[term] = nil; answer(r); return } // it told the agent something
  if tool == "navigate" { s.heard = t.heard } // its own requests; the page they brought is compared
  if s.once.contains(act) {
    s.once.removeAll { $0 == act }; s.no.append(act)
    t.tries[term] = s; answer(r); return
  }
  s.run.append([tryWord[tool] ?? "action", act])
  t.tries[term] = s
  guard s.run.count >= 3 else { answer(r); return }
  let end = Date().addingTimeInterval(settle - 0.3)
  func look() {
    markNow(t) { m in
      if let id = j.args["drive"] as? String, !driveAllowed(g, id) { // taken back meanwhile: nothing to pause
        t.tries[term] = nil; answer(["ok": false, "error": driveRefused + ". The last action ran."]); return
      }
      guard m != nil, m == s.mark, t.heard == s.heard, tabsById[t.id] === t else { t.tries[term] = nil; answer(r); return }
      if Date() < end { DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { look() }; return }
      let word = Set(s.run.map { $0[0] }).count == 1 ? s.run[0][0] : "action"
      let all = s.once + s.no + s.run.map { $0[1] }
      s.once = all.enumerated().filter { all.firstIndex(of: $1) == $0 }.map { $1 }; s.no = []; s.run = []
      t.tries[term] = s
      guard pausedNow(t) == nil else { answer(r); return } // the person was faster
      let tried = "3 \(word)\(word.hasSuffix("s") ? "es" : "s")", key = pauseKey(t), at = ms(Date())
      stop(t, key, at, ["op": "pause", "key": key, "why": "stuck", "tried": tried, "terminal": term].merging(t.agent ? ["helper": helperId] : [:]) { $1 })
      let why = refuse(Pause(at: at, stuck: true, tried: tried), t, g)
      answer(["ok": false, "error": why.replacingOccurrences(of: "Nothing was done.", with: "The last one ran too.")])
    }
  }
  look()
}

/// A request file for panel-header, as guard.mjs writeAskFile writes it. at: the report's own time; filed: the file name's.
@discardableResult func fileAsk(_ ask: [String: Any], at: Int, filed: Int) -> URL {
  let dir = webDir.deletingLastPathComponent().appendingPathComponent("panel/ask")
  try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
  let name = String(format: "%014ld-%08x.json", filed, UInt32.random(in: 0...UInt32.max))
  if let d = try? JSONSerialization.data(withJSONObject: ask.merging(["at": at]) { $1 }) { writeAtomic(dir.appendingPathComponent(name).path, d) }
  return dir.appendingPathComponent(name)
}

/// Tests only (--ephemeral): {type: "down"|"up"|"move"|"key", x, y (from the window's top left), key, mods} as the
/// person's own event, through the app's event path and never the system's. `testInput` keeps it from activating the app.
var testInput = false
func personInput(_ m: [String: Any]) {
  let flags = modFlags((m["mods"] as? NSNumber)?.intValue ?? 0), ts = ProcessInfo.processInfo.systemUptime
  let e: NSEvent?
  if m["type"] as? String == "key" {
    let k = m["key"] as? String ?? ""
    e = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags, timestamp: ts, windowNumber: win.windowNumber, context: nil, characters: k,
                         charactersIgnoringModifiers: k, isARepeat: false, keyCode: keyCodes["Key\(k.uppercased())"] ?? keyCodes["Digit\(k)"] ?? 0)
  } else {
    let type: NSEvent.EventType = m["type"] as? String == "down" ? .leftMouseDown : m["type"] as? String == "up" ? .leftMouseUp : .mouseMoved
    let p = NSPoint(x: num(m["x"]) ?? 0, y: win.contentView!.bounds.height - (num(m["y"]) ?? 0))
    e = NSEvent.mouseEvent(with: type, location: p, modifierFlags: flags, timestamp: ts, windowNumber: win.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 0)
  }
  testInput = true
  if let e = e { NSApp.sendEvent(e) }
  testInput = false
}

// MARK: driving the person's tab (herdr-panel take; PROTOCOL.md §9)

let driveRefused = "the side panel lists no drive of the person's tab by you now (taken back, released, or the tab closed); your tools act in your own tab: call browser_read_page there"

func driveGone(_ id: String) -> String { "the person's tab you took (\(id)) is not open in the browser now; release it (herdr-panel release \(id)), or pass tab (one of yours from browser_tabs)" }

/// True when the side panel's map (data/panel/owners.json, written by panel-header) still lists this group's terminal
/// as driving the person's tab `id` and the quest allows it. A second check behind Rust, with the same rules
/// (panel/lib/owners.js browserRoute): a map that is not panel-header's shape is no drive; the entry's quest must be one
/// the terminal is in by the quests' members.json; Off, or a Take back of any tab, in any of those quests refuses.
func driveAllowed(_ g: Group, _ id: String) -> Bool {
  let data = webDir.deletingLastPathComponent()
  guard let term = g.terminal, let d = try? Data(contentsOf: data.appendingPathComponent("panel/owners.json")),
        let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
        let tabs = o["tabs"] as? [String: Any], let quests = o["quests"] as? [String: Any],
        let e = tabs[id] as? [String: Any], let quest = e["quest"] as? String,
        e["driver"] as? String == term, e["kind"] as? String == "browser", e["mode"] as? String == "driving-yours" else { return false }
  let mine = questsOf(term, root: data.appendingPathComponent("herdr-swarm"))
  guard mine.contains(quest) else { return false }
  for q in mine {
    guard let qd = quests[q] as? [String: Any] else { continue }
    if qd["allow"] as? Bool == false { return false }
    if let taken = qd["taken"] as? [String: Any], taken.keys.contains(where: { $0.hasPrefix("\(term)|") }) { return false }
  }
  return true
}

/// The quests (folder names under data/herdr-swarm) whose members.json lists this terminal as coordinator or member.
func questsOf(_ term: String, root: URL) -> [String] {
  let dirs = (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []
  return dirs.sorted().filter { q in
    guard let d = try? Data(contentsOf: root.appendingPathComponent(q).appendingPathComponent("members.json")),
          let m = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return false }
    if (m["coordinator"] as? [String: Any])?["terminal"] as? String == term { return true }
    return ((m["members"] as? [String: Any]) ?? [:]).values.contains { ($0 as? [String: Any])?["terminal"] as? String == term }
  }
}

/// The agent's named cursor (QuestTabs.dc.html state 1): a pointer in its provider colour with its name beside it, over
/// the driven page while it acts. A native view on top of the page: never in the DOM (read_page and screenshots do not
/// see it) and never hit by the person's clicks.
final class AgentCursor: NSView {
  var name = "" { didSet { needsDisplay = true; fit() } }
  var color = NSColor.systemOrange { didSet { needsDisplay = true } }
  var gen = 0
  static let ink = NSColor(srgbRed: 0x11 / 255.0, green: 0x13 / 255.0, blue: 0x16 / 255.0, alpha: 1)
  static let font = NSFont.systemFont(ofSize: 11, weight: .semibold)
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  var tagSize: NSSize { (name as NSString).size(withAttributes: [.font: AgentCursor.font]) }
  func fit() { setFrameSize(NSSize(width: 16 + tagSize.width + 12 + 2, height: 12 + tagSize.height + 6 + 2)) }
  override func draw(_ dirty: NSRect) {
    let arrow = NSBezierPath()
    for (i, p) in [(1, 1), (12, 9), (7, 10), (10, 16), (8, 17), (5, 11), (1, 14)].enumerated() {
      let q = NSPoint(x: Double(p.0), y: Double(p.1))
      if i == 0 { arrow.move(to: q) } else { arrow.line(to: q) }
    }
    arrow.close()
    color.setFill(); arrow.fill()
    AgentCursor.ink.setStroke(); arrow.lineWidth = 1; arrow.stroke()
    let s = tagSize, box = NSRect(x: 16, y: 12, width: s.width + 12, height: s.height + 6)
    color.setFill(); NSBezierPath(roundedRect: box, xRadius: 4, yRadius: 4).fill()
    (name as NSString).draw(at: NSPoint(x: box.minX + 6, y: box.minY + 3), withAttributes: [.font: AgentCursor.font, .foregroundColor: AgentCursor.ink])
  }
}
var cursors: [String: AgentCursor] = [:] // by the driven tab's id

/// A driven request starts: the cursor shows (where it last was) until 3 s after the last request ends.
func cursorBegin(_ t: Tab, _ j: Job) {
  let spec = j.args["cursor"] as? [String: Any] ?? [:]
  let c = cursors[t.id] ?? AgentCursor(frame: NSRect(x: 24, y: 24, width: 10, height: 10))
  cursors[t.id] = c
  c.name = String((spec["name"] as? String ?? "agent").prefix(40))
  c.color = (spec["color"] as? String).flatMap(hexColor) ?? .systemOrange
  if c.superview !== t.web { c.removeFromSuperview(); t.web.addSubview(c) }
  c.gen += 1
  c.alphaValue = 1
  let gen = c.gen, prev = j.onDone
  j.onDone = {
    prev?()
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
      guard c.gen == gen else { return } // another request since: it keeps the cursor up
      NSAnimationContext.runAnimationGroup({ ctx in ctx.duration = 0.4; c.animator().alphaValue = 0 }, completionHandler: { if c.gen == gen { c.removeFromSuperview(); cursors[t.id] = nil } })
    }
  }
}

/// The pointer's tip goes to (x, y) in the view's points.
func cursorMove(_ t: Tab, _ x: Double, _ y: Double) { cursors[t.id]?.setFrameOrigin(NSPoint(x: x - 1, y: y - 1)) }
