// Marks an agent draws on a page (browser_mark; PROTOCOL.md §11): boxes, circles, arrows and labels for the person to look at.
// A native layer over the web view, like AgentCursor: never in the page, never hit by a click. The page only says where a
// marked element is (agentjs.swift, H.place and H.follow).
import AppKit
import WebKit

let markMax = 20, markText = 80, markSecs = 30.0
var nextMark = 1 // never used again, so what an earlier page still says is about no mark here

struct Mark {
  let id: Int
  let shape: String
  let text: String
  let ref: Bool // around an element, which it follows; else at a place of its own, until the page scrolls
  let from: NSPoint? // where an arrow at a place starts
  var box: NSRect // CSS px in the viewport: the element's, or the mark's own (an arrow's head, a label's top left)
  var on = true // false while its element is hidden, or scrolled out of what holds it
  var until = Date().addingTimeInterval(markSecs)
}

/// The colours and sizes of the approved board (StepIn.dc.html), the same for every agent.
final class MarkLayer: NSView {
  var marks: [Mark] = [] { didSet { needsDisplay = true } }
  weak var by: Group?
  static let line = hexColor("#1d7f57")!, tag = hexColor("#34c78b")!
  static let words: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 12, weight: .semibold), .foregroundColor: AgentCursor.ink]
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func setFrameSize(_ s: NSSize) { super.setFrameSize(s); needsDisplay = true }
  var zoom: CGFloat { max(0.1, (superview as? WKWebView)?.pageZoom ?? 1) }
  /// A mark's place in the view's points.
  func place(_ m: Mark) -> NSRect { NSRect(x: m.box.minX * zoom, y: m.box.minY * zoom, width: m.box.width * zoom, height: m.box.height * zoom) }
  func inView(_ m: Mark) -> Bool { m.on && place(m).insetBy(dx: -0.5, dy: -0.5).intersects(bounds) }
  override func draw(_ dirty: NSRect) { for m in marks where inView(m) { draw(m) } }

  private func draw(_ m: Mark) {
    let e = place(m)
    // 8 px around the element, but on the page where the element is.
    let x0 = e.minX >= 0 ? max(e.minX - 8, 2) : e.minX - 8, y0 = e.minY >= 0 ? max(e.minY - 8, 2) : e.minY - 8
    let x1 = e.maxX <= bounds.maxX ? min(e.maxX + 8, bounds.maxX - 2) : e.maxX + 8, y1 = e.maxY <= bounds.maxY ? min(e.maxY + 8, bounds.maxY - 2) : e.maxY + 8
    let around = m.ref ? NSRect(x: x0, y: y0, width: x1 - x0, height: y1 - y0) : e
    let size = tagSize(m.text)
    switch m.shape {
    case "arrow":
      if let from = m.from {
        let tail = NSPoint(x: from.x * zoom, y: from.y * zoom), right = tail.x >= e.minX
        arrow(tail, e.origin)
        tag(m.text, NSPoint(x: right ? tail.x + 4 : tail.x - 4 - size.width, y: tail.y - size.height / 2))
        return
      }
      // From below right as on the board, or the first other corner with room; else to the middle of what shows of it.
      for (sx, sy) in [(1.0, 1.0), (-1, 1), (1, -1), (-1, -1)] {
        let head = NSPoint(x: (sx > 0 ? around.maxX : around.minX) + 4 * sx, y: (sy > 0 ? around.maxY : around.minY) + 7 * sy)
        let tail = NSPoint(x: head.x + 74 * sx, y: head.y + 32 * sy)
        let words = NSRect(x: sx > 0 ? tail.x + 4 : tail.x - 4 - size.width, y: tail.y - size.height / 2, width: size.width, height: size.height)
        guard bounds.contains(words.union(NSRect(origin: head, size: .zero)).insetBy(dx: -2, dy: -2)), bounds.contains(head) else { continue }
        arrow(tail, head); tag(m.text, words.origin)
        return
      }
      let seen = e.intersection(bounds), head = NSPoint(x: seen.midX, y: seen.midY)
      let sx: CGFloat = head.x < bounds.midX ? 1 : -1, sy: CGFloat = head.y < bounds.midY ? 1 : -1
      let tail = NSPoint(x: head.x + 74 * sx, y: head.y + 32 * sy)
      arrow(tail, head); tag(m.text, NSPoint(x: sx > 0 ? tail.x + 4 : tail.x - 4 - size.width, y: tail.y - size.height / 2))
    case "label":
      if m.ref { beside(around, m.text) } else { tag(m.text, e.origin) }
    default:
      // Around a rectangle an ellipse needs √2 of its size.
      let r = m.shape == "circle" && m.ref ? e.insetBy(dx: -e.width * 0.207 - 4, dy: -e.height * 0.207 - 4) : around
      stroke(m.shape == "circle" ? NSBezierPath(ovalIn: r) : NSBezierPath(roundedRect: r, xRadius: min(12, r.width / 2), yRadius: min(12, r.height / 2)))
      beside(r, m.text)
    }
  }
  private func stroke(_ p: NSBezierPath) {
    MarkLayer.line.setStroke()
    p.lineWidth = 2.5; p.lineCapStyle = .round; p.lineJoinStyle = .round
    p.stroke()
  }
  private func arrow(_ tail: NSPoint, _ head: NSPoint) {
    let dx = tail.x - head.x, dy = tail.y - head.y
    let bend = NSPoint(x: head.x + dx * 0.16, y: head.y + dy * 0.56), p = NSBezierPath()
    p.move(to: tail)
    p.curve(to: head, controlPoint1: NSPoint(x: tail.x - dx * 0.49, y: tail.y), controlPoint2: bend)
    let back = atan2(bend.y - head.y, bend.x - head.x)
    for turn in [0.49, -0.49] { p.move(to: head); p.line(to: NSPoint(x: head.x + 12 * cos(back + turn), y: head.y + 12 * sin(back + turn))) }
    stroke(p)
  }
  private func tagSize(_ text: String) -> NSSize {
    guard !text.isEmpty else { return .zero }
    let s = (text as NSString).boundingRect(with: NSSize(width: max(40, min(280, bounds.width - 20)), height: .greatestFiniteMagnitude), options: .usesLineFragmentOrigin, attributes: MarkLayer.words).size
    return NSSize(width: ceil(s.width) + 16, height: ceil(s.height) + 9)
  }
  /// Under the lower left corner of `r`, or over it where the page ends.
  private func beside(_ r: NSRect, _ text: String) {
    let h = tagSize(text).height
    tag(text, NSPoint(x: r.minX, y: r.maxY + 4 + h <= bounds.maxY || r.minY - 4 - h < 0 ? r.maxY + 4 : r.minY - 4 - h))
  }
  /// The text on its tag, moved so that all of it shows.
  private func tag(_ text: String, _ at: NSPoint) {
    guard !text.isEmpty else { return }
    let s = tagSize(text)
    let r = NSRect(x: max(2, min(at.x, bounds.maxX - s.width - 2)), y: max(2, min(at.y, bounds.maxY - s.height - 2)), width: s.width, height: s.height)
    MarkLayer.tag.setFill(); NSBezierPath(roundedRect: r, xRadius: 4, yRadius: 4).fill()
    (text as NSString).draw(with: NSRect(x: r.minX + 8, y: r.minY + 4.5, width: r.width - 16, height: r.height - 9), options: .usesLineFragmentOrigin, attributes: MarkLayer.words)
  }
}

/// browser_mark. All of the call is drawn or nothing; `run` checked the permission, and it is checked again once the page answered.
func drawMarks(_ t: Tab, _ g: Group, _ j: Job) {
  let list = j.args["marks"] as? [[String: Any]] ?? [], first = nextMark
  let texts = list.map { visible(oneLine($0["text"] as? String ?? "")).trimmingCharacters(in: .whitespaces) }
  let none = "Nothing was drawn."
  if texts.contains(where: { $0.unicodeScalars.count > markText }) { j.fail("a mark's text is over \(markText) characters. \(none)"); return }
  if let i = list.indices.first(where: { list[$0]["shape"] as? String == "label" && texts[$0].isEmpty }) { j.fail("mark \(i + 1): a label needs text. \(none)"); return }
  if list.isEmpty { if t.marks?.by === g { setMarks(t, []) }; j.reply(["marks": 0, "offscreen": 0]); return } // clear alone: the caller's marks only
  nextMark += list.count
  lib(t, "place", ["marks": list, "first": first]) { r in
    guard !j.done else { return }
    guard tabsById[t.id] === t else { j.fail("the tab was closed"); return }
    if let why = stoppedReason(t, g, j) { j.fail(why); return }
    guard case .success(let o) = r, let boxes = o["boxes"] as? [[String: Any]], boxes.count == list.count else {
      if case .failure(let e) = r { j.fail("\(e.msg). \(none)") } else { j.fail(none) }
      return
    }
    // Marks of an agent that drove this tab before are not kept: only one agent may draw on a tab, and `sweepMarks` ends them too.
    let kept = j.args["clear"] as? Bool == true || t.marks?.by !== g ? [] : t.marks?.marks ?? []
    guard kept.count + list.count <= markMax else {
      j.fail("at most \(markMax) marks on a page, and it has \(kept.count): wait until they go, or pass clear: true. \(none)"); return
    }
    let new = list.indices.map { i -> Mark in
      let m = list[i], shape = m["shape"] as? String ?? "box", ref = m["ref"] is NSNumber
      let from = shape == "arrow" && !ref ? NSPoint(x: num(m["x"]) ?? 0, y: num(m["y"]) ?? 0) : nil
      return Mark(id: first + i, shape: shape, text: texts[i], ref: ref, from: from, box: markBox(boxes[i]) ?? .zero, on: boxes[i]["on"] as? Bool ?? true)
    }
    setMarks(t, kept + new, by: g)
    let now = t.marks?.marks ?? []
    var r: [String: Any] = ["marks": now.count, "offscreen": now.filter { t.marks?.inView($0) == false }.count, "shown": pagePlace(t) != nil]
    if r["shown"] as? Bool == false { r["note"] = "The person does not see this tab now. Marks go away after \(Int(markSecs)) seconds." }
    j.reply(r)
  }
}

func markBox(_ b: [String: Any]) -> NSRect? {
  guard let x = num(b["x"]), let y = num(b["y"]), let w = num(b["w"]), let h = num(b["h"]) else { return nil }
  return NSRect(x: x, y: y, width: w, height: h)
}

/// The marks on a tab from now on; the page follows these and no others. The layer is there only while there are some.
func setMarks(_ t: Tab, _ marks: [Mark], by g: Group? = nil) {
  if t.marks == nil && marks.isEmpty { return }
  let l = t.marks ?? MarkLayer(frame: t.web.bounds)
  if let g = g { l.by = g }
  l.marks = marks
  if marks.isEmpty { dropMarks(t) } else if t.marks == nil {
    t.marks = l
    l.autoresizingMask = [.width, .height]; l.clipsToBounds = true
    if let c = cursors[t.id], c.superview === t.web { t.web.addSubview(l, positioned: .below, relativeTo: c) } else { t.web.addSubview(l) }
  }
  lib(t, "follow", ["ids": marks.map { $0.id }]) { _ in }
}
/// The page they were on is gone, and what followed them there too.
func dropMarks(_ t: Tab) { t.marks?.removeFromSuperview(); t.marks = nil }

/// Every 250 ms (`sendGroups`): the marks whose 30 s are over, and all of a tab's where its agent may not act any more.
func sweepMarks() {
  for t in tabsById.values {
    guard let l = t.marks else { continue }
    let may = l.by.map { t.agent || driveAllowed($0, t.id) } == true && pausedNow(t) == nil
    let left = may ? l.marks.filter { $0.until > Date() } : []
    if left.count < l.marks.count { setMarks(t, left) }
  }
}

/// Where the marked elements are now. Only our private world can post here.
final class MarkHandler: NSObject, WKScriptMessageHandler {
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    guard let t = tabsById.values.first(where: { $0.web === m.webView }), let l = t.marks, let news = m.body as? [[String: Any]] else { return }
    var marks = l.marks
    for n in news {
      guard let i = marks.firstIndex(where: { $0.id == (n["id"] as? NSNumber)?.intValue }) else { continue }
      if n["gone"] as? Bool == true { marks.remove(at: i); continue }
      marks[i].on = n["on"] as? Bool ?? false
      if let b = markBox(n) { marks[i].box = b }
    }
    if marks.isEmpty { dropMarks(t) } else { l.marks = marks }
  }
}
let markHandler = MarkHandler()

/// Tests only (--ephemeral): the marks on a tab, and the picture `view {place}` would give. `secs`: how long they have from
/// now. `press` [x, y]: the shown window's own choice of view at that point gets a move and a click; `hit` is what it is.
func marksNow(_ c: Conn, _ t: Tab, _ m: [String: Any]) {
  var hit = ""
  if let at = m["press"] as? [Double], at.count == 2, let v = win.contentView {
    let p = NSPoint(x: at[0], y: v.bounds.height - at[1]), to = v.hitTest(p)
    hit = to === t.web && win.firstResponder === t.web ? "web" : String(describing: to)
    for (type, send) in [(.mouseMoved, NSResponder.mouseMoved), (.leftMouseDown, NSResponder.mouseDown), (.leftMouseUp, NSResponder.mouseUp)] as [(NSEvent.EventType, (NSResponder) -> (NSEvent) -> Void)] {
      if let to = to, let e = NSEvent.mouseEvent(with: type, location: p, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: win.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 0) { send(to)(e) }
    }
  }
  if let s = num(m["secs"]), let l = t.marks { for i in l.marks.indices { l.marks[i].until = Date().addingTimeInterval(s) } }
  let all = (t.marks?.marks ?? []).map { m -> [String: Any] in
    let r = t.marks!.place(m)
    return ["id": m.id, "shape": m.shape, "x": r.minX, "y": r.minY, "w": r.width, "h": r.height, "on": m.on, "left": m.until.timeIntervalSinceNow * 1000]
  }
  let j = Job(conn: c, id: "marksNow", tool: "view", args: [:]), layer = t.web.subviews.contains { $0 is MarkLayer }
  screenshot(t, j, onScreen: true) { d in j.reply(["marks": all, "layer": layer, "hit": hit, "shot": d["data"] ?? "", "w": t.web.bounds.width, "h": t.web.bounds.height]) }
}
