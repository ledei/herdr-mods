// Presses Tab in a hidden web view set up like the one Atelier runs in (helpers/web/main.swift) and prints, as one line
// of JSON, what had the focus after each press. The Mac skips buttons in web pages unless they carry a tabindex.
// Usage: tab <url> <JavaScript that is true when the page is ready> <JavaScript run after each press> <presses>
import AppKit
import WebKit

let args = CommandLine.arguments
guard args.count == 5, let url = URL(string: args[1]), let presses = Int(args[4]) else { print("{\"error\":\"usage\"}"); exit(2) }
let app = NSApplication.shared
app.setActivationPolicy(.prohibited) // no Dock icon, and never in front of what the person does

let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
/** Tells the page that it has the keyboard, as the real window does: without that nothing in it matches :focus. */
final class KeyWindow: NSWindow {
  override var canBecomeKey: Bool { true }
  override var isKeyWindow: Bool { true }
}
let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 807, height: 836), configuration: config)
let window = KeyWindow(contentRect: web.frame, styleMask: [.borderless], backing: .buffered, defer: false) // never ordered in
window.contentView = web
window.makeFirstResponder(web)
NotificationCenter.default.post(name: NSWindow.didBecomeKeyNotification, object: window)

func answer(_ value: [String: Any]) -> Never {
  print(String(data: try! JSONSerialization.data(withJSONObject: value), encoding: .utf8)!)
  exit(value["error"] == nil ? 0 : 1)
}
func after(_ seconds: Double, _ run: @escaping () -> Void) { DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: run) }
func key(_ type: NSEvent.EventType) -> NSEvent {
  NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                   windowNumber: window.windowNumber, context: nil, characters: "\t", charactersIgnoringModifiers: "\t",
                   isARepeat: false, keyCode: 48)!
}
var seen: [String] = []
func press() {
  if seen.count == presses { answer(["focus": seen, "allControls": app.isFullKeyboardAccessEnabled]) }
  web.keyDown(with: key(.keyDown)); web.keyUp(with: key(.keyUp))
  after(0.05) {
    web.evaluateJavaScript(args[3]) { value, _ in seen.append(value as? String ?? ""); press() }
  }
}
func ready() {
  web.evaluateJavaScript(args[2]) { value, _ in
    if value as? Bool == true { press() } else { after(0.05, ready) }
  }
}
after(20) { answer(["error": "the page was not ready in time", "focus": seen]) }
web.load(URLRequest(url: url))
ready()
app.run()
