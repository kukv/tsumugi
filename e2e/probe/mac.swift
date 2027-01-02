// 一時の試し。マージ前に消す
import AppKit
import ApplicationServices
import Carbon

func out(_ s: String) { print(s); fflush(stdout) }
let a = Array(CommandLine.arguments.dropFirst())
let src = CGEventSource(stateID: .hidSystemState)

func key(_ code: CGKeyCode, _ flags: CGEventFlags = []) {
  for down in [true, false] {
    let e = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: down)!
    e.flags = flags
    e.post(tap: .cghidEventTap)
    usleep(25_000)
  }
}
func flags(_ s: String) -> CGEventFlags {
  var f: CGEventFlags = []
  if s.contains("c") { f.insert(.maskCommand) }
  if s.contains("s") { f.insert(.maskShift) }
  if s.contains("t") { f.insert(.maskControl) }
  if s.contains("o") { f.insert(.maskAlternate) }
  return f
}
func mouse(_ type: CGEventType, _ p: CGPoint) {
  CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
}
let plain: [Character: CGKeyCode] = [
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14,
  "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27,
  "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ",": 43, "/": 44, "n": 45,
  "m": 46, ".": 47, " ": 49,
]
func source() -> String {
  let s = TISCopyCurrentKeyboardInputSource().takeRetainedValue()
  return id(s)
}
func id(_ s: TISInputSource) -> String {
  guard let p = TISGetInputSourceProperty(s, kTISPropertyInputSourceID) else { return "?" }
  return Unmanaged<CFString>.fromOpaque(p).takeUnretainedValue() as String
}
func flag(_ s: TISInputSource, _ k: CFString) -> Bool {
  guard let p = TISGetInputSourceProperty(s, k) else { return false }
  return CFBooleanGetValue(Unmanaged<CFBoolean>.fromOpaque(p).takeUnretainedValue())
}

final class Source: NSView, NSDraggingSource {
  var file = URL(fileURLWithPath: "/")
  func draggingSession(_ s: NSDraggingSession, sourceOperationMaskFor c: NSDraggingContext) -> NSDragOperation { .copy }
  func draggingSession(_ s: NSDraggingSession, endedAt p: NSPoint, operation: NSDragOperation) {
    out("drag ended operation=\(operation.rawValue)")
    exit(0)
  }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func draw(_ r: NSRect) { NSColor.systemRed.setFill(); r.fill() }
  override func mouseDragged(with e: NSEvent) {
    let item = NSDraggingItem(pasteboardWriter: file as NSURL)
    item.setDraggingFrame(NSRect(x: 0, y: 0, width: 32, height: 32), contents: NSImage(size: NSSize(width: 32, height: 32)))
    beginDraggingSession(with: [item], event: e, source: self)
    out("drag began")
  }
}

switch a[0] {
case "front":
  let f = NSWorkspace.shared.frontmostApplication
  out("front \(f?.processIdentifier ?? 0) \(f?.localizedName ?? "") screen \(NSScreen.main?.frame ?? .zero)")
case "activate":
  let r = NSRunningApplication(processIdentifier: pid_t(a[1])!)
  out("activate \(r?.activate(options: []) ?? false) policy \(r?.activationPolicy.rawValue ?? -1)")
case "key": key(CGKeyCode(a[1])!, flags(a.count > 2 ? a[2] : ""))
case "type":
  for c in a[1] {
    if c == "\"" { key(39, .maskShift) } else if let k = plain[c] { key(k) } else { out("no key \(c)") }
  }
case "unicode":
  for c in a[1] {
    var u = Array(String(c).utf16)
    for down in [true, false] {
      let e = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: down)!
      e.keyboardSetUnicodeString(stringLength: u.count, unicodeString: &u)
      e.post(tap: .cghidEventTap)
      usleep(25_000)
    }
  }
case "clip":
  let pb = NSPasteboard.general
  pb.clearContents()
  if a[1] == "text" { pb.setString(a[2], forType: .string) }
  if a[1] == "file" { pb.writeObjects([URL(fileURLWithPath: a[2]) as NSURL]) }
  if a[1] == "png" { pb.setData(try! Data(contentsOf: URL(fileURLWithPath: a[2])), forType: .png) }
  out("clip \(pb.types?.map(\.rawValue) ?? [])")
case "paste?": out("clipboard=\(NSPasteboard.general.string(forType: .string) ?? "nil")")
case "click":
  let p = CGPoint(x: Double(a[1])!, y: Double(a[2])!)
  mouse(.mouseMoved, p); usleep(50_000); mouse(.leftMouseDown, p); usleep(50_000); mouse(.leftMouseUp, p)
case "ime":
  let all = TISCreateInputSourceList(nil, true).takeRetainedValue() as! [TISInputSource]
  out("now \(source())")
  for s in all where id(s).lowercased().contains("kotoeri") || id(s).contains("Japanese") {
    out("\(id(s)) enabled=\(flag(s, kTISPropertyInputSourceIsEnabled)) enableCapable=\(flag(s, kTISPropertyInputSourceIsEnableCapable)) selectCapable=\(flag(s, kTISPropertyInputSourceIsSelectCapable))")
  }
case "select":
  let all = TISCreateInputSourceList(nil, true).takeRetainedValue() as! [TISInputSource]
  for want in a[1...] {
    guard let s = all.first(where: { id($0) == want }) else { out("none \(want)"); continue }
    out("enable \(want) \(TISEnableInputSource(s)) select \(TISSelectInputSource(s))")
    RunLoop.current.run(until: Date().addingTimeInterval(0.5))
    out("now \(source())")
  }
case "drag":
  // drag <file> <x> <y>: 左上の小さな窓から (x, y) まで、本物のポインタで運ぶ
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  let h = NSScreen.main!.frame.height
  let w = NSWindow(contentRect: NSRect(x: 20, y: h - 120, width: 60, height: 60), styleMask: [.borderless], backing: .buffered, defer: false)
  let v = Source(frame: NSRect(x: 0, y: 0, width: 60, height: 60))
  v.file = URL(fileURLWithPath: a[1])
  w.contentView = v
  w.level = .floating
  w.orderFrontRegardless()
  let to = CGPoint(x: Double(a[2])!, y: Double(a[3])!)
  let from = CGPoint(x: 50, y: 90)
  Thread.detachNewThread {
    usleep(500_000)
    mouse(.mouseMoved, from); usleep(100_000)
    mouse(.leftMouseDown, from); usleep(100_000)
    for i in 1...20 {
      let t = Double(i) / 20
      mouse(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t))
      usleep(40_000)
    }
    usleep(300_000)
    mouse(.leftMouseUp, to)
    sleep(5)
    out("drag did not end"); exit(3)
  }
  app.run()
case "rects":
  // 窓と、信号ボタンと、名前のあるボタンの枠
  let app = AXUIElementCreateApplication(pid_t(a[1])!)
  func at(_ e: AXUIElement, _ k: String) -> CFTypeRef? { var v: CFTypeRef?; return AXUIElementCopyAttributeValue(e, k as CFString, &v) == .success ? v : nil }
  func fr(_ e: AXUIElement) -> CGRect { var r = CGRect.null; if let v = at(e, "AXFrame") { AXValueGetValue(v as! AXValue, .cgRect, &r) }; return r }
  for w in at(app, "AXWindows") as? [AXUIElement] ?? [] {
    out("window \(at(w, "AXTitle") as? String ?? "") \(at(w, "AXSubrole") as? String ?? "") \(fr(w))")
    for k in ["AXCloseButton", "AXMinimizeButton", "AXZoomButton", "AXFullScreenButton"] { if let b = at(w, k) { out("  \(k) \(fr(b as! AXUIElement))") } }
  }
default: out("unknown"); exit(1)
}
