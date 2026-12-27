import AppKit
import ApplicationServices

guard ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true", AXIsProcessTrusted() else { print("this script has no access"); exit(22) }
let mode = CommandLine.arguments.last ?? "dump"
func read(_ e: AXUIElement, _ name: String) -> AnyObject? {
  var v: CFTypeRef?
  return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
}
struct Node { let e: AXUIElement; let role: String; let depth: Int; let text: String }
var nodes: [Node] = []
func walk(_ e: AXUIElement, _ depth: Int = 0) {
  guard depth < 30, let role = read(e, "AXRole") as? String, role != "AXMenuBar" else { return }
  let text = ["AXTitle", "AXDescription", "AXValue", "AXIdentifier", "AXHelp"].compactMap { f in read(e, f).map { "\(f)=\($0)" } }.filter { !$0.hasSuffix("=") }.joined(separator: " ")
  nodes.append(Node(e: e, role: role, depth: depth, text: text))
  for c in read(e, "AXChildren") as? [AXUIElement] ?? [] { walk(c, depth + 1) }
}
func center(_ e: AXUIElement) -> CGPoint? {
  var p = CGPoint.zero, s = CGSize.zero
  guard let pos = read(e, "AXPosition"), let size = read(e, "AXSize"), AXValueGetValue(pos as! AXValue, .cgPoint, &p), AXValueGetValue(size as! AXValue, .cgSize, &s) else { return nil }
  return CGPoint(x: p.x + s.width / 2, y: p.y + s.height / 2)
}
func click(_ p: CGPoint) {
  for t in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
    CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: 0.08)
  }
}
func press(_ e: AXUIElement) -> Bool { AXUIElementPerformAction(e, "AXPress" as CFString) == .success }

if mode == "dump" {
  for id in ["com.apple.systempreferences", "com.apple.SecurityAgent", "com.apple.LocalAuthentication.UIAgent", "com.apple.accessibility.universalAccessAuthWarn"] {
    for app in NSRunningApplication.runningApplications(withBundleIdentifier: id) {
      nodes = []
      walk(AXUIElementCreateApplication(app.processIdentifier))
      print("== \(id)")
      for n in nodes { print(String(repeating: " ", count: n.depth) + n.role + " " + n.text) }
    }
  }
  exit(0)
}
guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences").first else { print("not open"); exit(20) }
app.activate()
Thread.sleep(forTimeInterval: 1)
walk(AXUIElementCreateApplication(app.processIdentifier))
guard let at = nodes.firstIndex(where: { $0.text.contains("Daylens") }) else { print("no Daylens in the list"); exit(21) }
let isSwitch = { (n: Node) in n.role == "AXCheckBox" || n.role == "AXSwitch" }
// Its own switch: the named one, or the first after its name and before the next name.
let toggle = nodes.first { isSwitch($0) && $0.text.contains("Daylens") } ?? nodes[at...].prefix(8).first(where: isSwitch)
print("listed as: \(nodes[at].role) \(nodes[at].text)")
if let toggle { print("its switch: \(toggle.text)") } else { print("no switch found") }
switch mode {
case "switch":
  guard let toggle else { exit(23) }
  let ok = press(toggle.e)
  print("switch pressed: \(ok)")
  exit(ok ? 0 : 24)
case "remove":
  guard let p = center(nodes[at].e) else { exit(25) }
  click(p)
  Thread.sleep(forTimeInterval: 1)
  guard let minus = nodes.first(where: { $0.role == "AXButton" && $0.text.range(of: "remove|delete|minus", options: [.regularExpression, .caseInsensitive]) != nil }) else { print("no − button found"); exit(26) }
  print("− button: \(minus.text)")
  let ok = press(minus.e)
  print("− pressed: \(ok)")
  exit(ok ? 0 : 27)
default: exit(0)
}
