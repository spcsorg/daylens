// Whether the helper may read window titles.
//
// macOS tells a running process when its Accessibility access is switched off, but not when its entry is removed from
// the list: AXIsProcessTrusted stays true, and titles can still be read. A new process gets the real answer, so one is
// asked whenever a privacy setting changes.

import ApplicationServices
import Foundation
import notify

final class Access {
  private let trusted: () -> Bool
  private let askNewProcess: () -> Bool?
  private let lock = NSLock()
  private var removed = false
  private let queue = DispatchQueue(label: "daylens.access")
  private var asking = false
  private var token: Int32 = 0

  init(trusted: @escaping () -> Bool = AXIsProcessTrusted, askNewProcess: @escaping () -> Bool? = Access.newProcessIsTrusted) {
    self.trusted = trusted
    self.askNewProcess = askNewProcess
  }

  var granted: Bool {
    lock.lock()
    defer { lock.unlock() }
    return !removed && trusted()
  }

  /// Calls back, on a queue of its own, when an entry was removed from the list or put back.
  func watch(_ changed: @escaping () -> Void) {
    // tccd posts this for a change to any privacy setting of any app, a few at a time.
    let status = notify_register_dispatch("com.apple.tcc.access.changed", &token, queue) { [weak self] _ in
      guard let self, !self.asking else { return }
      self.asking = true
      self.queue.asyncAfter(deadline: .now() + 0.5) {
        self.asking = false
        if self.recheck() { changed() }
      }
    }
    if status != NOTIFY_STATUS_OK { diag("access_watch_failed", String(status)) }
  }

  /// Whether the answer changed. Without one from the new process, it stays as it was.
  func recheck() -> Bool {
    // Switched off, which this process is told of; switched on again, it needs no other answer.
    let now = trusted() ? askNewProcess() : true
    guard let now else { return false }
    lock.lock()
    defer { lock.unlock() }
    guard removed == now else { return false }
    removed = !now
    return true
  }

  static func newProcessIsTrusted() -> Bool? {
    guard let path = Bundle.main.executablePath else { return nil }
    let process = Process()
    process.executableURL = URL(fileURLWithPath: path)
    process.arguments = ["--check-access"]
    let out = Pipe()
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = out
    process.standardError = FileHandle.nullDevice
    let done = DispatchSemaphore(value: 0)
    process.terminationHandler = { _ in done.signal() }
    guard (try? process.run()) != nil else { return nil }
    guard done.wait(timeout: .now() + 5) == .success else {
      process.terminate()
      return nil
    }
    switch String(decoding: out.fileHandleForReading.availableData, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines) {
    case "granted": return true
    case "denied": return false
    default: return nil
    }
  }
}

let access = Access()
