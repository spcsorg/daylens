import XCTest
@testable import DaylensCaptureMac

final class AccessTests: XCTestCase {
  func testAnEntryRemovedFromTheListEndsAccessUntilItIsPutBack() {
    var fresh: Bool? = true
    let access = Access(trusted: { true }, askNewProcess: { fresh })
    XCTAssertTrue(access.granted)
    XCTAssertFalse(access.recheck())

    fresh = false
    XCTAssertTrue(access.recheck())
    XCTAssertFalse(access.granted, "AXIsProcessTrusted still says true")
    XCTAssertFalse(access.recheck(), "nothing new")

    fresh = nil
    XCTAssertFalse(access.recheck())
    XCTAssertFalse(access.granted, "no answer changes nothing")

    fresh = true
    XCTAssertTrue(access.recheck())
    XCTAssertTrue(access.granted)
  }

  func testAProcessWithoutAccessAsksNobody() {
    var asked = 0
    var trusted = false
    let access = Access(trusted: { trusted }, askNewProcess: { asked += 1; return true })
    XCTAssertFalse(access.recheck())
    XCTAssertFalse(access.granted)
    XCTAssertEqual(asked, 0)

    trusted = true
    XCTAssertTrue(access.granted, "switching it on needs no new process")
  }

  func testRemovedThenSwitchedOffThenOnGivesAccess() {
    var trusted = true
    let access = Access(trusted: { trusted }, askNewProcess: { false })
    XCTAssertTrue(access.recheck())
    trusted = false
    _ = access.recheck()
    XCTAssertFalse(access.granted)
    trusted = true
    XCTAssertTrue(access.granted)
  }
}
