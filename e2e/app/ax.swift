// 動いている macOS のアプリの画面を、アクセシビリティ(AXUIElement)で読み、操作する道具。macos.ts が呼ぶ。
// 使い方: ax trusted | ax <命令> <pid> [<引数>] [<役割> <名前>]...
//   trusted                  アクセシビリティの許可があるか。許可を求める窓は出さない
//   windows <pid>            窓の数
//   dump <pid>               見えている要素の一覧(人が読むため)
//   read <pid> <要素>        当たる要素の全部の、中の文字・値・押せるか
//   press <pid> <要素>       押す。ほかの要素に隠れていれば、押さずに失敗する
//   fill <pid> <文> <要素>   欄に値を直に入れ、欄を離れる。キー入力は途中で切れたり届かなかったりするので使わない
// 要素は、役割と名前の組を外から順に並べて指す(「ダイアログ A の中のボタン B」)。名前は完全一致で、空なら問わない。
// 結果は JSON で出す。失敗は理由を標準エラーに出し、1 で終わる。押したあとの失敗だけは 2 で終わる(もう押したかもしれないので、やり直せない)
import AppKit
import ApplicationServices

func fail(_ message: String, code: Int32 = 1) -> Never {
  FileHandle.standardError.write(Data("\(message)\n".utf8))
  exit(code)
}

func output(_ value: Any) {
  let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
  print(String(decoding: data, as: UTF8.self))
}

func check(_ error: AXError, _ what: String) {
  if error != .success { fail("\(what)(AXError \(error.rawValue))") }
}

func attribute(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(e, name as CFString, &value) == .success ? value : nil
}

func element(_ e: AXUIElement, _ name: String) -> AXUIElement? {
  guard let value = attribute(e, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
  return (value as! AXUIElement)
}

func string(_ e: AXUIElement, _ name: String) -> String { attribute(e, name) as? String ?? "" }

func children(_ e: AXUIElement) -> [AXUIElement] { attribute(e, kAXChildrenAttribute) as? [AXUIElement] ?? [] }

func enabled(_ e: AXUIElement) -> Bool { attribute(e, kAXEnabledAttribute) as? Bool ?? true }

// 中の文字の全部
func text(_ e: AXUIElement) -> String {
  if string(e, kAXRoleAttribute) == kAXStaticTextRole { return string(e, kAXValueAttribute) }
  return children(e).map(text).joined()
}

func name(_ e: AXUIElement) -> String {
  for key in [kAXTitleAttribute, kAXDescriptionAttribute] {
    let own = string(e, key)
    if !own.isEmpty { return own }
  }
  if string(e, kAXRoleAttribute) == kAXStaticTextRole { return string(e, kAXValueAttribute) }
  return element(e, kAXTitleUIElementAttribute).map(text) ?? ""
}

// 画面の役割(ARIA)に、AX の役割が当たるか
func matches(_ e: AXUIElement, _ role: String) -> Bool {
  let own = string(e, kAXRoleAttribute)
  let sub = string(e, kAXSubroleAttribute)
  switch role {
  // 切り替えのボタン(aria-pressed)とメニューを開くボタンは、別の役割で見える
  case "button":
    return [kAXButtonRole, kAXPopUpButtonRole, kAXMenuButtonRole].contains(own)
      || (own == kAXCheckBoxRole && sub == "AXToggle")
  case "textbox": return [kAXTextFieldRole, kAXTextAreaRole].contains(own)
  case "heading": return own == "AXHeading"
  case "list": return own == kAXListRole
  case "dialog": return sub == "AXApplicationDialog"
  case "article": return sub == "AXDocumentArticle"
  case "region": return sub == "AXLandmarkRegion"
  case "navigation": return sub == "AXLandmarkNavigation"
  case "menuitem": return own == kAXMenuItemRole
  default: fail("知らない役割: \(role)")
  }
}

func walk(_ e: AXUIElement, _ depth: Int = 0, _ visit: (AXUIElement, Int) -> Void) {
  visit(e, depth)
  for child in children(e) { walk(child, depth + 1, visit) }
}

func find(_ root: AXUIElement, _ path: ArraySlice<String>) -> [AXUIElement] {
  guard let role = path.first, let wanted = path.dropFirst().first else { return [root] }
  var found: [AXUIElement] = []
  walk(root) { e, _ in
    if matches(e, role), wanted.isEmpty || name(e) == wanted { found.append(e) }
  }
  return found.flatMap { find($0, path.dropFirst(2)) }
}

// (x, y) に見えているのが e か、その中身か
func shows(_ app: AXUIElement, _ e: AXUIElement, _ x: CGFloat, _ y: CGFloat) -> Bool {
  var hit: AXUIElement?
  guard AXUIElementCopyElementAtPosition(app, Float(x), Float(y), &hit) == .success else { return false }
  while let c = hit {
    if CFEqual(c, e) { return true }
    hit = element(c, kAXParentAttribute)
  }
  return false
}

// e の一部でも見えていて、押せるか。WebKit は枠を本当より大きく答えることがあり、真ん中が e の外に出るので、
// 枠の中を格子に分けて、どこかに e が見えるかを調べる
func visible(_ app: AXUIElement, _ e: AXUIElement) -> Bool {
  var frame = CGRect.zero
  guard let value = attribute(e, "AXFrame"), AXValueGetValue(value as! AXValue, .cgRect, &frame) else { return false }
  if shows(app, e, frame.midX, frame.midY) { return true }
  let steps = stride(from: 0.05, to: 1, by: 0.1)
  return steps.contains { dy in
    steps.contains { dx in shows(app, e, frame.minX + frame.width * dx, frame.minY + frame.height * dy) }
  }
}

// 確かめ用: 隠れているとみなした理由
func why(_ app: AXUIElement, _ e: AXUIElement) -> String {
  var frame = CGRect.zero
  guard let value = attribute(e, "AXFrame") else { return "枠がありません" }
  AXValueGetValue(value as! AXValue, .cgRect, &frame)
  var lines = ["枠=\(frame)"]
  for (label, root) in [("アプリ", app), ("全体", AXUIElementCreateSystemWide())] {
    var hit: AXUIElement?
    let error = AXUIElementCopyElementAtPosition(root, Float(frame.midX), Float(frame.midY), &hit)
    var chain: [String] = []
    while let c = hit, chain.count < 12 {
      var pid: pid_t = 0
      AXUIElementGetPid(c, &pid)
      chain.append("\(string(c, kAXRoleAttribute))「\(name(c).prefix(30))」pid=\(pid) 同じ=\(CFEqual(c, e))")
      hit = element(c, kAXParentAttribute)
    }
    lines.append("\(label): \(error.rawValue) \(chain.joined(separator: " < "))")
  }
  var own: pid_t = 0
  AXUIElementGetPid(app, &own)
  lines.append("前にある=\(NSRunningApplication(processIdentifier: own)?.isActive ?? false)")
  lines.append("前のアプリ=\(NSWorkspace.shared.frontmostApplication?.localizedName ?? "")")
  return lines.joined(separator: "\n")
}

let args = Array(CommandLine.arguments.dropFirst())
if args == ["trusted"] {
  output(AXIsProcessTrusted() ? ["trusted": true] : ["trusted": false])
  exit(0)
}
guard args.count >= 2, let pid = pid_t(args[1]) else { fail("命令と pid がありません") }
let app = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(app, 5)

func only(_ path: ArraySlice<String>) -> AXUIElement {
  let found = find(app, path)
  if found.count != 1 { fail("\(path.joined(separator: " ")) が \(found.count) 個あります") }
  return found[0]
}

switch args[0] {
case "windows":
  output(["count": (attribute(app, kAXWindowsAttribute) as? [AXUIElement])?.count ?? 0])
case "dump":
  walk(app) { e, depth in
    let value = string(e, kAXValueAttribute)
    print(
      String(repeating: "  ", count: depth) + "\(string(e, kAXRoleAttribute)) \(string(e, kAXSubroleAttribute)) 「\(name(e))」"
        + (value.isEmpty ? "" : " 値=\(value)") + (enabled(e) ? "" : " 押せない"))
  }
case "read":
  output(find(app, args[2...]).map { ["text": text($0), "value": string($0, kAXValueAttribute), "enabled": enabled($0)] })
case "press":
  let e = only(args[2...])
  if !enabled(e) { fail("押せない状態です") }
  if args[2] != "menuitem" {
    // 画面の外にあれば、見える所まで送る(送れない要素もあるので、結果は下で見る)
    AXUIElementPerformAction(e, "AXScrollToVisible" as CFString)
    if !visible(app, e) { fail("隠れていて押せません\n\(why(app, e))") }
  }
  let pressed = AXUIElementPerformAction(e, kAXPressAction as CFString)
  if pressed != .success { fail("押したあとの返事がありません(AXError \(pressed.rawValue))", code: 2) }
case "fill":
  let e = only(args[3...])
  if !enabled(e) { fail("入れられない状態です") }
  check(AXUIElementSetAttributeValue(e, kAXFocusedAttribute as CFString, kCFBooleanTrue), "欄に移れません")
  check(AXUIElementSetAttributeValue(e, kAXValueAttribute as CFString, args[2] as CFString), "欄に入れられません")
  check(AXUIElementSetAttributeValue(e, kAXFocusedAttribute as CFString, kCFBooleanFalse), "欄を離れられません")
default: fail("知らない命令: \(args[0])")
}
