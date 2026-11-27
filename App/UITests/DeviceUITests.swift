import XCTest

/// Drives the iPad UI in the simulator against a real Helix behind `hxrelay`
/// (run `HelixKit/.build/debug/hxrelay` first), or the ESP32 bridge: run with
/// `TEST_RUNNER_HXRELAY_HOST=<bridge address> xcodebuild test ...`. Changes only the edit buffer
/// and ends by reloading the preset it started on, which discards them.
final class DeviceUITests: XCTestCase {
    var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication()
        if let host = ProcessInfo.processInfo.environment["HXRELAY_HOST"] {
            app.launchEnvironment["HXRELAY_HOST"] = host
        }
        app.launch()
        XCTAssertTrue(app.staticTexts["Helix (relay)"].waitForExistence(timeout: 15), "not connected to hxrelay")
    }

    func noDeviceError(_ step: String) {
        XCTAssertFalse(app.staticTexts["deviceError"].waitForExistence(timeout: 1),
                       "\(step): \(app.staticTexts["deviceError"].label)")
    }

    func selectedPreset() -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'preset-' AND value == 'selected'")).firstMatch
    }

    func testDeviceRoundTrip() throws {
        let start = selectedPreset()
        XCTAssertTrue(start.waitForExistence(timeout: 5))
        let startID = start.identifier

        // Snapshot: open the menu, pick the second entry, expect its name in the label.
        let menu = app.buttons["snapshotMenu"]
        menu.tap()
        let items = app.collectionViews.buttons
        XCTAssertTrue(items.firstMatch.waitForExistence(timeout: 3), "snapshot menu did not open")
        let target = items.element(boundBy: 1)
        let targetName = target.label
        target.tap()
        XCTAssertTrue(menu.waitForLabel(containing: targetName, timeout: 5), "snapshot label is \(menu.label), want \(targetName)")
        noDeviceError("snapshot")
        attach("snapshot-\(targetName)")

        // Bypass: flip the selected block twice.
        let bypass = app.buttons["bypass"]
        let was = bypass.value as? String
        bypass.tap()
        XCTAssertTrue(bypass.waitForValue(was == "on" ? "off" : "on", timeout: 5))
        noDeviceError("bypass off")
        bypass.tap()
        XCTAssertTrue(bypass.waitForValue(was ?? "on", timeout: 5))
        noDeviceError("bypass on")

        // Model change: pick another model of the selected block's category.
        let block = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'block-'")).firstMatch
        block.tap()
        let before = block.value as? String
        let models = app.buttons.matching(NSPredicate(format: "label == 'Weeper' OR label == 'Chrome'")).firstMatch
        if models.exists {
            models.tap()
            XCTAssertTrue(block.waitForValue(changedFrom: before, timeout: 8), "model did not change on \(block.identifier)")
            noDeviceError("model change")
            attach("model-change")
        }

        // Load another preset, then go back to the starting one (discarding the edits above).
        let other = app.buttons[startID == "preset-1" ? "preset-0" : "preset-1"]
        other.tap()
        XCTAssertTrue(other.waitForValue("selected", timeout: 12))
        noDeviceError("load preset")
        attach("other-preset")
        app.buttons[startID].tap()
        XCTAssertTrue(app.buttons[startID].waitForValue("selected", timeout: 12))
        noDeviceError("reload start preset")

        // Background the app so it closes the session cleanly before XCTest kills it.
        XCUIDevice.shared.press(.home)
        sleep(3)
    }

    func attach(_ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }
}

extension XCUIElement {
    func waitForValue(_ v: String, timeout: TimeInterval) -> Bool {
        wait { ($0.value as? String) == v }
    }
    func waitForValue(changedFrom v: String?, timeout: TimeInterval) -> Bool {
        wait(timeout: timeout) { ($0.value as? String) != v }
    }
    func waitForLabel(containing s: String, timeout: TimeInterval) -> Bool {
        wait(timeout: timeout) { $0.label.localizedCaseInsensitiveContains(s) }
    }
    func wait(timeout: TimeInterval = 8, _ ok: (XCUIElement) -> Bool) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if exists && ok(self) { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        return false
    }
}
