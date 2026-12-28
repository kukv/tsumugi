// 動いている macOS のアプリの画面を、アクセシビリティ(AXUIElement)で読み、操作する道具。macos.ts が呼ぶ。
// 使い方: ax trusted | ax <命令> <pid> [<引数>] [<役割> <名前>]...
//   trusted                  アクセシビリティの許可があるか。許可を求める窓は出さない
//   settle <pid>             窓の中の画面を操作できるか。できるまでくり返し呼ぶ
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

// 画面の中の位置と大きさ。分からなければ空
func frame(_ e: AXUIElement) -> CGRect {
  var rect = CGRect.null
  if let value = attribute(e, "AXFrame") { AXValueGetValue(value as! AXValue, .cgRect, &rect) }
  return rect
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
  let own = frame(e)
  if shows(app, e, own.midX, own.midY) { return true }
  let steps = stride(from: 0.05, to: 1, by: 0.1)
  return steps.contains { dy in
    steps.contains { dx in shows(app, e, own.minX + own.width * dx, own.minY + own.height * dy) }
  }
}

// 隠れているとみなした理由
func covering(_ app: AXUIElement, _ e: AXUIElement) -> String {
  let own = frame(e)
  var hit: AXUIElement?
  AXUIElementCopyElementAtPosition(app, Float(own.midX), Float(own.midY), &hit)
  return "枠 \(own) の真ん中に見えているのは \(hit.map { "\(string($0, kAXRoleAttribute))「\(name($0))」" } ?? "無し")"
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

// 窓の中の画面を、見えている所で操作できるようにする。できていなければ、直す合図を送って失敗する(呼ぶ側がくり返す)。
// Electrobun は、ポインタが窓の中に無いあいだ、画面を窓の外(-20000, -20000)に退避させ、見た目だけを元の所に描く。
// そのままだと、何が見えているかを調べられない。ポインタが窓の中で動くと戻る
func settle() {
  guard let window = (attribute(app, kAXWindowsAttribute) as? [AXUIElement])?.first else { fail("窓がまだありません") }
  var page: AXUIElement?
  walk(window) { e, _ in if string(e, kAXRoleAttribute) == "AXWebArea" { page = e } }
  guard let page else { fail("窓の中の画面がまだありません") }
  let outer = frame(window)
  if outer.intersects(frame(page)) { return }
  let center = CGPoint(x: outer.midX, y: outer.midY)
  let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: center, mouseButton: .left)
  // 試し: 本物のポインタを動かさない方法と、動かす方法
  if ProcessInfo.processInfo.environment["AX_REAL_POINTER"] == "1" {
    move?.post(tap: .cghidEventTap)
  } else {
    move?.postToPid(pid)
  }
  fail("画面が窓の外に退避しています")
}

switch args[0] {
case "settle": settle()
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
    settle()
    // 画面の外にあれば、見える所まで送る(送れない要素もあるので、結果は下で見る)
    AXUIElementPerformAction(e, "AXScrollToVisible" as CFString)
    if !visible(app, e) { fail("隠れていて押せません: \(covering(app, e))") }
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
