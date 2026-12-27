import AppKit
import ApplicationServices

guard ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true", AXIsProcessTrusted() else { print("this script has no access"); exit(22) }
func read(_ e: AXUIElement, _ name: String) -> AnyObject? {
  var v: CFTypeRef?
  return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
}
let fields = ["AXTitle", "AXDescription", "AXValue", "AXIdentifier"]
func walk(_ e: AXUIElement, _ depth: Int = 0, _ see: (AXUIElement, String, [String]) -> Void) {
  guard depth < 24, let role = read(e, "AXRole") as? String, role != "AXMenuBar" else { return }
  see(e, role, fields.compactMap { f in read(e, f).map { "\(f)=\($0)" } })
  for c in read(e, "AXChildren") as? [AXUIElement] ?? [] { walk(c, depth + 1, see) }
}
guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences").first else { print("not open"); exit(20) }
var target: AXUIElement?
var row = false
walk(AXUIElementCreateApplication(app.processIdentifier)) { e, role, seen in
  let named = seen.contains { $0.contains("Daylens") }
  if role == "AXWindow" { print("window \(seen.first ?? "")") }
  if named { print("\(role) \(seen.joined(separator: " "))"); row = true }
  if role == "AXCheckBox" || role == "AXSwitch" {
    if target == nil, named || row { target = e; if !named { print("its switch: \(seen.joined(separator: " "))") } }
    row = false
  }
}
guard let target else { print("no switch for Daylens"); exit(23) }
if CommandLine.arguments.last == "switch" {
  let r = AXUIElementPerformAction(target, "AXPress" as CFString)
  print("pressed: \(r == .success)")
  exit(r == .success ? 0 : 24)
}
