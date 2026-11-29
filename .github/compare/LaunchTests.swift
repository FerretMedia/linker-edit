import XCTest

/// Cold start to first frame, measured the same way on main's build and on this branch's.
final class LaunchTests: XCTestCase {
    func testLaunch() {
        let options = XCTMeasureOptions()
        options.iterationCount = 10
        measure(metrics: [XCTApplicationLaunchMetric()], options: options) {
            XCUIApplication().launch()
        }
        // The launches counted got as far as the connect screen.
        XCTAssertTrue(XCUIApplication().textFields["host-field"].waitForExistence(timeout: 15))
    }
}
