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
  enum Step: String { case add, file, choose, review }
  let step: Step
  let frame: CGRect

  init(target: CGRect, screen: CGRect, sheet: Bool) {
    if !sheet { step = .add }
    else if target.width > 680 { step = .file }
    else if target.height > 480 { step = .review }
    else { step = .choose }
    let w: CGFloat = 294, h: CGFloat = 184, gap: CGFloat = 12
    let y = max(screen.minY, min(target.midY - h / 2, screen.maxY - h))
    let x = max(screen.minX, min(target.midX - w / 2, screen.maxX - w))
    if target.maxX + w + gap <= screen.maxX {
      frame = CGRect(x: target.maxX + gap, y: y, width: w, height: h)
    } else if target.minX - w - gap >= screen.minX {
      frame = CGRect(x: target.minX - w - gap, y: y, width: w, height: h)
    } else if target.minY - h - gap >= screen.minY {
      frame = CGRect(x: x, y: target.minY - h - gap, width: w, height: h)
    } else if target.maxY + h + gap <= screen.maxY {
      frame = CGRect(x: x, y: target.maxY + gap, width: w, height: h)
    } else {
      // On a small display, overlap the sidebar instead of the list and its controls.
      frame = CGRect(x: screen.minX + gap, y: y, width: w, height: h)
    }
  }
}

// No Accessibility or Screen Recording access is needed for window bounds. Never send window contents.
final class AccessGuide {
  private let started = Date()
  private var seen = false
  private var last: Data?
  private let parent = getppid()

  private func closeGuide() { NSApp.terminate(nil) }

  func run() {
    _ = Timer.scheduledTimer(withTimeInterval: 0.35, repeats: true) { _ in self.update() }
    NSApp.run()
  }

  private func update() {
    guard parent == getppid(), Date().timeIntervalSince(started) < 600 else { return closeGuide() }
    guard let app = NSWorkspace.shared.frontmostApplication, app.bundleIdentifier == "com.apple.systempreferences",
          let top = NSScreen.screens.first?.frame.maxY,
          let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
    else {
      if seen || Date().timeIntervalSince(started) > 10 { closeGuide() }
      return
    }
    let frames = windows.compactMap { w -> CGRect? in
      guard w[kCGWindowOwnerPID as String] as? Int32 == app.processIdentifier,
            let bounds = w[kCGWindowBounds as String] as? NSDictionary,
            var rect = CGRect(dictionaryRepresentation: bounds), rect.width > 300, rect.height > 140 else { return nil }
      rect.origin.y = top - rect.maxY
      return rect
    }
    guard let target = frames.first,
          let screen = NSScreen.screens.first(where: { $0.frame.contains(CGPoint(x: target.midX, y: target.midY)) })
    else {
      if seen || Date().timeIntervalSince(started) > 10 { closeGuide() }
      return
    }
    seen = true
    let p = GuidePlacement(target: target, screen: screen.visibleFrame, sheet: frames.dropFirst().contains { $0.intersects(target) })
    let message: [String: Any] = [
      "step": p.step.rawValue, "x": Int(p.frame.minX.rounded()), "y": Int((top - p.frame.maxY).rounded()),
      "width": Int(p.frame.width), "height": Int(p.frame.height)
    ]
    guard let data = try? JSONSerialization.data(withJSONObject: message, options: .sortedKeys), data != last else { return }
    last = data
    FileHandle.standardOutput.write(data + Data([10]))
  }
}
