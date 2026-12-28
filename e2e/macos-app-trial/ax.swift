// 試し。動いているアプリの画面を、アクセシビリティ(AXUIElement)で読み、操作する。結果は JSON で出す。
// ax trusted / windows <pid> / dump <pid> / find|press|focus <pid> <役割> <名前> [中を探す入れ物の名前]
// ax fill <pid> <役割> <名前> <set|replace|type|paste|delete> <文> / return <pid>
// 名前は完全一致。先頭が ~ なら含むものを探す。* は何でもよい
import AppKit
import ApplicationServices

let args = Array(CommandLine.arguments.dropFirst())

func fail(_ message: String) -> Never {
  FileHandle.standardError.write("\(message)\n".data(using: .utf8)!)
  exit(1)
}

func output(_ value: Any) {
  let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
  print(String(data: data, encoding: .utf8)!)
}

func check(_ error: AXError, _ what: String) {
  if error != .success { fail("\(what): AXError \(error.rawValue)") }
}

func attribute(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(e, name as CFString, &value) == .success ? value : nil
}

func text(_ e: AXUIElement, _ name: String) -> String { attribute(e, name) as? String ?? "" }

func children(_ e: AXUIElement) -> [AXUIElement] { attribute(e, kAXChildrenAttribute) as? [AXUIElement] ?? [] }

// 画面に見える名前。読み上げに使うのと同じ、題・説明・題の要素の順。文字だけの要素は値
func label(_ e: AXUIElement) -> String {
  for name in [kAXTitleAttribute, kAXDescriptionAttribute] {
    let s = text(e, name)
    if !s.isEmpty { return s }
  }
  if let t = attribute(e, kAXTitleUIElementAttribute), CFGetTypeID(t) == AXUIElementGetTypeID() {
    let title = t as! AXUIElement
    let s = text(title, kAXValueAttribute)
    if !s.isEmpty { return s }
    let own = text(title, kAXTitleAttribute)
    if !own.isEmpty { return own }
    return children(title).map { text($0, kAXValueAttribute) }.joined()
  }
  return text(e, kAXRoleAttribute) == kAXStaticTextRole ? text(e, kAXValueAttribute) : ""
}

func describe(_ e: AXUIElement) -> [String: Any] {
  [
    "role": text(e, kAXRoleAttribute), "subrole": text(e, kAXSubroleAttribute), "name": label(e),
    "value": text(e, kAXValueAttribute), "enabled": attribute(e, kAXEnabledAttribute) as? Bool ?? true,
  ]
}

func walk(_ e: AXUIElement, _ depth: Int = 0, _ visit: (AXUIElement, Int) -> Bool) -> Bool {
  if visit(e, depth) { return true }
  if depth > 80 { return false }
  for child in children(e) where walk(child, depth + 1, visit) { return true }
  return false
}

// button は、押せるボタンの全部。押すと切り替わるボタン(aria-pressed)と、メニューを開くボタンは、別の役割で見える
func matches(_ e: AXUIElement, _ role: String) -> Bool {
  let own = text(e, kAXRoleAttribute)
  if role != "button" { return role == "*" || own == role }
  return [kAXButtonRole, kAXPopUpButtonRole, kAXMenuButtonRole].contains(own)
    || (own == kAXCheckBoxRole && text(e, kAXSubroleAttribute) == "AXToggle")
}

func find(_ root: AXUIElement, _ role: String, _ name: String) -> AXUIElement? {
  var found: AXUIElement?
  _ = walk(root) { e, _ in
    guard matches(e, role) else { return false }
    let own = name == "*" ? "" : label(e)
    guard name == "*" || (name.hasPrefix("~") ? own.contains(name.dropFirst()) : own == name) else { return false }
    found = e
    return true
  }
  return found
}

func key(_ pid: pid_t, _ code: CGKeyCode, _ flags: CGEventFlags = [], _ string: String? = nil) {
  for down in [true, false] {
    guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { fail("キーを作れません") }
    event.flags = flags
    if let string {
      let units = Array(string.utf16)
      event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
    }
    event.postToPid(pid)
  }
}

guard let command = args.first else { fail("コマンドがありません") }
if command == "trusted" {
  output(["trusted": AXIsProcessTrusted(), "postEvent": CGPreflightPostEventAccess()])
  exit(0)
}
guard args.count >= 2, let pid = pid_t(args[1]) else { fail("pid がありません") }
let app = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(app, 5)

func target(_ container: String? = nil) -> AXUIElement {
  guard args.count >= 4 else { fail("役割と名前がありません") }
  var root = app
  if let container {
    guard let inside = find(app, "*", container) else { fail("見つかりません: \(container)") }
    root = inside
  }
  guard let e = find(root, args[2], args[3]) else { fail("見つかりません: \(args[2]) \(args[3])") }
  return e
}

switch command {
case "windows":
  var windows: CFTypeRef?
  let error = AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &windows)
  output(["error": Int(error.rawValue), "count": (windows as? [AXUIElement])?.count ?? 0, "active": NSRunningApplication(processIdentifier: pid)?.isActive ?? false])
case "dump":
  _ = walk(app) { e, depth in
    let d = describe(e)
    let value = d["value"] as! String
    print(
      "\(String(repeating: "  ", count: depth))\(d["role"]!) \(d["subrole"]!) 「\(d["name"]!)」"
        + (value.isEmpty ? "" : " 値=\(value)") + (d["enabled"] as! Bool ? "" : " 押せない"))
    return false
  }
case "find":
  output(describe(target(args.count > 4 ? args[4] : nil)))
case "press":
  check(AXUIElementPerformAction(target(args.count > 4 ? args[4] : nil), kAXPressAction as CFString), "押せません")
case "focus":
  check(AXUIElementSetAttributeValue(target(), kAXFocusedAttribute as CFString, kCFBooleanTrue), "移れません")
case "return":
  key(pid, 36)
case "fill":
  guard args.count == 6 else { fail("方法と文がありません") }
  let e = target()
  let string = args[5]
  NSRunningApplication(processIdentifier: pid)?.activate()
  check(AXUIElementSetAttributeValue(e, kAXFocusedAttribute as CFString, kCFBooleanTrue), "欄に移れません")
  if args[4] == "set" {
    check(AXUIElementSetAttributeValue(e, kAXValueAttribute as CFString, string as CFString), "値を入れられません")
    break
  }
  // 入っている文を全部選び、置き換える
  var range = CFRange(location: 0, length: text(e, kAXValueAttribute).utf16.count)
  let selection = AXValueCreate(.cfRange, &range)!
  check(AXUIElementSetAttributeValue(e, kAXSelectedTextRangeAttribute as CFString, selection), "選べません")
  switch args[4] {
  case "replace":
    check(AXUIElementSetAttributeValue(e, kAXSelectedTextAttribute as CFString, string as CFString), "置き換えられません")
  case "type":
    for character in string { key(pid, 0, [], String(character)) }
  case "delete": key(pid, 51)
  case "paste":
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(string, forType: .string)
    key(pid, 9, .maskCommand)
  default: fail("知らない方法: \(args[4])")
  }
default: fail("知らないコマンド: \(command)")
}
