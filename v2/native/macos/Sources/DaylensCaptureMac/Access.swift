// Whether the helper may read window titles.
//
// macOS tells a running process when its Accessibility access is switched off, but not when its entry is removed from
// the list: AXIsProcessTrusted stays true, and titles can still be read. A new process gets the real answer, so one is
// asked whenever a privacy setting changes. While it gives none, no title is read, and it is asked again.

import AppKit
import ApplicationServices
import CaptureCore
import Foundation
import notify

final class Access {
  struct Timing {
    // tccd posts several notices for one change.
    var settle = 0.5
    // Between two new processes, however many notices come.
    var spacing = 2.0
    var answer = 5.0
    var retries = [1.0, 5, 15, 60]
  }

  private let trusted: () -> Bool
  private let askNewProcess: (@escaping (Bool?) -> Void) -> Void
  private let timing: Timing
  private let lock = NSLock()
  private var withheld = false

  // Touched only on this queue.
  private let queue = DispatchQueue(label: "daylens.access")
  private var changed: () -> Void = {}
  private var token: Int32 = 0
  private var notices = 0
  private var next: (at: DispatchTime, work: DispatchWorkItem)?
  private var asked = 0
  private var asking = false
  private var askedAt: DispatchTime?
  private var unanswered = 0

  init(trusted: @escaping () -> Bool = AXIsProcessTrusted, timing: Timing = Timing(),
       askNewProcess: @escaping (@escaping (Bool?) -> Void) -> Void = Access.newProcessIsTrusted) {
    self.trusted = trusted
    self.timing = timing
    self.askNewProcess = askNewProcess
  }

  var granted: Bool {
    lock.lock()
    defer { lock.unlock() }
    return !withheld && trusted()
  }

  /// What may be reported of a window: a read can still be under way when access ends.
  func allowed(_ w: WindowInfo) -> WindowInfo {
    w.titleState != .ok || granted ? w : WindowInfo(window: nil, title: nil, titleState: .no_permission)
  }

  /// Calls back, on a queue of its own, when titles stop or start again without macOS telling this process.
  func watch(_ changed: @escaping () -> Void) {
    queue.async { self.changed = changed }
    // Posted for a change to any privacy setting of any app.
    let status = notify_register_dispatch("com.apple.tcc.access.changed", &token, queue) { [weak self] _ in self?.noticed() }
    if status != NOTIFY_STATUS_OK { diag("access_watch_failed", String(status)) }
  }

  func notice() { queue.async { self.noticed() } }

  private func noticed() {
    notices += 1
    plan(after: timing.settle)
  }

  /// The earliest plan stands, so a stream of notices can't put a check off.
  private func plan(after seconds: Double) {
    if asking { return }
    var at = DispatchTime.now() + seconds
    if let askedAt { at = max(at, askedAt + timing.spacing) }
    if let next, next.at <= at { return }
    next?.work.cancel()
    let work = DispatchWorkItem { [weak self] in self?.check() }
    next = (at, work)
    queue.asyncAfter(deadline: at, execute: work)
  }

  private func check() {
    next = nil
    // Switched off, which this process is told of; switched on again, it needs no other answer.
    guard trusted() else {
      unanswered = 0
      withhold(false)
      return
    }
    asking = true
    asked += 1
    askedAt = .now()
    let (ask, seen) = (asked, notices)
    let finish: (Bool?) -> Void = { [weak self] answer in
      guard let self else { return }
      self.queue.async { self.settle(ask, answer, newer: self.notices != seen) }
    }
    askNewProcess(finish)
    queue.asyncAfter(deadline: .now() + timing.answer) { finish(nil) }
  }

  private func settle(_ ask: Int, _ answer: Bool?, newer: Bool) {
    guard asking, ask == asked else { return }
    asking = false
    unanswered = answer == nil ? unanswered + 1 : 0
    // An answer from before the last change can end access, but not give it back.
    if answer != true { withhold(true) } else if !newer { withhold(false) }
    if newer { plan(after: timing.settle) } else if answer == nil { plan(after: timing.retries[min(unanswered, timing.retries.count) - 1]) }
  }

  private func withhold(_ now: Bool) {
    lock.lock()
    let was = withheld
    withheld = now
    lock.unlock()
    if was != now { changed() }
  }

  static func newProcessIsTrusted(_ answer: @escaping (Bool?) -> Void) {
    guard let path = Bundle.main.executablePath else { return answer(nil) }
    let process = Process()
    process.executableURL = URL(fileURLWithPath: path)
    process.arguments = ["--check-access"]
    let out = Pipe()
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = out
    process.standardError = FileHandle.nullDevice
    process.terminationHandler = { _ in
      switch String(decoding: out.fileHandleForReading.availableData, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines) {
      case "granted": answer(true)
      case "denied": answer(false)
      default: answer(nil)
      }
    }
    do { try process.run() } catch { return answer(nil) }
    DispatchQueue.global().asyncAfter(deadline: .now() + 5) {
      if process.isRunning { kill(process.processIdentifier, SIGKILL) }
    }
  }
}

let access = Access()

struct GuidePlacement {
  enum Step { case add, file, choose, review }
  let step: Step
  let frame: CGRect
  let arrow: String

  init(target: CGRect, screen: CGRect, sheet: Bool) {
    if !sheet { step = .add }
    else if target.width > 680 { step = .file }
    else if target.height > 480 { step = .review }
    else { step = .choose }
    let w = min(396, screen.width), h: CGFloat = 104
    // Approximate the sidebar edge and the trailing button without reading Settings contents.
    let left: CGFloat
    switch step {
    case .add: left = target.minX + 264 - 25
    case .choose: left = target.maxX - 72 - 334
    case .file, .review: left = target.midX - w / 2
    }
    let x = max(screen.minX, min(left, screen.maxX - w))
    let y = max(screen.minY, min(target.midY - h / 2, screen.maxY - h))
    if target.minY - h - 10 >= screen.minY {
      frame = CGRect(x: x, y: target.minY - h - 10, width: w, height: h)
      arrow = "arrow.up"
    } else if target.maxY + h + 10 <= screen.maxY {
      frame = CGRect(x: x, y: target.maxY + 10, width: w, height: h)
      arrow = "arrow.down"
    } else if target.maxX + w + 10 <= screen.maxX {
      frame = CGRect(x: target.maxX + 10, y: y, width: w, height: h)
      arrow = "arrow.left"
    } else if target.minX - w - 10 >= screen.minX {
      frame = CGRect(x: target.minX - w - 10, y: y, width: w, height: h)
      arrow = "arrow.right"
    } else {
      frame = .zero
      arrow = "arrow.down"
    }
  }
}

// Read window bounds only. The guide must work before the recorder can use Accessibility.
final class AccessGuide: NSObject {
  private let panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
  private let icon = NSImageView()
  private let heading = NSTextField(labelWithString: "")
  private let detail = NSTextField(wrappingLabelWithString: "")
  private let started = Date()
  private var seen = false
  private let parent = getppid()

  @objc private func closeGuide() { NSApp.terminate(nil) }

  func run() {
    panel.level = .floating
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = true
    panel.hidesOnDeactivate = false
    let card = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: 396, height: 104))
    card.material = .popover
    card.state = .active
    card.wantsLayer = true
    card.layer?.cornerRadius = 18
    card.layer?.masksToBounds = true
    panel.setContentSize(card.frame.size)
    panel.contentView = card
    icon.frame = NSRect(x: 14, y: 65, width: 22, height: 22)
    icon.contentTintColor = .controlAccentColor
    heading.frame = NSRect(x: 46, y: 64, width: 312, height: 22)
    heading.font = .systemFont(ofSize: 14, weight: .semibold)
    detail.frame = NSRect(x: 46, y: 9, width: 326, height: 52)
    detail.font = .systemFont(ofSize: 13)
    detail.textColor = .labelColor
    detail.alphaValue = 0.85
    let close = NSButton(image: NSImage(systemSymbolName: "xmark", accessibilityDescription: "Close guide")!, target: self, action: #selector(closeGuide))
    close.isBordered = false
    close.frame = NSRect(x: 360, y: 64, width: 24, height: 24)
    for view in [icon, heading, detail, close] { card.addSubview(view) }
    _ = Timer.scheduledTimer(withTimeInterval: 0.35, repeats: true) { _ in self.update() }
    NSApp.run()
  }

  private func update() {
    guard parent == getppid(), Date().timeIntervalSince(started) < 600 else { return closeGuide() }
    guard let app = NSWorkspace.shared.frontmostApplication, app.bundleIdentifier == "com.apple.systempreferences",
          let top = NSScreen.screens.first?.frame.maxY,
          let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
    else {
      panel.orderOut(nil)
      if seen || Date().timeIntervalSince(started) > 10 { closeGuide() }
      return
    }
    seen = true
    let frames = windows.compactMap { w -> CGRect? in
      guard w[kCGWindowOwnerPID as String] as? Int32 == app.processIdentifier,
            let bounds = w[kCGWindowBounds as String] as? NSDictionary,
            var rect = CGRect(dictionaryRepresentation: bounds), rect.width > 300, rect.height > 140 else { return nil }
      rect.origin.y = top - rect.maxY
      return rect
    }
    guard let target = frames.first,
          let screen = NSScreen.screens.first(where: { $0.frame.contains(CGPoint(x: target.midX, y: target.midY)) })
    else { panel.orderOut(nil); return }
    let p = GuidePlacement(target: target, screen: screen.visibleFrame, sheet: frames.dropFirst().contains { $0.intersects(target) })
    guard !p.frame.isEmpty else { panel.orderOut(nil); return }
    let trailing = p.step == .choose && (p.arrow == "arrow.up" || p.arrow == "arrow.down")
    icon.frame.origin.x = trailing ? 323 : 14
    heading.frame = NSRect(x: trailing ? 18 : 46, y: 64, width: trailing ? 299 : 312, height: 22)
    detail.frame.origin.x = trailing ? 18 : 46
    switch p.step {
    case .add:
      heading.stringValue = "Click + below the list"
      detail.stringValue = "Press ⇧⌘G and paste the Daylens path. Press Return, then click Open."
    case .file:
      heading.stringValue = "Choose Daylens"
      detail.stringValue = "Press ⇧⌘G, paste the copied path and press Return. Click Open to see the access options."
    case .choose:
      heading.stringValue = "Choose which apps share titles"
      detail.stringValue = "Click Choose Apps to pick individual apps. Daylens works without a full override."
    case .review:
      heading.stringValue = "Review what you’re allowing"
      detail.stringValue = "A full override gives broad access. Click Cancel to go back and choose individual apps instead."
    }
    icon.image = NSImage(systemSymbolName: p.arrow, accessibilityDescription: nil)
    panel.setFrame(p.frame, display: true)
    panel.orderFrontRegardless()
  }
}
