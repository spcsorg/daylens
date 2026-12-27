// Whether the helper may read window titles.
//
// macOS tells a running process when its Accessibility access is switched off, but not when its entry is removed from
// the list: AXIsProcessTrusted stays true, and titles can still be read. A new process gets the real answer, so one is
// asked whenever a privacy setting changes. While it gives none, no title is read, and it is asked again.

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
