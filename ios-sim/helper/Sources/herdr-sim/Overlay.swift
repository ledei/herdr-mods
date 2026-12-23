// `herdr-sim overlay`: the simulator for stock Herdr, which cannot draw an IOSurface itself. The mod
// draws an empty docked block; this helper shows the framebuffer in its own borderless, non-activating
// panel kept over that block, and turns mouse and trackpad input on the panel into touches.
//
// Transport: TCP on 127.0.0.1 (random port), newline-delimited JSON both ways; `<port>\n<token>\n` goes
// to --port-file (0600). A client's first line must be {"op":"hello","token":T}, else it is closed.
// mod -> helper: attach {udid, android?: serial, name?} | detach | listDevices | edges {tag, seq, left, top, right, bottom: [a, o], radius, vw?, vh?}
//   (edge = host size * a + o points; host = Herdr's window incl. titlebar, top-left origin; vw, vh: the mod's
//   viewport, to tell Herdr's main window from its others) | lease {tag}
//   | hide {tag} | key {code, down} (Android: key {name}) | text {text} | button {name, phase?} | rotate {dir: left|right}
//   | annotate {on} | view {ref} | quit
// herdr-simulator (an agent) or mod -> helper: marks {ref, key, by, quests, marks: [{shape: box|circle|arrow|label, x, y,
//   width?, height?, x2?, y2?, text?}]} draws over the device (on-screen points; Android: device px), {clear: true, key?} removes
//   all, with `from` only that agent's (null: of a caller in no terminal). Answer, to its asker alone: marked {ref, marks: how many} or {ref, error}
// helper -> mod: ping (every 5 s) | devices {devices} (iOS; [] without Xcode) | attached {udid, width, height, scale}
//   (portrait points, Android: device px and scale 1; a rotation event follows) | rotation {value} | streamEnded | pick {label, type, id,
//   frame: [x, y, w, h], imagePath} | error {message}
//   | marks {key, count, by: [terminal]}, when what is drawn changed, and after hello when something is
//   | view {ref, png, place: {page, herdr}} or {ref, error}, to its asker alone: the panel's picture for `herdr-panel shot`,
//   and where it is in points from the top left of Herdr's window (`herdr`: that window's size)
// Each mod copy has its own tag. The panel follows the copy that sent edges last while that copy's
// lease holds (an edges or lease line in the last 600 ms) and it has not said hide; stale seqs are dropped.
// Exits when the Herdr pid dies, on quit, or after 10 s without a client.
// While a device is attached, shown.json beside the port file (0600) says which: {platform: ios|android, device: udid,
// serial? (Android), name, at: ms, view: true (this helper has the view op)}, for agents (`herdr-simulator view`). Detach and exit remove it.
// The person stepping in (a mouse button down on the device outside annotate, or a key, text, button or rotate line) stops
// the agents that use the device: see StepIn.
// Android (attach with `android`): `herdr-android bridge` (android/bridge.mjs, beside this binary in Herdr's bin) runs
// as a child and does the gRPC; frames come through a shared file (see Droid). Rotate turns the emulated device; the
// rotation event follows the display (what the app shows upright). Annotate picks come from uiautomator, frames in px.
//
// Test hook: with HERDR_SIM_TEST_INPUT=<fifo>, lines `down|drag|up|move x y` and
// `scroll x y dx dy began|changed|ended|wheel` (panel points, top-left origin) become synthetic events
// on the panel, so tests never send real input.
import Accelerate
import AppKit
import FBSimulatorControl
import Foundation
import IOSurface
import QuartzCore

private func olog(_ s: String) { FileHandle.standardError.write(Data("herdr-sim overlay: \(s)\n".utf8)) }
private func now() -> Double { CACurrentMediaTime() }
// With the test hook on, input and frame timings go to stderr for latency and fps checks.
private let testing = ProcessInfo.processInfo.environment["HERDR_SIM_TEST_INPUT"] != nil

private let rotations = ["upright", "clockwise", "upsideDown", "counterclockwise"]
/// Index = clockwise quarter turns, matching `rotations` (rotate right goes clockwise, like Simulator.app's Cmd-Right).
private let orientations = ["portrait", "landscapeRight", "portraitUpsideDown", "landscapeLeft"]

// MARK: host window

// CGWindowListCreate is marked unavailable in Swift; it returns bare CGWindowIDs, front to back.
@_silgen_name("CGWindowListCreate") private func _CGWindowListCreate(_ o: UInt32, _ w: UInt32) -> Unmanaged<CFArray>?
private func windowIDsAbove(_ w: CGWindowID) -> [CGWindowID] {
  guard let a = _CGWindowListCreate(CGWindowListOption.optionOnScreenAboveWindow.rawValue, w)?.takeRetainedValue() else { return [] }
  return (0..<CFArrayGetCount(a)).map { CGWindowID(UInt(bitPattern: CFArrayGetValueAtIndex(a, $0))) }
}

private func cgBounds(_ d: [String: Any]) -> CGRect {
  (d[kCGWindowBounds as String]).flatMap { CGRect(dictionaryRepresentation: $0 as! CFDictionary) } ?? .null
}

/// A window's on-screen flag and CG bounds (global, top-left origin); nil once it is gone.
private func describeWindow(_ id: CGWindowID) -> (on: Bool, frame: CGRect)? {
  var raw = UnsafeRawPointer(bitPattern: UInt(id))
  guard let d = (CGWindowListCreateDescriptionFromArray(CFArrayCreate(nil, &raw, 1, nil)) as? [[String: Any]])?.first else { return nil }
  return ((d[kCGWindowIsOnscreen as String] as? Bool) == true, cgBounds(d))
}

/// The pid's on-screen normal-level window of the mod's viewport size, else its largest.
/// window.bounds() inside Herdr is not where it really is.
private func mainWindow(of pid: pid_t, size: CGSize?) -> CGWindowID? {
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  func area(_ d: [String: Any]) -> CGFloat { let b = cgBounds(d); return b.width * b.height }
  let mine = list.filter { ($0[kCGWindowOwnerPID as String] as? pid_t) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }
  let fits = size.flatMap { s in mine.first { let b = cgBounds($0); return abs(b.width - s.width) < 2 && abs(b.height - s.height) < 2 } }
  return (fits ?? mine.max { area($0) < area($1) }).flatMap { $0[kCGWindowNumber as String] as? CGWindowID }
}

/// shown.json's path; removed at any exit (quit, Herdr gone, no client).
private var shownPath: String?

/// Writes `text` to `path` owner-only, all at once (a temp file renamed over it).
private func writeAtomic(_ path: String, _ text: String) -> Bool {
  let p = path as NSString, tmp = "\(p.deletingLastPathComponent)/.\(p.lastPathComponent).tmp", f = open(tmp, O_WRONLY | O_CREAT | O_TRUNC, 0o600)
  guard f >= 0 else { return false }
  let ok = fchmod(f, 0o600) == 0 && write(f, text, text.utf8.count) == text.utf8.count
  return Darwin.close(f) == 0 && ok && rename(tmp, path) == 0
}

private func ms() -> Int { Int(Date().timeIntervalSince1970 * 1000) }
private func readJSON(_ path: String) -> [String: Any]? {
  FileManager.default.contents(atPath: path).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
}

private func sameToken(_ a: String, _ b: String) -> Bool {
  let x = Array(a.utf8), y = Array(b.utf8)
  return x.count == y.count && zip(x, y).reduce(0) { $0 | ($1.0 ^ $1.1) } == 0
}

// MARK: clients

final class Client: @unchecked Sendable {
  let fd: Int32
  let out = DispatchQueue(label: "herdr-sim.overlay.client")  // writes stay in order and off the main thread
  var authed = false  // main thread only
  init(fd: Int32) { self.fd = fd }
  func send(_ obj: [String: Any]) {
    guard var d = try? JSONSerialization.data(withJSONObject: obj) else { return }
    d.append(10)
    out.async { [fd] in
      d.withUnsafeBytes { p in
        var off = 0
        while off < p.count {
          let w = write(fd, p.baseAddress! + off, p.count - off)
          if w < 0 && errno == EINTR { continue }
          if w <= 0 { return }
          off += w
        }
      }
    }
  }
  /// The reader then sees end of input and drops the client.
  func close() { shutdown(fd, SHUT_RDWR) }
}

private func listenTCP(portFile: String, token: String, _ o: Overlay) {
  let fd = socket(AF_INET, SOCK_STREAM, 0)
  var a = sockaddr_in()
  a.sin_family = sa_family_t(AF_INET)
  a.sin_addr.s_addr = inet_addr("127.0.0.1")
  var len = socklen_t(MemoryLayout<sockaddr_in>.size)
  let bound = withUnsafeMutablePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, len) == 0 && getsockname(fd, $0, &len) == 0 } }
  guard fd >= 0, bound, Darwin.listen(fd, 8) == 0 else { fail("overlay: cannot listen on 127.0.0.1") }
  let tmp = portFile + ".tmp"
  let f = open(tmp, O_WRONLY | O_CREAT | O_TRUNC, 0o600)
  let text = "\(UInt16(bigEndian: a.sin_port))\n\(token)\n"
  guard f >= 0, fchmod(f, 0o600) == 0, write(f, text, text.utf8.count) == text.utf8.count, Darwin.close(f) == 0, rename(tmp, portFile) == 0 else {
    fail("overlay: cannot write \(portFile)")
  }
  olog("listening on 127.0.0.1:\(UInt16(bigEndian: a.sin_port))")
  Thread.detachNewThread {
    while true {
      let c = accept(fd, nil, nil)
      if c < 0 { usleep(100_000); continue }  // out of fds, say: don't spin
      var one: Int32 = 1
      setsockopt(c, IPPROTO_TCP, TCP_NODELAY, &one, 4)
      setsockopt(c, SOL_SOCKET, SO_NOSIGPIPE, &one, 4)
      let client = Client(fd: c)
      DispatchQueue.main.async { o.connected(client) }
      Thread.detachNewThread {
        var buf = [UInt8](repeating: 0, count: 65536), pending = Data()
        // A client gets 2 s to say hello; after that it may stay quiet (a hidden block sends nothing).
        var wait = timeval(tv_sec: 2, tv_usec: 0)
        setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, &wait, socklen_t(MemoryLayout<timeval>.size))
        while pending.count < 1 << 20 {
          let k = read(c, &buf, buf.count)
          if k < 0 && errno == EINTR { continue }
          if k <= 0 { break }
          pending.append(contentsOf: buf[0..<k])
          while let i = pending.firstIndex(of: 10) {
            if wait.tv_sec != 0 { wait = timeval(); setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, &wait, socklen_t(MemoryLayout<timeval>.size)) }
            let line = String(decoding: pending[pending.startIndex..<i], as: UTF8.self)
            pending = Data(pending[(i + 1)...])
            DispatchQueue.main.async { o.line(client, line) }
          }
        }
        DispatchQueue.main.async { o.gone(client) }
        client.out.async { Darwin.close(c) }
      }
    }
  }
}

// MARK: the pause (panel/lib/owners.js, "the pause")

/// Our own stops, from the person's click or key until panel-header's map answers. An agent acts from another process, so
/// they are in stops.json beside the port file (0600), {pid, stops: {[key]: at}}, which herdr-simulator reads before each
/// action. A stop holds, however long, until the map says its pause is over (cleared[key] >= at); while the map does not
/// list the pause either, it is filed again every 2 s, with the refusals herdr-simulator left as refused-*.json
/// {key, at, terminal}. The file outlives this helper: the next one takes over a stop written in the last minute, and
/// herdr-simulator drops one older than that whose helper is gone. So a restart is no Continue, and none lasts for ever.
@MainActor final class StepIn {
  private let dir: String, panel: String  // <home>/data/ios-sim and <home>/data/panel
  private var stops: [String: Int] = [:]
  private var reports: [String: [String]] = [:]  // the request files of each stop
  private var lastMap: [String: Any] = [:]
  private var timer: Timer?
  private var file: String { dir + "/stops.json" }

  init(dir: String) {
    self.dir = dir
    panel = (dir as NSString).deletingLastPathComponent + "/panel"
    if let at = (try? FileManager.default.attributesOfItem(atPath: file))?[.modificationDate] as? Date, at.timeIntervalSinceNow > -60 {
      stops = readJSON(file)?["stops"] as? [String: Int] ?? [:]
    }
    for r in refusals() where stops[r.key] != r.at { unlink(r.path) }
    save()
  }

  /// The person stepped in on this device: the agents that use it stop now.
  func on(_ key: String) {
    let o = map()
    if (o["paused"] as? [String: Any])?[key] != nil { return }
    if let at = stops[key] {
      if cleared(o, key) < at { return }
      end(key)
    }
    guard used(o, key) else { return }
    let at = ms()
    stops[key] = at
    save()
    report(key, ["op": "pause", "key": key, "why": "person", "at": at], at)
  }

  private func tick() {
    let o = map()
    for (key, at) in stops {
      if cleared(o, key) >= at { end(key); continue }
      let mine = refusals().filter { $0.key == key && $0.at == at }, t = ms()
      if let p = (o["paused"] as? [String: Any])?[key] as? [String: Any] {
        // Recorded. A refusal it lacks was read before the pause: once more, or Continue would not wake that agent.
        let known = (p["held"] as? [[String: Any]] ?? []).filter { $0["refused"] as? Bool == true }.compactMap { $0["by"] as? String }
        for r in mine {
          if !known.contains(r.terminal) { refused(r, t) }
          unlink(r.path)
        }
        continue
      }
      // An agent refused here is named, so it is held also when its use is long ago; then its refusal.
      let pause: [String: Any] = ["op": "pause", "key": key, "why": "person", "at": at]
      if mine.isEmpty { report(key, pause, t) }
      for r in mine { report(key, pause.merging(["terminal": r.terminal]) { $1 }, t); refused(r, t + 1) }
      while reports[key, default: []].count > 10 { unlink(reports[key]!.removeFirst()) }  // a header that never reads them
    }
    save()
  }

  private func end(_ key: String) {
    let at = stops.removeValue(forKey: key)
    for f in reports.removeValue(forKey: key) ?? [] { unlink(f) }
    for r in refusals() where r.key == key && r.at == at { unlink(r.path) }
  }

  /// Written again each tick: its age says how long ago a helper that is gone still ran.
  private func save() {
    if stops.isEmpty {
      unlink(file)
      timer?.invalidate()
      timer = nil
      return
    }
    guard let d = try? JSONSerialization.data(withJSONObject: ["pid": Int(getpid()), "stops": stops]), writeAtomic(file, String(decoding: d, as: UTF8.self)) else { return olog("cannot write \(file)") }
    if timer == nil { timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.tick() } } }
  }

  private func refusals() -> [(path: String, key: String, at: Int, terminal: String)] {
    let names = (try? FileManager.default.contentsOfDirectory(atPath: dir)) ?? []
    return names.filter { $0.hasPrefix("refused-") }.compactMap { n in
      guard let o = readJSON("\(dir)/\(n)"), let key = o["key"] as? String, let at = o["at"] as? Int, let t = o["terminal"] as? String else { return nil }
      return ("\(dir)/\(n)", key, at, t)
    }
  }

  private func refused(_ r: (path: String, key: String, at: Int, terminal: String), _ filed: Int) {
    report(r.key, ["op": "refused", "key": r.key, "at": filed, "terminal": r.terminal], filed)
  }

  /// A request file for panel-header, as guard.mjs writeAskFile writes it; `filed` is the time in its name.
  private func report(_ key: String, _ ask: [String: Any], _ filed: Int) {
    let asks = panel + "/ask", path = asks + String(format: "/%014ld-%08x.json", filed, UInt32.random(in: 0...UInt32.max))
    try? FileManager.default.createDirectory(atPath: asks, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    guard let d = try? JSONSerialization.data(withJSONObject: ask), writeAtomic(path, String(decoding: d, as: UTF8.self)) else { return olog("cannot write \(path)") }
    reports[key, default: []].append(path)
  }

  /// panel-header's map; the last good one while the file is missing or broken.
  private func map() -> [String: Any] {
    if let o = readJSON(panel + "/owners.json"), o["tabs"] is [String: Any], o["quests"] is [String: Any] { lastMap = o }
    return lastMap
  }
  /// Would herdr-simulator refuse this agent an action here now (owners.js isPaused, check)? Then it draws nothing either.
  func refuses(_ key: String, _ by: String?, _ quests: [String]) -> Bool {
    let o = map()
    if (o["paused"] as? [String: Any])?[key] != nil || stops[key].map({ cleared(o, key) < $0 }) == true { return true }
    guard let by, let all = o["quests"] as? [String: [String: Any]] else { return false }
    return quests.contains { q in
      all[q]?["allow"] as? Bool == false || (all[q]?["taken"] as? [String: Any] ?? [:]).keys.contains { $0.hasPrefix(by + "|") }
    }
  }
  private func cleared(_ o: [String: Any], _ key: String) -> Int { (o["cleared"] as? [String: Any])?[key] as? Int ?? 0 }

  /// Whom the header would hold (owners.js `pause`): an agent that used the device in the last 5 minutes, or the driver of
  /// the Simulator tab unless it lately used only another device. Nobody: the person's own simulator, nothing to stop.
  private func used(_ o: [String: Any], _ key: String) -> Bool {
    let uses = o["uses"] as? [String: [String: [String: Any]]] ?? [:], t = ms()
    let recent = { (k: String) in (uses[k] ?? [:]).values.filter { t - ($0["at"] as? Int ?? 0) < 300_000 }.compactMap { $0["by"] as? String } }
    if !recent(key).isEmpty { return true }
    guard let e = (o["tabs"] as? [String: Any])?["simulator"] as? [String: Any], e["mode"] as? String == "driving-yours", let by = e["driver"] as? String else { return false }
    return !uses.keys.contains { $0.hasPrefix("simulator:") && recent($0).contains(by) }
  }
}

// MARK: device input

enum Touch: Equatable { case down(CGPoint), move(CGPoint), up(CGPoint) }

/// Everything sent to the device, one at a time and in order. Each HID send takes ~90 ms, so while one
/// is in flight the next moves fold into one (the latest point wins); downs, ups and other jobs are never
/// dropped. A failed job drops the waiting moves (stale).
@MainActor final class HIDQueue {
  private enum Job { case touch(Touch), work(() async throws -> Void, quiet: Bool, then: (() -> Void)?) }
  let dev: Device
  let onError: (String) -> Void
  private var jobs: [Job] = []
  private var busy = false
  init(_ dev: Device, onError: @escaping (String) -> Void) { self.dev = dev; self.onError = onError }

  var idle: Bool { !busy && jobs.isEmpty }

  func touch(_ t: Touch) {
    if case .move = t, case .touch(.move)? = jobs.last { jobs.removeLast() }
    jobs.append(.touch(t))
    pump()
  }

  /// `quiet`: a failure is not reported (a hover over nothing). `then` runs on the main thread either way.
  func run(quiet: Bool = false, _ job: @escaping () async throws -> Void, then: (() -> Void)? = nil) {
    jobs.append(.work(job, quiet: quiet, then: then))
    pump()
  }

  private func pump() {
    guard !busy, !jobs.isEmpty else { return }
    busy = true
    let job = jobs.removeFirst()
    Task { @MainActor in
      var failed = false
      do {
        switch job {
        case .touch(.down(let p)), .touch(.move(let p)): try await dev.touch("down", p.x, p.y)
        case .touch(.up(let p)): try await dev.touch("up", p.x, p.y)
        case .work(let w, _, _): try await w()
        }
      } catch {
        failed = true
        if case .work(_, true, _) = job {} else { onError((error as? Fail)?.msg ?? "\(error)") }
      }
      if case .work(_, _, let then?) = job { then() }
      if testing, case .touch(let t) = job { olog(String(format: "test hid %@ done %.4f", "\(t)", now())) }
      busy = false
      if failed { jobs.removeAll { if case .touch(.move) = $0 { return true } else { return false } } }
      pump()
    }
  }
}

private func inset(_ p: CGPoint, _ s: CGSize) -> CGPoint {
  // A finger near an edge could start a system gesture (the home bar's swipe up).
  CGPoint(x: min(max(p.x, s.width * 0.1), s.width * 0.9), y: min(max(p.y, s.height * 0.1), s.height * 0.9))
}

/// A trackpad gesture as one finger on the device, so iOS scrolls it like a drag and decelerates it
/// itself (macOS momentum is ignored). The finger goes down on the first movement, re-grips where it
/// started when it hits the screen edge, and is lifted when the gesture goes quiet without an end.
struct TrackpadFinger {
  private var armed: CGPoint?
  private var grip: (start: CGPoint, total: CGVector, at: CGPoint)?
  private var last = 0.0
  var isDown: Bool { grip != nil }

  mutating func feed(_ phase: NSEvent.Phase, at: CGPoint?, _ d: CGVector, _ size: CGSize) -> [Touch] {
    var out = liftIfQuiet().map { [$0] } ?? []
    last = now()
    if phase.contains(.began) || phase.contains(.mayBegin) {
      if grip == nil { armed = at }
    } else if phase.contains(.changed), d != .zero, grip != nil || armed != nil {
      if let from = armed {
        let s = inset(from, size)
        grip = (s, .zero, s)
        out.append(.down(s))
        armed = nil
      }
      var g = grip!
      g.total.dx += d.dx; g.total.dy += d.dy
      let to = CGPoint(x: g.start.x + g.total.dx, y: g.start.y + g.total.dy)
      let held = CGPoint(x: min(max(to.x, 0), size.width), y: min(max(to.y, 0), size.height))
      out.append(.move(held))
      g.at = held
      if held != to {  // the edge: lift and grip again where it started, so a long scroll goes on
        out += [.up(held), .down(g.start)]
        g.total = .zero
        g.at = g.start
      }
      grip = g
    } else if phase.contains(.ended) || phase.contains(.cancelled) {
      armed = nil
      if let g = grip { out.append(.up(g.at)); grip = nil }
    }
    return out
  }

  mutating func liftIfQuiet() -> Touch? {
    guard let g = grip, now() - last >= 0.5 else { return nil }
    armed = g.start
    grip = nil
    return .up(g.at)
  }

  /// A click takes the finger: where to lift it, if it was down.
  mutating func cancel() -> CGPoint? {
    armed = nil
    defer { grip = nil }
    return grip?.at
  }
}

// MARK: Android

/// An Android emulator, through `herdr-android bridge` (JSON lines over its stdin and stdout; it exits when its stdin
/// closes). The emulator writes RGBA frames (rows top-down) into `file`, mapped here, and each `frame` line says one is
/// there: it is swizzled into a BGRA IOSurface for the screen layer. The stream is asked at the panel's pixel size
/// (never 0: that crashes the emulator), again when that size or the frames' shape settles after a change, and stopped
/// while hidden.
/// Two rotations, both in quarter turns counterclockwise: `turn`, how the emulator turned the frames (the device was
/// turned), and `display`, how the screen shows upright (the device's turn when the app follows it, or forced by the
/// app). The panel shows the screen upright (`display`, as iOS follows the interface's orientation): frames are turned
/// the rest of the way, and touches go with `display` so the bridge can map them back to the device's own px.
@MainActor final class Droid {
  let file: String
  var size = CGSize.zero  // the device's own (unturned) px, once attached
  var turn = 0, display = 0
  var framed = false  // a frame was drawn: the panel may show
  private let proc = Process()
  private let input = Pipe()
  private var map: UnsafeMutableRawPointer?
  private var mapLength = 0
  private var surface: IOSurface?
  private var streaming: CGSize?  // asked for
  private var wanted: (size: CGSize, since: Double)?
  private var swiped: (() -> Void)?
  private var hits: [Int: ([String: Any]) -> Void] = [:]
  private var ref = 0

  init(file: String, onLine: @escaping @MainActor ([String: Any]) -> Void) throws {
    self.file = file
    let bin = ProcessInfo.processInfo.environment["HERDR_ANDROID"]
      ?? URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath().deletingLastPathComponent().appendingPathComponent("herdr-android").path
    guard FileManager.default.isExecutableFile(atPath: bin) else { throw Fail(msg: "\(bin) is missing: run ./install.sh ios-sim with Node 20 or later") }
    let output = Pipe()
    proc.executableURL = URL(fileURLWithPath: bin)
    proc.arguments = ["bridge"]
    proc.standardInput = input
    proc.standardOutput = output  // stderr: the helper's log
    try proc.run()
    let fd = output.fileHandleForReading.fileDescriptor
    Thread.detachNewThread {
      var buf = [UInt8](repeating: 0, count: 4096), pending = Data()
      while true {
        let k = read(fd, &buf, buf.count)
        if k < 0 && errno == EINTR { continue }
        if k <= 0 { break }
        pending.append(contentsOf: buf[0..<k])
        while let i = pending.firstIndex(of: 10) {
          let obj = (try? JSONSerialization.jsonObject(with: pending[pending.startIndex..<i])) as? [String: Any]
          pending = Data(pending[(i + 1)...])
          if let obj { DispatchQueue.main.async { MainActor.assumeIsolated { onLine(obj) } } }
        }
      }
      DispatchQueue.main.async { MainActor.assumeIsolated { onLine(["ended": "the Android bridge exited"]) } }
    }
  }

  func send(_ obj: [String: Any]) {
    guard var d = try? JSONSerialization.data(withJSONObject: obj) else { return }
    d.append(10)
    try? input.fileHandleForWriting.write(contentsOf: d)  // a bridge that died: its end-of-output says so
  }

  /// The device's size is known: map a file that holds a whole frame at that size (owner-only, in 16 KB pages).
  func attached(_ s: CGSize) throws {
    size = s
    mapLength = (Int(s.width) * Int(s.height) * 4 + 16383) / 16384 * 16384
    let fd = open(file, O_RDWR | O_CREAT | O_TRUNC, 0o600)
    defer { if fd >= 0 { Darwin.close(fd) } }
    guard fd >= 0, ftruncate(fd, off_t(mapLength)) == 0, let m = mmap(nil, mapLength, PROT_READ, MAP_SHARED, fd, 0), m != MAP_FAILED else {
      throw Fail(msg: "cannot map \(file)")
    }
    map = m
  }

  private func turned(_ q: Int) -> CGSize { q % 2 == 1 ? CGSize(width: size.height, height: size.width) : size }
  /// The screen as the panel shows it (upright), and as the frames come.
  var onScreen: CGSize { turned(display) }
  var frameShape: CGSize { turned(turn) }

  /// The stream for a panel of `px` pixels, or none (hidden). A new size waits until it holds 100 ms.
  func want(_ px: CGSize?) {
    guard size.width > 0 else { return }
    guard let px else {
      if streaming != nil { send(["stop": true]); streaming = nil }
      wanted = nil
      return
    }
    // The screen fitted to the panel, asked in the frames' shape: at most the device's own size, whole pixels, never 0.
    let k = min(1, px.width / onScreen.width, px.height / onScreen.height), f = frameShape
    let w = max(16, (f.width * k).rounded()), h = max(16, (f.height * k).rounded())
    let next = CGSize(width: w, height: h)
    if let s = streaming, abs(s.width - w) <= 2, abs(s.height - h) <= 2 { wanted = nil; return }
    if streaming != nil {
      if wanted?.size != next { wanted = (next, now()); return }
      if now() - wanted!.since < 0.1 { return }
    }
    wanted = nil
    streaming = next
    send(["stream": ["width": Int(w), "height": Int(h), "file": file]])
    if testing { olog("test stream \(Int(w))x\(Int(h))") }
  }

  /// A frame is in the file: into the layer's surface, red and blue swapped (the file is RGBA, CA wants BGRA).
  func draw(_ w: Int, _ h: Int, into layer: CALayer) {
    guard let map, w > 0, h > 0, w * h * 4 <= mapLength else { return }
    if surface?.width != w || surface?.height != h {
      surface = IOSurface(properties: [.width: w, .height: h, .bytesPerElement: 4, .pixelFormat: UInt32(kCVPixelFormatType_32BGRA)])
      layer.contents = surface
    }
    guard let surface else { return }
    surface.lock(options: [], seed: nil)
    var src = vImage_Buffer(data: map, height: vImagePixelCount(h), width: vImagePixelCount(w), rowBytes: w * 4)
    var dst = vImage_Buffer(data: surface.baseAddress, height: vImagePixelCount(h), width: vImagePixelCount(w), rowBytes: surface.bytesPerRow)
    vImagePermuteChannels_ARGB8888(&src, &dst, [2, 1, 0, 3], vImage_Flags(kvImageNoFlags))
    surface.unlock(options: [], seed: nil)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    layer.perform(Selector(("setContentsChanged")))
    CATransaction.commit()
    framed = true
  }

  func touch(_ t: Touch) {
    switch t {
    case .down(let p), .move(let p): send(["touch": ["x": p.x, "y": p.y, "id": 0, "pressure": 1, "rotation": display]])
    case .up(let p): send(["touch": ["x": p.x, "y": p.y, "id": 0, "pressure": 0, "rotation": display]])
    }
  }

  func swipe(_ from: CGPoint, _ to: CGPoint, then: @escaping () -> Void) {
    swiped = then
    send(["swipe": ["x1": from.x, "y1": from.y, "x2": to.x, "y2": to.y, "ms": 100, "rotation": display]])
  }
  func swipeDone() { let f = swiped; swiped = nil; f?() }

  /// What is under an on-screen point (annotate); with `image`, that element's pixels are written there. `then` gets
  /// the bridge's answer: {el: {label, type, id, frame: [x, y, w, h]} | null, image?}.
  func hit(_ p: CGPoint, image: String?, then: @escaping ([String: Any]) -> Void) {
    ref += 1
    hits[ref] = then
    var m: [String: Any] = ["ref": ref, "x": p.x, "y": p.y]
    if let image { m["image"] = image }
    send(["hit": m])
  }
  func hitDone(_ m: [String: Any]) {
    guard let r = (m["ref"] as? NSNumber)?.intValue, let f = hits.removeValue(forKey: r) else { return }
    f(m)
  }

  /// The bridge exits when its stdin closes; the file goes with it.
  func close() {
    try? input.fileHandleForWriting.close()
    if let map { munmap(map, mapLength) }
    map = nil
    unlink(file)
  }
}

// MARK: panel

final class OverlayPanel: NSPanel {
  override var canBecomeKey: Bool { false }  // never takes keyboard focus from Herdr
  override var canBecomeMain: Bool { false }
}

/// What an agent drew, in on-screen device points: a box or circle round `rect`, a label at its corner, an arrow to `tip`.
struct Mark {
  let shape: String, rect: CGRect, tip: CGPoint?, text: String?, by: String?, quests: [String], until: Double

  init?(_ o: [String: Any], by: String?, quests: [String], until: Double) {
    func num(_ k: String) -> Double? { (o[k] as? NSNumber)?.doubleValue }
    guard let s = o["shape"] as? String, ["box", "circle", "arrow", "label"].contains(s), let x = num("x"), let y = num("y") else { return nil }
    shape = s
    rect = CGRect(x: x, y: y, width: num("width") ?? 0, height: num("height") ?? 0)
    if s == "arrow" {
      guard let x2 = num("x2"), let y2 = num("y2") else { return nil }
      tip = CGPoint(x: x2, y: y2)
    } else { tip = nil }
    text = (o["text"] as? String).map { String($0.prefix(80)) }
    (self.by, self.quests, self.until) = (by, quests, until)
  }

  func on(_ s: CGSize) -> Bool {
    let all = CGRect(origin: .zero, size: s), points = [rect.origin, CGPoint(x: rect.maxX, y: rect.maxY), tip ?? rect.origin]
    return shape == "box" || shape == "circle" ? all.intersects(rect.insetBy(dx: -0.5, dy: -0.5)) : points.allSatisfy { all.insetBy(dx: -0.5, dy: -0.5).contains($0) }
  }
}

@MainActor final class SimView: NSView {
  weak var overlay: Overlay?
  let screen = CALayer()
  let hover = CAShapeLayer()
  let picks = CALayer()
  let drawn = CALayer()  // the marks; layers take no events, so every touch goes to the device
  var points = CGSize.zero { didSet { relayout() } }  // portrait device points
  var turns = 0 { didSet { relayout() } }  // clockwise quarter turns that draw the portrait surface upright
  var annotate = false { didSet { hoverFrame = nil; pickFrames = []; hoverAt = nil } }
  var hoverFrame: CGRect? { didSet { relayout() } }  // device points
  var pickFrames: [CGRect] = [] { didSet { relayout() } }
  var marks: [Mark] = [] { didSet { relayout() } }
  private var finger: CGPoint?
  private var pad = TrackpadFinger()
  private var liftTimer: Timer?
  private var wheel = (pending: CGVector.zero, at: CGPoint.zero, last: 0.0, busy: false)
  private var hoverAt: CGPoint?
  private var hoverBusy = false
  private var rest: Timer?

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    layer!.backgroundColor = NSColor.black.cgColor
    layer!.masksToBounds = true
    screen.contentsGravity = .resize
    screen.actions = ["contents": NSNull(), "bounds": NSNull(), "position": NSNull(), "transform": NSNull()]
    hover.fillColor = NSColor.systemBlue.withAlphaComponent(0.15).cgColor
    hover.strokeColor = NSColor.systemBlue.cgColor
    hover.lineWidth = 2
    for l in [screen, picks, hover, drawn] { layer!.addSublayer(l) }
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.activeAlways, .mouseMoved, .mouseEnteredAndExited, .inVisibleRect], owner: self))
  }
  required init?(coder: NSCoder) { fatalError() }

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }  // the first click touches, it does not just focus
  override func setFrameSize(_ s: NSSize) { super.setFrameSize(s); relayout() }

  var onScreen: CGSize { turns % 2 == 1 ? CGSize(width: points.height, height: points.width) : points }

  /// Where the turned screen draws: centered, aspect kept.
  private func fitted() -> CGRect? {
    let s = onScreen
    guard s.width > 0, s.height > 0, bounds.width > 0, bounds.height > 0 else { return nil }
    let k = min(bounds.width / s.width, bounds.height / s.height)
    return CGRect(x: bounds.midX - s.width * k / 2, y: bounds.midY - s.height * k / 2, width: s.width * k, height: s.height * k)
  }

  private func relayout() {
    guard let f = fitted() else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    screen.bounds = turns % 2 == 1 ? CGRect(x: 0, y: 0, width: f.height, height: f.width) : CGRect(origin: .zero, size: f.size)
    screen.position = CGPoint(x: f.midX, y: f.midY)
    screen.transform = CATransform3DMakeRotation(-CGFloat(turns) * .pi / 2, 0, 0, 1)  // negative: clockwise in a y-up layer
    hover.path = hoverFrame.map { CGPath(rect: toView($0, f), transform: nil) }
    picks.sublayers = pickFrames.map {
      let l = CAShapeLayer()
      l.path = CGPath(rect: toView($0, f), transform: nil)
      l.fillColor = NSColor.systemOrange.withAlphaComponent(0.2).cgColor
      l.strokeColor = NSColor.systemOrange.cgColor
      l.lineWidth = 2
      return l
    }
    drawn.sublayers = marks.flatMap { layers($0, f) }
    CATransaction.commit()
  }

  /// A mark in view points, as the board draws it (StepIn.dc.html): the line, then its label.
  private func layers(_ m: Mark, _ f: CGRect) -> [CALayer] {
    let at = toView(m.rect, f), path = CGMutablePath()
    var spot = { (_: CGSize) in CGPoint(x: at.minX, y: at.maxY) }  // the label's top left
    if m.shape == "box" || m.shape == "circle" {
      let r = at.insetBy(dx: -8, dy: -8).intersection(f.insetBy(dx: 2, dy: 2))
      guard !r.isEmpty else { return [] }
      let c = min(12, r.width / 2, r.height / 2)
      if m.shape == "box" { path.addRoundedRect(in: r, cornerWidth: c, cornerHeight: c) } else { path.addEllipse(in: r) }
      spot = { s in CGPoint(x: r.minX, y: r.minY - 6 - s.height >= f.minY + 4 ? r.minY - 6 : r.maxY + 6 + s.height) }
    } else if let tip = m.tip {
      let from = at.origin, to = toView(CGRect(origin: tip, size: .zero), f).origin
      let d = CGVector(dx: to.x - from.x, dy: to.y - from.y), n = d.dx > 0 ? CGVector(dx: d.dy, dy: -d.dx) : CGVector(dx: -d.dy, dy: d.dx)  // it hangs a little
      let bend = { (a: CGFloat, b: CGFloat) in CGPoint(x: from.x + d.dx * a + n.dx * b, y: from.y + d.dy * a + n.dy * b) }
      let near = bend(0.84, 0.15), back = atan2(near.y - to.y, near.x - to.x), head = min(12, hypot(d.dx, d.dy) / 2)
      path.move(to: from)
      path.addCurve(to: to, control1: bend(0.41, 0.18), control2: near)
      for a in [back - 0.49, back + 0.49] {
        path.move(to: to)
        path.addLine(to: CGPoint(x: to.x + cos(a) * head, y: to.y + sin(a) * head))
      }
      // The label sits behind the start, 4 points off.
      let l = max(hypot(d.dx, d.dy), 0.01), u = CGVector(dx: d.dx / l, dy: d.dy / l)
      spot = { s in
        let k = min(s.width / 2 / max(abs(u.dx), 0.001), s.height / 2 / max(abs(u.dy), 0.001)) + 4
        return CGPoint(x: from.x - u.dx * k - s.width / 2, y: from.y - u.dy * k + s.height / 2)
      }
    }
    let line = CAShapeLayer()
    line.path = path
    line.fillColor = nil
    line.strokeColor = CGColor(srgbRed: 0x1d / 255, green: 0x7f / 255, blue: 0x57 / 255, alpha: 1)
    line.lineWidth = 2.5
    line.lineCap = .round
    guard let text = m.text else { return [line] }

    let s = NSAttributedString(string: text, attributes: [.font: NSFont.systemFont(ofSize: 12, weight: .semibold), .foregroundColor: NSColor(srgbRed: 0x11 / 255, green: 0x13 / 255, blue: 0x16 / 255, alpha: 1)])
    let room = f.insetBy(dx: 4, dy: 4), fit = s.boundingRect(with: CGSize(width: max(room.width - 16, 20), height: .greatestFiniteMagnitude), options: .usesLineFragmentOrigin).size
    let size = CGSize(width: ceil(fit.width) + 16, height: ceil(fit.height) + 9), p = spot(size)  // one line: the board's 24
    let tag = CALayer(), words = CATextLayer()
    tag.frame = CGRect(x: max(room.minX, min(p.x, room.maxX - size.width)), y: max(room.minY, min(p.y - size.height, room.maxY - size.height)), width: size.width, height: size.height)
    tag.backgroundColor = CGColor(srgbRed: 0x34 / 255, green: 0xc7 / 255, blue: 0x8b / 255, alpha: 1)
    tag.cornerRadius = 4
    words.frame = CGRect(x: 8, y: 4.5, width: size.width - 15, height: size.height - 9)  // 1 point to spare, or a full line wraps
    words.string = s
    words.isWrapped = true
    words.contentsScale = window?.backingScaleFactor ?? 2
    tag.addSublayer(words)
    return [line, tag]
  }

  /// All this view shows now, at `scale` pixels per point: the screen, turned and fitted, and the frames over it, with the
  /// rounded corners cut. A layer that should be in an agent's picture too is drawn here, like `picks`.
  func picture(_ scale: CGFloat) -> CGImage? {
    guard let f = fitted(), let raw = screen.contents, CFGetTypeID(raw as CFTypeRef) == IOSurfaceGetTypeID(),
          let ctx = CGContext(data: nil, width: Int((bounds.width * scale).rounded()), height: Int((bounds.height * scale).rounded()), bitsPerComponent: 8, bytesPerRow: 0,
                              space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    let s = raw as! IOSurfaceRef
    IOSurfaceLock(s, .readOnly, nil)
    defer { IOSurfaceUnlock(s, .readOnly, nil) }
    let up = CIImage(ioSurface: s).oriented([.up, .right, .down, .left][turns])
    guard let img = CIContext().createCGImage(up, from: up.extent) else { return nil }
    ctx.scaleBy(x: scale, y: scale)
    let r = min(layer!.cornerRadius, bounds.width / 2, bounds.height / 2)
    ctx.addPath(CGPath(roundedRect: bounds, cornerWidth: r, cornerHeight: r, transform: nil))
    ctx.clip()
    ctx.setFillColor(CGColor(gray: 0, alpha: 1))
    ctx.fill(bounds)
    ctx.interpolationQuality = .high
    ctx.draw(img, in: f)
    for l in [picks, hover, drawn] { l.render(in: ctx) }
    return ctx.makeImage()
  }

  /// On-screen device points (top-left origin) to view points.
  private func toView(_ r: CGRect, _ f: CGRect) -> CGRect {
    let kx = f.width / onScreen.width, ky = f.height / onScreen.height
    return CGRect(x: f.minX + r.minX * kx, y: f.maxY - r.maxY * ky, width: r.width * kx, height: r.height * ky)
  }

  /// A view point as on-screen device points. Outside the screen: nil, or the nearest edge with `clamp`.
  func toDevice(_ p: NSPoint, clamp: Bool) -> CGPoint? {
    guard let f = fitted() else { return nil }
    let fx = (p.x - f.minX) / f.width, fy = (f.maxY - p.y) / f.height
    if !clamp && !((0...1).contains(fx) && (0...1).contains(fy)) { return nil }
    return CGPoint(x: min(max(fx, 0), 1) * onScreen.width, y: min(max(fy, 0), 1) * onScreen.height)
  }

  private func loc(_ e: NSEvent) -> NSPoint {
    if e.window === window { return convert(e.locationInWindow, from: nil) }
    // A test-hook scroll is built from a CGEvent and carries only a global location.
    let g = e.cgEvent?.location ?? .zero
    return convert(window!.convertPoint(fromScreen: NSPoint(x: g.x, y: NSScreen.screens[0].frame.height - g.y)), from: nil)
  }

  private func push(_ t: Touch) { overlay?.touch(t) }

  /// A hidden panel may never get the mouse-up: lift any finger now, or it stays down on the device.
  func lift() {
    if let f = finger { finger = nil; push(.up(f)) }
    if let p = pad.cancel() { push(.up(p)) }
  }

  override func mouseDown(with e: NSEvent) {
    guard let p = toDevice(loc(e), clamp: false) else { return }
    if annotate { overlay?.pick(p); return }
    overlay?.stepIn()  // before the touch
    if let up = pad.cancel() { push(.up(up)) }
    finger = p
    push(.down(p))
  }

  override func mouseDragged(with e: NSEvent) {
    guard finger != nil, let p = toDevice(loc(e), clamp: true), p != finger else { return }
    finger = p
    push(.move(p))
  }

  override func mouseUp(with e: NSEvent) {
    guard let last = finger else { return }
    finger = nil
    let p = toDevice(loc(e), clamp: true) ?? last
    if p != last { push(.move(p)) }
    push(.up(p))
  }

  override func scrollWheel(with e: NSEvent) {
    guard !annotate, finger == nil, e.momentumPhase.isEmpty, let f = fitted() else { return }
    let at = toDevice(loc(e), clamp: false)
    if e.phase.isEmpty {  // a mouse wheel: swipes of the scrolled distance
      guard let at else { return }
      let k = e.hasPreciseScrollingDeltas ? onScreen.width / f.width : 40
      scrollBySwipes(at, CGVector(dx: e.scrollingDeltaX * k, dy: e.scrollingDeltaY * k))
      return
    }
    let k = onScreen.width / f.width
    for t in pad.feed(e.phase, at: at, CGVector(dx: e.scrollingDeltaX * k, dy: e.scrollingDeltaY * k), onScreen) { push(t) }
    if pad.isDown && liftTimer == nil {
      liftTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] t in
        MainActor.assumeIsolated {
          guard let self else { return t.invalidate() }
          if let up = self.pad.liftIfQuiet() { self.push(up) }
          if !self.pad.isDown { t.invalidate(); self.liftTimer = nil }
        }
      }
    }
  }

  /// One swipe at a time (the device is busy while it runs), in whole 24-point steps so a tail never becomes a tap.
  private func scrollBySwipes(_ at: CGPoint, _ d: CGVector) {
    if now() - wheel.last >= 0.3 { wheel.pending = .zero }
    wheel.last = now()
    wheel.at = at
    wheel.pending.dx += d.dx; wheel.pending.dy += d.dy
    swipeIfReady()
  }

  private func swipeIfReady() {
    let droid = overlay?.droid, q = overlay?.hid
    guard !wheel.busy, hypot(wheel.pending.dx, wheel.pending.dy) >= 24, finger == nil, !pad.isDown,
          droid != nil || q?.idle == true else { return }
    let s = onScreen, from = inset(wheel.at, s)
    let to = CGPoint(x: min(max(from.x + wheel.pending.dx, 0), s.width), y: min(max(from.y + wheel.pending.dy, 0), s.height))
    wheel.pending = .zero
    wheel.busy = true
    overlay?.clearMarks()
    let done = { [weak self] in
      guard let self else { return }
      self.wheel.busy = false
      if now() - self.wheel.last >= 0.3 { self.wheel.pending = .zero }
      self.swipeIfReady()
    }
    if let droid { return droid.swipe(from, to, then: done) }
    let dev = q!.dev
    q!.run({ try await dev.send(.swipe(from.x, yStart: from.y, xEnd: to.x, yEnd: to.y, delta: SimulatorHIDEvent.defaultSwipeDelta, duration: 0.1)) }, then: done)
  }

  // Annotate: what is under the pointer once it rests 80 ms, one question at a time.
  override func mouseMoved(with e: NSEvent) {
    guard annotate else { return }
    hoverAt = toDevice(loc(e), clamp: false)
    if hoverAt == nil { hoverFrame = nil }
    rest?.invalidate()
    rest = Timer.scheduledTimer(withTimeInterval: 0.08, repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.askHover() } }
  }

  override func mouseExited(with e: NSEvent) { hoverAt = nil; hoverFrame = nil }

  private func askHover() {
    guard annotate, !hoverBusy, let at = hoverAt else { return }
    let done = { [weak self] in
      guard let self else { return }
      self.hoverBusy = false
      if self.hoverAt != nil && self.hoverAt != at { self.askHover() }
    }
    if let droid = overlay?.droid {
      hoverBusy = true
      return droid.hit(at, image: nil) { [weak self] m in
        if let self, self.annotate && self.hoverAt != nil { self.hoverFrame = frameOf(m["el"] as? [String: Any] ?? [:]) }
        done()
      }
    }
    guard let q = overlay?.hid else { return }
    hoverBusy = true
    let sim = q.dev.sim
    q.run(quiet: true, {
      let el = try await element(at: at.x, at.y, in: sim, imagePath: nil)
      await MainActor.run { if self.annotate && self.hoverAt != nil { self.hoverFrame = frameOf(el) } }
    }, then: done)
  }
}

/// An element's frame: iOS's {x, y, width, height}, or the Android bridge's [x, y, w, h].
private func frameOf(_ el: [String: Any]) -> CGRect? {
  if let f = el["frame"] as? [NSNumber], f.count == 4 { return CGRect(x: f[0].doubleValue, y: f[1].doubleValue, width: f[2].doubleValue, height: f[3].doubleValue) }
  guard let f = el["frame"] as? [String: Double], let x = f["x"], let y = f["y"], let w = f["width"], let h = f["height"] else { return nil }
  return CGRect(x: x, y: y, width: w, height: h)
}

// MARK: overlay

@MainActor final class Overlay: NSObject {
  let pid: pid_t
  let token: String
  let panel = OverlayPanel(contentRect: NSRect(x: 0, y: 0, width: 100, height: 100), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
  let view = SimView(frame: NSRect(x: 0, y: 0, width: 100, height: 100))
  private var clients: [ObjectIdentifier: Client] = [:]
  private var lastClient = now()
  private var link: CADisplayLink?
  private var frames = 0, framesAt = 0.0
  // Herdr's window
  private var target: CGWindowID = 0
  private var host = CGRect.null
  private var hostOn = false
  private var resizedAt = -1.0
  private var genie = false  // the window changed size with no corner kept: minimize or restore is playing
  private var lastFind = 0.0
  private var viewport: CGSize?  // the mod's, from edges
  // the mod's copies
  private struct Copy { var seq = -Double.infinity, edges: [Double]?, live = 0.0, hidden = false }
  private var copies: [String: Copy] = [:]
  private var lastTag: String?
  private var shown = false
  // the device
  private(set) var hid: HIDQueue?
  private(set) var droid: Droid?
  private var udid: String?
  private var shownDevice: [String: Any] = [:]  // shown.json's device fields, from attach
  private var stream = 0  // bumped on every attach and detach: events from an older stream are ignored
  private var rotation = "upright"
  private var asked: (next: Int, seen: Int)?  // the last orientation asked for, and the rotation then
  private var pickCount = 0
  private lazy var pickDir: String = {
    let d = NSHomeDirectory() + "/Library/Caches/herdr-sim/overlay-\(getpid())-\(Int(Date().timeIntervalSince1970))"
    try? FileManager.default.createDirectory(atPath: d, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    return d
  }()
  private var exitWatch: DispatchSourceProcess?
  var steps: StepIn?

  init(pid: pid_t, token: String) {
    self.pid = pid
    self.token = token
    super.init()
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    panel.animationBehavior = .none  // the default scale-in would put the panel off its block while it plays
    panel.hidesOnDeactivate = false
    panel.isReleasedWhenClosed = false
    panel.acceptsMouseMovedEvents = true
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    view.overlay = self
    panel.contentView = view

    exitWatch = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: .main)
    exitWatch!.setEventHandler { olog("Herdr (\(pid)) exited"); exit(0) }
    exitWatch!.resume()
    NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] n in
      // Herdr coming to the front lifts its window over the panel: put the panel back at once, not on the next tick.
      guard (n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)?.processIdentifier == pid else { return }
      MainActor.assumeIsolated { if let self, self.shown { self.panel.order(.above, relativeTo: Int(self.target)) } }
    }
    Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.emit(["ev": "ping"]) } }
    Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self else { return }
        if self.clients.values.contains(where: { $0.authed }) { self.lastClient = now() }
        if now() - self.lastClient > 10 { olog("no client for 10 s; exiting"); exit(0) }
      }
    }
    link = NSScreen.screens[0].displayLink(target: self, selector: #selector(tick))
    link!.add(to: .main, forMode: .common)
    link!.isPaused = true
  }

  // MARK: clients

  func connected(_ c: Client) { clients[ObjectIdentifier(c)] = c }
  func gone(_ c: Client) { clients[ObjectIdentifier(c)] = nil }
  func emit(_ obj: [String: Any]) { for c in clients.values where c.authed { c.send(obj) } }
  private func error(_ m: String) { emit(["ev": "error", "message": m]) }

  func line(_ c: Client, _ s: String) {
    let r = (try? JSONSerialization.jsonObject(with: Data(s.utf8))) as? [String: Any] ?? [:]
    let op = r["op"] as? String ?? ""
    guard c.authed else {
      if op == "hello", let t = r["token"] as? String, sameToken(t, token) {
        c.authed = true
        if !view.marks.isEmpty { c.send(drawn) }  // the bar's Clear marks needs it, also in a mod copy that came later
      } else { c.close() }
      return
    }
    func num(_ k: String) -> Double? { (r[k] as? NSNumber)?.doubleValue }
    func pair(_ k: String) -> [Double]? {
      guard let a = r[k] as? [NSNumber], a.count == 2 else { return nil }
      return a.map(\.doubleValue)
    }
    let tag = r["tag"] as? String
    // The mod sends these only for the person's keys, toolbar and phone buttons. Letting go is not stepping in.
    if ["key", "text", "button", "rotate"].contains(op), r["down"] as? Bool ?? true, r["phase"] as? String != "up" { stepIn() }
    switch op {
    case "listDevices":
      Task.detached {
        do {
          let list = try devices().map { ["udid": $0.udid, "name": $0.name, "runtime": $0.runtime, "state": $0.state] }
          c.send(["ev": "devices", "devices": list])
        } catch {
          olog("no iOS simulators: \((error as? Fail)?.msg ?? "\(error)")")  // a Mac without Xcode can still run Android
          c.send(["ev": "devices", "devices": [Any]()])
        }
      }
    case "attach":
      guard let u = r["udid"] as? String else { return error("attach: missing udid") }
      shownDevice = ["platform": "ios", "device": u, "name": r["name"] as? String ?? u]
      if let serial = r["android"] as? String {
        shownDevice.merge(["platform": "android", "serial": serial]) { $1 }
        attachAndroid(u, serial: serial)
      } else { Task { await attach(u) } }
    case "detach": detach()
    case "edges":
      guard let tag, let seq = num("seq"), let l = pair("left"), let t = pair("top"), let rt = pair("right"), let b = pair("bottom") else {
        return error("edges: needs tag, seq, left, top, right, bottom")
      }
      var cp = copies[tag] ?? Copy()
      guard seq > cp.seq else { return }  // an older layout pass that arrived late
      cp.seq = seq
      cp.edges = l + t + rt + b
      cp.live = now()
      cp.hidden = false
      copies[tag] = cp
      lastTag = tag
      if let radius = num("radius") { view.layer!.cornerRadius = radius }
      if let w = num("vw"), let h = num("vh") { viewport = CGSize(width: w, height: h) }
      apply()
    case "lease":
      guard let tag, copies[tag] != nil else { return }
      copies[tag]!.live = now()
      apply()
    case "hide":
      guard let tag else { return }
      copies[tag, default: Copy()].hidden = true
      apply()
    case "key" where droid != nil:
      guard let name = r["name"] as? String else { return error("key: missing name") }
      droid!.send(["key": name])
    case "text" where droid != nil:
      guard let text = r["text"] as? String else { return error("text: missing text") }
      droid!.send(["text": text])
    case "button" where droid != nil:
      if r["phase"] == nil, let name = r["name"] as? String { droid!.send(["key": name]) }  // home, back
    case "rotate" where droid != nil: droid!.send(["rotate": r["dir"] as? String == "left" ? "left" : "right"])
    case "key":
      guard let code = num("code") else { return error("key: missing code") }
      let down = r["down"] as? Bool ?? true
      device { d in try await d.send(.keyboard(direction: down ? .down : .up, keyCode: UInt32(code))) }
    case "text":
      guard let text = r["text"] as? String else { return error("text: missing text") }
      device { d in try await d.send(try textEvents(text)) }
    case "button":
      let name = r["name"] as? String, phase = r["phase"] as? String
      device { d in try await d.button(name, phase: phase) }
    case "rotate": rotate(right: r["dir"] as? String != "left")
    case "annotate":
      view.annotate = r["on"] as? Bool ?? false
      droid?.send(["annotate": view.annotate])
    case "marks": c.send(["ev": "marked", "ref": r["ref"] ?? ""].merging(marks(r)) { a, _ in a })
    case "view": c.send(["ev": "view", "ref": r["ref"] ?? ""].merging(pictured()) { a, _ in a })
    case "quit":
      olog("quit")
      exit(0)
    default: error("unknown op '\(op)'")
    }
  }

  private func device(_ job: @escaping (Device) async throws -> Void) {
    guard let q = hid else { return error("no device attached") }
    let d = q.dev
    q.run { try await job(d) }
  }

  // MARK: device

  private func attach(_ u: String) async {
    detach()
    let mine = stream
    do {
      let d = Device(try connect(u))
      let att = try await d.sim.framebuffer.connect().attach(), turn = try? await turned(d.sim)
      guard stream == mine else { att.cancel(); return }  // detached or attached again meanwhile
      d.attachment = att
      let p = try pointSize(d.sim)
      udid = u
      hid = HIDQueue(d) { [weak self] in self?.error($0) }
      rotation = turn.map { "\($0)" } ?? "upright"
      asked = nil
      view.points = CGSize(width: p.w, height: p.h)
      view.turns = max(0, rotations.firstIndex(of: rotation) ?? 0)
      view.screen.contents = att.initialSurface
      emit(["ev": "attached", "udid": u, "width": p.w, "height": p.h, "scale": p.scale])
      emit(["ev": "rotation", "value": rotation])
      publish(true)
      link?.isPaused = false
      olog("attached \(u)")
      hid!.run { if d.hid == nil { d.hid = try await d.sim.hid.connect() } }  // ~0.5 s: not on the first touch
      Task.detached { [weak self] in
        for await e in att.events {
          switch e {
          case .surfaceChanged(let s?): DispatchQueue.main.async { if self?.stream == mine { self?.view.screen.contents = s } }
          case .frameRendered:
            DispatchQueue.main.async {
              guard let self, self.stream == mine else { return }
              if testing {
                self.frames += 1
                if now() - self.framesAt >= 1 { olog(String(format: "test fps %d", self.frames)); self.frames = 0; self.framesAt = now() }
              }
              CATransaction.begin()
              CATransaction.setDisableActions(true)
              self.view.screen.perform(Selector(("setContentsChanged")))
              CATransaction.commit()
            }
          case .configurationChanged(let cfg):
            if cfg.phase == .settled, let g = try? cfg.activeGeometry() {
              let r = "\(g.rotation)"
              DispatchQueue.main.async { if self?.stream == mine { self?.rotated(r) } }
            }
          case .ended(let why):
            DispatchQueue.main.async {
              guard let self, self.stream == mine else { return }
              olog("stream ended: \(why)")
              self.detach()
              self.emit(["ev": "streamEnded"])
            }
            return
          default: break
          }
        }
      }
    } catch {
      if stream == mine { self.error("attach \(u): \((error as? Fail)?.msg ?? "\(error)")") }
    }
  }

  /// The person acts on the attached device. Its pause key: the udid, or an emulator's serial.
  func stepIn() {
    clearMarks()
    if let key { steps?.on(key) }
  }
  private var key: String? { hid == nil && droid == nil ? nil : (shownDevice["serial"] ?? shownDevice["device"]).map { "simulator:\($0)" } }

  func touch(_ t: Touch) {
    if case .down = t { clearMarks() }
    if testing { olog(String(format: "test touch %@ %.4f", "\(t)", now())) }
    if let droid { droid.touch(t) } else { hid?.touch(t) }
  }

  private func attachAndroid(_ u: String, serial: String) {
    detach()
    let mine = stream
    do {
      droid = try Droid(file: "\(pickDir)/frame-\(mine)") { [weak self] m in self?.fromBridge(m, mine) }
      udid = u
      droid!.send(["attach": ["serial": serial]])
    } catch {
      droid = nil
      self.error("attach \(u): \((error as? Fail)?.msg ?? "\(error)")")
    }
  }

  private func fromBridge(_ m: [String: Any], _ mine: Int) {
    guard stream == mine, let d = droid else { return }  // detached or attached again meanwhile
    func int(_ o: Any?, _ k: String) -> Int? { ((o as? [String: Any])?[k] as? NSNumber)?.intValue }
    if let w = int(m["attached"], "width"), let h = int(m["attached"], "height") {
      do { try d.attached(CGSize(width: w, height: h)) } catch { return self.error((error as? Fail)?.msg ?? "\(error)") }
      d.turn = int(m["attached"], "turn") ?? 0
      d.display = int(m["attached"], "rotation") ?? 0
      rotation = ""
      emit(["ev": "attached", "udid": udid ?? "", "width": w, "height": h, "scale": 1])
      turnedAndroid()
      publish(true)
      link?.isPaused = false
      olog("attached Android \(udid ?? "")")
    } else if let r = int(m["display"], "rotation") {
      d.display = r
      turnedAndroid()
    } else if let w = int(m["frame"], "width"), let h = int(m["frame"], "height") {
      let first = !d.framed
      if let t = int(m["frame"], "rotation"), t != d.turn { d.turn = t; turnedAndroid() }
      d.draw(w, h, into: view.screen)
      if testing {
        olog(String(format: "test frame %dx%d %.4f", w, h, now()))
        frames += 1
        if now() - framesAt >= 1 { olog(String(format: "test fps %d", frames)); frames = 0; framesAt = now() }
      }
      if first { apply() }
    } else if m["swiped"] != nil {
      d.swipeDone()
    } else if let h = m["hit"] as? [String: Any] {
      d.hitDone(h)
    } else if let e = m["error"] as? String {
      self.error(e)
    } else if let why = m["ended"] as? String {
      olog("stream ended: \(why)")
      detach()
      emit(["ev": "streamEnded"])
    }
  }

  /// shown.json: the attached device, or none.
  private func publish(_ on: Bool) {
    guard let p = shownPath else { return }
    if !on { unlink(p); return }
    var o = shownDevice
    o["at"] = ms()
    o["view"] = true
    o["marks"] = true
    guard let d = try? JSONSerialization.data(withJSONObject: o), writeAtomic(p, String(decoding: d, as: UTF8.self)) else { return olog("cannot write \(p)") }
  }

  private func detach() {
    publish(false)
    clearMarks()
    view.lift()
    stream += 1
    hid?.dev.attachment?.cancel()
    hid = nil
    droid?.close()
    droid = nil
    udid = nil
    view.screen.contents = nil
    view.annotate = false
    link?.isPaused = true
    apply()
  }

  /// Android: the panel shows the screen upright (the display's rotation); the frames, as the emulator turned them,
  /// are turned the rest of the way. Clockwise turns for the view and the mod, counterclockwise ones from Android.
  private func turnedAndroid() {
    guard let d = droid else { return }
    clearMarks()
    rotated(rotations[(4 - d.display) % 4])  // first: it sets iOS's view turns
    view.points = d.frameShape
    view.turns = (d.turn - d.display + 4) % 4
    if testing { olog("test turned frames \(d.turn) display \(d.display) view turns \(view.turns)") }
    apply()
  }

  private func rotated(_ r: String) {
    guard r != rotation else { return }
    rotation = r
    clearMarks()
    view.turns = max(0, rotations.firstIndex(of: r) ?? 0)
    view.pickFrames = []
    view.hoverFrame = nil
    emit(["ev": "rotation", "value": r])
  }

  private func rotate(right: Bool) {
    let seen = max(0, rotations.firstIndex(of: rotation) ?? 0)
    // An orientation the app ignored (most skip upside down) leaves the rotation where it was: go on from the one asked for.
    let base = asked.flatMap { $0.seen == seen ? $0.next : nil } ?? seen
    let next = (base + (right ? 1 : 3)) % 4
    asked = (next, seen)
    let mine = stream
    device { d in
      let r = try await d.rotate(orientations[next])
      await MainActor.run { if self.stream == mine { self.rotated(r) } }
    }
  }

  func pick(_ at: CGPoint) {
    if let droid {
      pickCount += 1
      return droid.hit(at, image: "\(pickDir)/pick-\(pickCount).png") { [weak self] m in
        guard let self, self.view.annotate else { return }
        guard let el = m["el"] as? [String: Any], let f = frameOf(el) else { return self.error("no element at (\(Int(at.x)), \(Int(at.y)))") }
        self.view.pickFrames.append(f)
        self.emit(["ev": "pick", "label": el["label"] ?? NSNull(), "type": el["type"] ?? NSNull(), "id": el["id"] ?? NSNull(),
                   "frame": [f.minX, f.minY, f.width, f.height], "imagePath": m["image"] ?? NSNull()])
      }
    }
    guard let q = hid else { return }
    pickCount += 1
    let path = "\(pickDir)/pick-\(pickCount).png", sim = q.dev.sim
    q.run {
      let el = try await element(at: at.x, at.y, in: sim, imagePath: path)
      await MainActor.run {
        guard self.view.annotate, let f = frameOf(el) else { return }
        self.view.pickFrames.append(f)
        self.emit(["ev": "pick", "label": el["label"] ?? NSNull(), "type": el["type"] ?? NSNull(), "id": el["identifier"] ?? NSNull(),
                   "frame": [f.minX, f.minY, f.width, f.height], "imagePath": path])
      }
    }
  }

  // MARK: marks

  private var markTimer: Timer?

  private func marks(_ r: [String: Any]) -> [String: Any] {
    if r["clear"] as? Bool == true {
      if let k = r["key"] as? String, k != key { return ["marks": 0] }
      let from = r["from"] as? String
      show(marks: r["from"] == nil ? [] : view.marks.filter { $0.by != from })
      return ["marks": view.marks.count]
    }
    guard let key, r["key"] as? String == key, shown, hostOn else {
      return ["error": "The Simulator panel does not show this device now (it is closed, covered by a menu, or shows something else), so there is nowhere to draw. Nothing was drawn."]
    }
    let by = r["by"] as? String, quests = r["quests"] as? [String] ?? []
    if steps?.refuses(key, by, quests) == true { return ["error": "The person stepped in or took the device back. Nothing was drawn."] }
    var all = view.marks
    for (i, o) in (r["marks"] as? [[String: Any]] ?? []).enumerated() {
      guard let m = Mark(o, by: by, quests: quests, until: now() + 30) else { return ["error": "mark \(i + 1) is not a mark. Nothing was drawn."] }
      guard m.on(view.onScreen) else { return ["error": "mark \(i + 1) is outside the screen: use the coordinates of simulator_screenshot. Nothing was drawn."] }
      all.append(m)
    }
    guard all.count <= 20 else { return ["error": "There are \(view.marks.count) marks on this device already, and at most 20 fit. Nothing was drawn: clear them first, or draw fewer."] }
    show(marks: all)
    return ["marks": all.count]
  }

  /// The person or an agent touches the device, it turned or it is another one: marks cannot follow what is under them.
  func clearMarks() { show(marks: []) }

  private var drawn: [String: Any] {
    ["ev": "marks", "key": key ?? "", "count": view.marks.count, "by": Array(Set(view.marks.compactMap(\.by))).sorted()]
  }

  private func show(marks: [Mark]) {
    guard marks.count != view.marks.count else { return }  // only ever added to or filtered
    view.marks = marks
    emit(drawn)
    if marks.isEmpty { markTimer?.invalidate(); markTimer = nil }
    if !marks.isEmpty && markTimer == nil {
      markTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
        MainActor.assumeIsolated {
          guard let self, let key = self.key else { return }
          let t = now()
          self.show(marks: self.view.marks.filter { $0.until > t && self.steps?.refuses(key, $0.by, $0.quests) != true })
        }
      }
    }
  }

  // MARK: placement

  @objc func tick(_ l: CADisplayLink) {
    let t = now()
    var d = describeWindow(target)
    // Gone, hidden or not the mod's size: Herdr may have another window now.
    let wrong = d.map { v in viewport.map { abs($0.width - v.frame.width) >= 2 || abs($0.height - v.frame.height) >= 2 } ?? false } ?? true
    if (d?.on != true || wrong) && t - lastFind > 0.5 {
      lastFind = t
      if let w = mainWindow(of: pid, size: viewport), w != target {
        target = w
        d = describeWindow(w)
        olog("following window \(w)")
      }
    }
    let on = d?.on == true, b = d?.frame ?? .null
    if on && !host.isNull && b.size != host.size {
      // A live resize keeps the opposite corner where it was; the genie moves all four. Only the genie hides the panel,
      // so a resize the mod sends no edges for (its block keeps its size) is followed by the anchored edges alone.
      let corners = { (r: CGRect) in [CGPoint(x: r.minX, y: r.minY), CGPoint(x: r.maxX, y: r.minY), CGPoint(x: r.minX, y: r.maxY), CGPoint(x: r.maxX, y: r.maxY)] }
      if !corners(b).contains(where: corners(host).contains) { genie = true }
      resizedAt = t
    }
    if genie && t - resizedAt >= 0.15 { genie = false }
    hostOn = on
    if on { host = b }
    apply()
  }

  /// Shows the panel where the current copy's edges put it, or hides it.
  private func apply() {
    let t = now()
    let live = copies.filter { !$0.value.hidden && $0.value.edges != nil && t - $0.value.live < 0.6 }
    let tag = lastTag.flatMap { live[$0] != nil ? $0 : nil } ?? live.max { $0.value.live < $1.value.live }?.key
    var want: CGRect?
    if let tag, let e = copies[tag]?.edges, hostOn, !genie, hid != nil || (droid?.size.width ?? 0) > 0 {
      let x0 = host.width * e[0] + e[1], y0 = host.height * e[2] + e[3]
      let x1 = host.width * e[4] + e[5], y1 = host.height * e[6] + e[7]
      if x1 - x0 >= 1 && y1 - y0 >= 1 { want = CGRect(x: host.minX + x0, y: host.minY + y0, width: x1 - x0, height: y1 - y0) }
    }
    if let droid {
      // Frames at the panel's pixel size, only while it is wanted on screen.
      let scale = (panel.screen ?? NSScreen.main)!.backingScaleFactor
      droid.want(want.map { CGSize(width: $0.width * scale, height: $0.height * scale) })
      if !droid.framed { want = nil }  // nothing to show until the first frame: no black flash
    }
    guard let g = want else {
      if shown { view.lift(); panel.orderOut(nil); shown = false }
      return
    }
    let frame = NSRect(x: g.minX, y: NSScreen.screens[0].frame.height - g.maxY, width: g.width, height: g.height)
    if panel.frame != frame { panel.setFrame(frame, display: false) }
    if !shown || windowIDsAbove(target).last.map(Int.init) != panel.windowNumber {
      panel.order(.above, relativeTo: Int(target))
      shown = true
    }
  }

  /// The panel's picture and its place in Herdr's window, taken in one go on the main thread; an error while it is hidden.
  private func pictured() -> [String: Any] {
    guard shown, hostOn, !host.isNull else { return ["error": "the device's screen is not on screen now"] }
    guard let img = view.picture(panel.backingScaleFactor), let png = NSBitmapImageRep(cgImage: img).representation(using: .png, properties: [:]) else {
      return ["error": "the device's screen could not be read"]
    }
    let f = panel.frame, top = NSScreen.screens[0].frame.height - f.maxY
    return ["png": png.base64EncodedString(), "place": ["page": ["x": f.minX - host.minX, "y": top - host.minY, "w": f.width, "h": f.height],
                                                        "herdr": ["w": host.width, "h": host.height]] as [String: Any]]
  }

  // MARK: test hook

  func inject(_ line: String) {
    let p = line.split(separator: " ").map(String.init)
    olog(String(format: "test in %@ %.4f", line, now()))
    guard p.count >= 3, let x = Double(p[1]), let y = Double(p[2]) else { return olog("test input: bad line '\(line)'") }
    let wp = NSPoint(x: x, y: view.bounds.height - y)
    let types: [String: NSEvent.EventType] = ["down": .leftMouseDown, "drag": .leftMouseDragged, "up": .leftMouseUp, "move": .mouseMoved]
    if let type = types[p[0]] {
      guard let e = NSEvent.mouseEvent(with: type, location: wp, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                       windowNumber: panel.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1) else { return }
      // A moved event reaches tracking-area owners, not through sendEvent's hit test.
      if type == .mouseMoved { view.mouseMoved(with: e) } else { panel.sendEvent(e) }
      return
    }
    guard p[0] == "scroll", p.count == 6, let dx = Int32(p[3]), let dy = Int32(p[4]) else { return olog("test input: bad line '\(line)'") }
    let phases: [String: Int64] = ["began": 1, "changed": 2, "ended": 4, "wheel": 0]
    guard let phase = phases[p[5]], let ev = CGEvent(scrollWheelEvent2Source: nil, units: phase == 0 ? .line : .pixel, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) else { return }
    let s = panel.convertPoint(toScreen: wp)
    ev.location = CGPoint(x: s.x, y: NSScreen.screens[0].frame.height - s.y)
    if phase != 0 {
      ev.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
      ev.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
      ev.setIntegerValueField(.scrollWheelEventPointDeltaAxis1, value: Int64(dy))
      ev.setIntegerValueField(.scrollWheelEventPointDeltaAxis2, value: Int64(dx))
    }
    if let e = NSEvent(cgEvent: ev) { view.scrollWheel(with: e) }
  }
}

private func readTestInput(_ path: String, _ o: Overlay) {
  Thread.detachNewThread {
    while true {
      guard let f = fopen(path, "r") else { sleep(1); continue }  // blocks until a writer opens the fifo
      var buf: UnsafeMutablePointer<CChar>?, cap = 0
      while getline(&buf, &cap, f) > 0 {
        let line = String(cString: buf!).trimmingCharacters(in: .whitespacesAndNewlines)
        DispatchQueue.main.async { MainActor.assumeIsolated { o.inject(line) } }
      }
      free(buf)
      fclose(f)
    }
  }
}

func overlay(_ args: [String]) -> Never {
  func opt(_ name: String) -> String? { args.firstIndex(of: name).flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil } }
  guard let pid = opt("--herdr-pid").flatMap({ pid_t($0) }), let portFile = opt("--port-file") else {
    fail("usage: herdr-sim overlay --herdr-pid <pid> --port-file <path>")
  }
  guard kill(pid, 0) == 0 || errno == EPERM else { fail("overlay: no process \(pid)") }
  signal(SIGPIPE, SIG_IGN)  // a client gone mid-write must not kill the helper
  var bytes = [UInt8](repeating: 0, count: 16)
  guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { fail("overlay: no random token") }
  let token = bytes.map { String(format: "%02x", $0) }.joined()
  return MainActor.assumeIsolated {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)  // no Dock icon, and never the active app
    let o = Overlay(pid: pid, token: token)
    let dir = (portFile as NSString).deletingLastPathComponent
    o.steps = StepIn(dir: dir)
    shownPath = dir + "/shown.json"
    unlink(shownPath!)  // an earlier helper's, if it died
    atexit { if let p = shownPath { unlink(p) } }
    listenTCP(portFile: portFile, token: token, o)
    if let fifo = ProcessInfo.processInfo.environment["HERDR_SIM_TEST_INPUT"] { readTestInput(fifo, o) }
    app.run()
    exit(0)
  }
}
