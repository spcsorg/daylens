import CaptureCore
import XCTest
@testable import DaylensCaptureMac

final class AccessTests: XCTestCase {
  func testGuideFollowsTheSettingsSheetAndLeavesRoomForItsButtons() {
    let screen = CGRect(x: 0, y: 0, width: 1440, height: 900)
    let list = CGRect(x: 300, y: 200, width: 800, height: 640)
    let choice = CGRect(x: 400, y: 340, width: 600, height: 360)
    let review = CGRect(x: 400, y: 0, width: 600, height: 740)
    let add = GuidePlacement(target: list, screen: screen, sheet: false)
    XCTAssertEqual(add.step, .add)
    XCTAssertGreaterThan(add.frame.minX, list.maxX)
    let picker = CGRect(x: 270, y: 240, width: 860, height: 510)
    XCTAssertEqual(GuidePlacement(target: picker, screen: screen, sheet: true).step, .file)
    let pick = GuidePlacement(target: choice, screen: screen, sheet: true)
    XCTAssertEqual(pick.step, .choose)
    XCTAssertGreaterThan(pick.frame.minX, choice.maxX)
    let warning = GuidePlacement(target: review, screen: screen, sheet: true)
    XCTAssertEqual(warning.step, .review)
    XCTAssertFalse(warning.frame.intersects(review))
    XCTAssertTrue(screen.contains(warning.frame))
    let compact = GuidePlacement(target: screen, screen: screen, sheet: false)
    XCTAssertTrue(screen.contains(compact.frame))
    XCTAssertLessThan(compact.frame.maxX, screen.midX)
    let shifted = CGRect(x: 640, y: 100, width: 780, height: 700)
    XCTAssertLessThan(GuidePlacement(target: shifted, screen: screen, sheet: false).frame.maxX, shifted.minX)
  }

  private let quick = Access.Timing(settle: 0.02, spacing: 0, answer: 5, retries: [0.02])

  private func eventually(_ what: String, _ test: () -> Bool) {
    let end = Date() + 5
    while !test() && Date() < end { Thread.sleep(forTimeInterval: 0.005) }
    XCTAssertTrue(test(), what)
  }

  func testAnEntryRemovedFromTheListEndsAccessUntilItIsPutBack() {
    let fresh = Shared(false)
    let access = Access(trusted: { true }, timing: quick, askNewProcess: { $0(fresh.value) })
    XCTAssertTrue(access.granted)
    access.notice()
    eventually("AXIsProcessTrusted still says true") { !access.granted }
    fresh.value = true
    access.notice()
    eventually("put back") { access.granted }
  }

  func testNoAnswerWithholdsTitlesAndIsAskedAgainWithoutAnotherNotice() {
    let answers = Shared<[Bool?]>([nil, nil, false])
    let asked = Shared(0)
    let seen = Shared<[Bool]>([])
    let access = Access(trusted: { true }, timing: quick, askNewProcess: { answer in
      asked.value += 1
      answer(answers.value.isEmpty ? true : answers.value.removeFirst())
    })
    access.watch { seen.value.append(access.granted) }
    access.notice()
    eventually("asked until it answers") { asked.value == 3 }
    Thread.sleep(forTimeInterval: 0.1)
    XCTAssertEqual(asked.value, 3, "an answer ends the asking")
    XCTAssertFalse(access.granted)

    answers.value = [nil]
    access.notice()
    eventually("given back by the retry") { access.granted }
    XCTAssertEqual(seen.value, [false, true])
  }

  func testAProcessThatNeverAnswersWithholdsTitles() {
    var timing = quick
    timing.answer = 0.05
    let access = Access(trusted: { true }, timing: timing, askNewProcess: { _ in })
    access.notice()
    eventually("withheld") { !access.granted }
  }

  func testAnAnswerFromBeforeTheLastChangeGivesNothingBack() {
    let waiting = Shared<[(Bool?) -> Void]>([])
    let access = Access(trusted: { true }, timing: quick, askNewProcess: { waiting.value.append($0) })
    access.notice()
    eventually("first") { waiting.value.count == 1 }
    waiting.value[0](false)
    eventually("removed") { !access.granted }

    access.notice()
    eventually("second") { waiting.value.count == 2 }
    access.notice()
    waiting.value[1](true)
    eventually("asked again") { waiting.value.count == 3 }
    XCTAssertFalse(access.granted)
    waiting.value[2](true)
    eventually("given back") { access.granted }
  }

  func testManyNoticesStartFewProcesses() {
    var timing = quick
    timing.spacing = 0.2
    let asked = Shared(0)
    let access = Access(trusted: { true }, timing: timing, askNewProcess: { asked.value += 1; $0(true) })
    let started = Date()
    for _ in 0..<50 { access.notice(); Thread.sleep(forTimeInterval: 0.01) }
    eventually("asked") { asked.value > 0 }
    // A slow machine stretches the sleeps, so the limit follows the time that really passed.
    let count = asked.value
    XCTAssertLessThanOrEqual(count, Int(Date().timeIntervalSince(started) / timing.spacing) + 1)
  }

  func testAProcessWithoutAccessAsksNobody() {
    let trusted = Shared(false)
    let asked = Shared(0)
    let access = Access(trusted: { trusted.value }, timing: quick, askNewProcess: { asked.value += 1; $0(true) })
    access.notice()
    Thread.sleep(forTimeInterval: 0.1)
    XCTAssertFalse(access.granted)
    XCTAssertEqual(asked.value, 0)
    trusted.value = true
    XCTAssertTrue(access.granted, "switching it on needs no new process")
  }

  func testATitleReadAsAccessEndsIsNotReported() {
    let access = Access(trusted: { true }, timing: quick, askNewProcess: { $0(false) })
    let read = WindowInfo(window: "w", title: "Lantern note", titleState: .ok, document: "/tmp/lantern.txt")
    XCTAssertEqual(access.allowed(read), read)
    access.notice()
    eventually("removed") { !access.granted }
    XCTAssertEqual(access.allowed(read), WindowInfo(window: nil, title: nil, titleState: .no_permission))
  }
}

private final class Shared<T> {
  private let lock = NSLock()
  private var held: T
  init(_ value: T) { held = value }
  var value: T {
    get { lock.lock(); defer { lock.unlock() }; return held }
    set { lock.lock(); held = newValue; lock.unlock() }
  }
}
