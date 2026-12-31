import XCTest
import UIKit

final class SharedCoreUITests: XCTestCase {
    private func launch(_ app: XCUIApplication) {
        if !app.launchArguments.contains("--page") { app.launchArguments += ["--page", "counter"] }
        app.launch()
    }

    #if ANSERONUI_BENCHMARK
    func testVirtualListPerformanceCapture() {
        let app = XCUIApplication()
        app.launchArguments += ["--page", "virtual-list", "--benchmark-virtual-list"]
        app.launch()

        let firstRow = app.descendants(matching: .any)["list-row-0"].firstMatch
        XCTAssertTrue(firstRow.waitForExistence(timeout: 25), "The benchmark list should mount its first row")
        let scroll = app.scrollViews["variable-list"]
        XCTAssertTrue(scroll.waitForExistence(timeout: 10), "The benchmark list scroll view should be accessible")
        let expand = firstRow.buttons.firstMatch
        XCTAssertTrue(expand.waitForExistence(timeout: 10), "The first list row should expose its expand button")
        expand.tap()
        for _ in 0..<3 { scroll.swipeUp() }
        for _ in 0..<2 { scroll.swipeDown() }
        let jump = app.buttons["list-jump"]
        XCTAssertTrue(jump.waitForExistence(timeout: 10))
        jump.tap()
        XCTAssertTrue(app.descendants(matching: .any)["list-row-4000"].firstMatch.waitForExistence(timeout: 15))
        app.buttons["list-prepend"].tap()

        let status = app.staticTexts["ios-benchmark-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 10))
        status.tap()
        let complete = app.staticTexts["ios-benchmark-status"]
        let finished = NSPredicate(format: "label == %@", "iOS benchmark complete")
        expectation(for: finished, evaluatedWith: complete)
        waitForExpectations(timeout: 40)
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "ios-virtual-list-benchmark-complete"
        screenshot.lifetime = .keepAlways
        add(screenshot)
    }
    #endif

    func testAppearanceSourceAndLayout() {
        let app = XCUIApplication(); app.launchArguments += ["--page", "appearance"]; launch(app)
        let mode = app.staticTexts["appearance-mode"]
        XCTAssertTrue(mode.waitForExistence(timeout: 20))
        let source = app.staticTexts["appearance-image-source"]
        let predicate = NSPredicate(format: "label == %@", mode.label.contains("dark") ? "asset://theme-dark.png" : "asset://theme-light.png")
        expectation(for: predicate, evaluatedWith: source); waitForExpectations(timeout: 10)
        let layout = app.staticTexts["appearance-image-layout"]
        XCTAssertTrue(layout.label.contains("90×45"))
        let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = "appearance-source-layout"; shot.lifetime = .keepAlways; add(shot)
    }
    func testStandaloneBlurRoundedCornersAndToggle() {
        let app = XCUIApplication(); app.launchArguments += ["--page", "components", "-AppleInterfaceStyle", "Light"]; launch(app)
        let scroll = app.scrollViews["component-scroll"]
        XCTAssertTrue(scroll.waitForExistence(timeout:20))
        let panel = app.descendants(matching:.any)["background-blur-panel"].firstMatch
        for _ in 0..<6 {
            if panel.exists && panel.frame.minY >= scroll.frame.minY && panel.frame.maxY <= scroll.frame.maxY { break }
            scroll.coordinate(withNormalizedOffset:CGVector(dx:0.95,dy:0.8)).press(forDuration:0.05,thenDragTo:scroll.coordinate(withNormalizedOffset:CGVector(dx:0.95,dy:0.4)))
        }
        XCTAssertTrue(panel.isHittable)
        XCTAssertEqual(panel.frame.width,220,accuracy:1)
        XCTAssertEqual(panel.frame.height,56,accuracy:1)
        let rounded = XCTAttachment(screenshot:panel.screenshot()); rounded.name = "rounded-background-blur-panel"; rounded.lifetime = .keepAlways; add(rounded)
        let full = XCTAttachment(screenshot:app.screenshot()); full.name = "rounded-background-blur-page"; full.lifetime = .keepAlways; add(full)
        let toggle = app.buttons["background-blur-toggle"]
        toggle.tap()
        XCTAssertEqual(toggle.label,"开启背景模糊")
        let clear = XCTAttachment(screenshot:panel.screenshot()); clear.name = "rounded-background-blur-disabled"; clear.lifetime = .keepAlways; add(clear)
        toggle.tap()
        XCTAssertEqual(toggle.label,"关闭背景模糊")
    }

    func testComponentContracts() {
        let app = XCUIApplication()
        app.launchArguments += ["--page","contracts"]
        launch(app)
        XCTAssertTrue(app.staticTexts["updated"].waitForExistence(timeout:20))
        XCTAssertEqual(app.staticTexts["updated"].label,"initial")
        app.buttons["exercise"].tap()
        let status = app.staticTexts["result"]
        expectation(for: NSPredicate(format:"label == %@", "verified"), evaluatedWith:status)
        waitForExpectations(timeout:20)
        XCTAssertFalse(app.buttons["exercise"].isEnabled)
        XCTAssertEqual(app.staticTexts["updated"].label,"updated")
        XCTAssertEqual(app.textFields["controlled"].value as? String,"accepted")
        for id in ["spans","asset","media","switch","date","item-90","first","second"] {
            XCTAssertTrue(app.descendants(matching:.any)[id].exists,id)
        }
        XCTAssertEqual(app.staticTexts["spans"].label,"AB")
        for id in ["view.resize","text.update","rich.spans","button.disabled","input.controlled","scroll.offset","image.load","video.mount","native.switch","date.controlled","list.jump","fragment.children"] {
            print("AnseronUIContract:" + id)
        }
    }

    func testSharedPrimitiveButtons() {
        let app = XCUIApplication(); app.launchArguments += ["--page", "components"]; launch(app)
        let toggle = app.buttons["animation-mode-toggle"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 20))
        XCTAssertEqual(toggle.frame.width, 52, accuracy: 1)
        XCTAssertEqual(toggle.frame.height, 44, accuracy: 1)
        let scroll = app.scrollViews["component-scroll"]
        let increment = app.buttons["component-increment"]
        for _ in 0..<6 { if increment.isHittable { break }; scroll.swipeUp() }
        XCTAssertTrue(increment.isHittable); increment.tap()
        let count = app.staticTexts["component-count"]
        expectation(for: NSPredicate(format: "label == %@", "点击: 1"), evaluatedWith: count); waitForExpectations(timeout: 10)
        let disabled = app.buttons["component-disabled"]
        XCTAssertTrue(disabled.exists); XCTAssertFalse(disabled.isEnabled)
        disabled.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertEqual(count.label, "点击: 1")
        XCTAssertFalse(app.staticTexts["事件: disabled ERROR"].exists)
        let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = "shared-primitive-buttons-ios"; shot.lifetime = .keepAlways; add(shot)
    }
    func testEdgeSwipeBackCancelsAndRestoresRetainedPage() {
        let app = XCUIApplication(); launch(app)
        XCTAssertTrue(app.staticTexts["Count: 0"].waitForExistence(timeout: 15))
        app.buttons["+1"].tap()
        app.buttons["打开 Async Form"].tap()
        let params = app.staticTexts["form-route-params"]
        XCTAssertTrue(params.waitForExistence(timeout: 15))
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.005, dy: 0.5))
        // A short, slow drag must cancel without destroying the current page.
        edge.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.5)),
                   withVelocity: .slow, thenHoldForDuration: 0.3)
        XCTAssertTrue(params.isHittable)
        // replace must keep the previous entry available to the edge gesture.
        app.buttons["替换当前页并传参"].tap()
        expectation(for: NSPredicate(format: "label CONTAINS %@", "replace 的新参数"), evaluatedWith: params)
        waitForExpectations(timeout: 10)
        edge.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        XCTAssertTrue(app.staticTexts["Count: 1"].waitForExistence(timeout: 15))
        // There is no route to pop at the root.
        edge.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        XCTAssertTrue(app.staticTexts["Count: 1"].isHittable)
    }

    func testRoutingWithParametersAndReplacement() {
        let app = XCUIApplication(); launch(app)
        XCTAssertTrue(app.buttons["+1"].waitForExistence(timeout: 15)); app.buttons["+1"].tap()
        app.buttons["打开 Async Form"].tap()
        let params = app.staticTexts["form-route-params"]
        XCTAssertTrue(params.waitForExistence(timeout: 15))
        expectation(for: NSPredicate(format: "label CONTAINS %@", "\"count\":1"), evaluatedWith: params); waitForExpectations(timeout: 10)
        XCTAssertTrue(params.label.contains("来自 Counter 的参数"))
        app.buttons["替换当前页并传参"].tap()
        expectation(for: NSPredicate(format: "label CONTAINS %@", "replace 的新参数"), evaluatedWith: params); waitForExpectations(timeout: 10)
        app.buttons["返回 Counter"].tap()
        let root = app.staticTexts["counter-route-params"]
        XCTAssertTrue(root.waitForExistence(timeout: 15))
        expectation(for: NSPredicate(format: "label == %@", "路由参数: {}"), evaluatedWith: root); waitForExpectations(timeout: 10)
    }

    func testRouteParametersAndPreservedPageState() {
        let app = XCUIApplication(); launch(app)
        XCTAssertTrue(app.staticTexts["Count: 0"].waitForExistence(timeout: 15))
        app.buttons["+1"].tap()
        app.buttons["打开 Async Form"].tap()
        let params = app.staticTexts["form-route-params"]
        expectation(for: NSPredicate(format: "label CONTAINS %@", "\"count\":1"), evaluatedWith: params); waitForExpectations(timeout: 15)
        let field = app.textFields["form-draft"]
        XCTAssertTrue(field.waitForExistence(timeout: 10)); field.tap(); field.typeText("retained draft")
        app.buttons["打开 Counter 后返回验证表单保留"].tap()
        XCTAssertTrue(app.staticTexts["Count: 0"].waitForExistence(timeout: 15))
        app.buttons["返回上一页"].tap()
        XCTAssertTrue(field.waitForExistence(timeout: 15)); XCTAssertEqual(field.value as? String, "retained draft")
        app.buttons["替换当前页并传参"].tap()
        expectation(for: NSPredicate(format: "label CONTAINS %@", "replace 的新参数"), evaluatedWith: params); waitForExpectations(timeout: 15)
        XCTAssertEqual(field.value as? String, "Task name", "replace creates a fresh form")
        app.buttons["返回 Counter"].tap()
        XCTAssertTrue(app.staticTexts["Count: 1"].waitForExistence(timeout: 15))
    }

    func testStandardNativeServicesShowcase() {
        let app = XCUIApplication(); launch(app)
        XCTAssertTrue(app.segmentedControls.buttons["扩展"].waitForExistence(timeout: 15))
        app.segmentedControls.buttons["扩展"].tap()
        let info = app.buttons["native-info"]
        XCTAssertTrue(info.waitForExistence(timeout: 15))
        let scroll = app.scrollViews["extensions-scroll"]
        for _ in 0..<8 { if info.isHittable { break }; scroll.swipeUp() }
        XCTAssertTrue(info.isHittable); info.tap()
        let status = app.staticTexts["native-status"]
        expectation(for: NSPredicate(format: "label CONTAINS %@", "iOS"), evaluatedWith: status); waitForExpectations(timeout: 15)
        let storage = app.buttons["native-storage"]
        for _ in 0..<6 { if storage.isHittable { break }; scroll.swipeUp() }
        XCTAssertTrue(storage.isHittable); storage.tap()
        expectation(for: NSPredicate(format: "label CONTAINS %@", "AnseronUI 原生能力示例"), evaluatedWith: status); waitForExpectations(timeout: 15)
        let inbox = app.buttons["device-notification-inbox"]
        for _ in 0..<24 { if inbox.isHittable { break }; scroll.swipeUp() }
        XCTAssertTrue(inbox.isHittable); inbox.tap()
        let deviceStatus = app.staticTexts["device-status"]
        expectation(for: NSPredicate(format: "label BEGINSWITH %@", "["), evaluatedWith: deviceStatus); waitForExpectations(timeout: 15)
        let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = "standard-native-services"; shot.lifetime = .keepAlways; add(shot)
    }

    func testAnimationShowcase() {
        let app = XCUIApplication()
        app.launchArguments += ["--page", "components"]
        launch(app)
        let toggle = app.buttons["animation-mode-toggle"]
        XCTAssertTrue(toggle.waitForExistence(timeout:15))
        expectation(for:NSPredicate { _, _ in toggle.frame.width == 52 && toggle.frame.minX > 100 },evaluatedWith:toggle)
        waitForExpectations(timeout:5)
        toggle.tap()
        let box = app.otherElements["animation-layout-box"]
        XCTAssertTrue(box.waitForExistence(timeout:10))
        XCTAssertEqual(box.frame.width,70,accuracy:1)
        app.buttons["animation-layout-toggle"].tap()
        expectation(for:NSPredicate { _, _ in abs(box.frame.width-140)<1 },evaluatedWith:box)
        waitForExpectations(timeout:5)
        app.buttons["animation-sequence"].tap()
        let status = app.staticTexts["animation-status"]
        expectation(for:NSPredicate(format:"label == %@","串行动画完成"),evaluatedWith:status)
        waitForExpectations(timeout:8)
        // Starting an infinite animation and leaving the page must tear down its display link.
        app.scrollViews["component-scroll"].swipeUp()
        app.buttons["animation-repeat-toggle"].tap()
        app.buttons["animation-mode-toggle"].tap()
        XCTAssertTrue(app.otherElements["style-box"].waitForExistence(timeout:10))
    }

    func testLayoutStylesAndFloatingBall() {
        let app = XCUIApplication()
        app.launchArguments += ["--page", "components"]
        launch(app)
        let ball = app.otherElements["floating-ball"]
        XCTAssertTrue(ball.waitForExistence(timeout: 15))
        expectation(for: NSPredicate { _, _ in ball.frame.width == 56 && abs(ball.frame.minX - 248) < 2 }, evaluatedWith: ball)
        waitForExpectations(timeout: 10)
        let before = ball.frame
        let scroll = app.scrollViews["component-scroll"]
        let styleBox = app.otherElements["style-box"]
        let boxBefore = styleBox.frame
        let origin = app.coordinate(withNormalizedOffset: .zero)
        let start = origin.withOffset(CGVector(dx: before.midX, dy: before.midY))
        let end = origin.withOffset(CGVector(dx: before.midX - 70, dy: before.midY + 130))
        start.press(forDuration: 0.1, thenDragTo: end)
        XCTAssertEqual(ball.frame.minX, before.minX - 70, accuracy: 3)
        XCTAssertEqual(ball.frame.minY, before.minY + 130, accuracy: 3)
        XCTAssertEqual(styleBox.frame.minY, boxBefore.minY, accuracy: 2, "Dragging the overlay must not scroll")
        let fixed = ball.frame
        scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.85)).press(forDuration: 0.05,
            thenDragTo: scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.4)))
        XCTAssertEqual(ball.frame.minY, fixed.minY, accuracy: 2)
        app.buttons["layout-mode-toggle"].tap()
        let measured = app.staticTexts["layout-measurement"]
        expectation(for: NSPredicate(format: "label == %@", "画布: 280 · 实测: 280 × 64"), evaluatedWith: measured)
        waitForExpectations(timeout: 10)
        let row = app.otherElements["layout-between"]
        XCTAssertEqual(row.frame.width, 280, accuracy: 1)
        app.buttons["layout-width-toggle"].tap()
        expectation(for: NSPredicate(format: "label == %@", "画布: 220 · 实测: 220 × 64"), evaluatedWith: measured)
        waitForExpectations(timeout: 10)
        XCTAssertEqual(row.frame.width, 220, accuracy: 1)
        XCTAssertEqual(ball.frame.minY, fixed.minY, accuracy: 2)
    }

    func testAllBasicComponents() throws {
        let app = XCUIApplication()
        app.launchArguments += ["-AppleInterfaceStyle", "Light"]
        launch(app)
        app.segmentedControls.buttons["组件"].tap()
        let scroll = app.scrollViews["component-scroll"]
        XCTAssertTrue(scroll.waitForExistence(timeout: 15))
        func reveal(_ element: XCUIElement) {
            for _ in 0..<10 {
                if element.exists && element.isHittable && element.frame.minY >= scroll.frame.minY && element.frame.maxY <= scroll.frame.maxY { return }
                let upwards = !element.exists || element.frame.minY >= scroll.frame.minY
                scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: upwards ? 0.8 : 0.3))
                    .press(forDuration: 0.05, thenDragTo: scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: upwards ? 0.3 : 0.8)))
            }
            XCTFail("Component cannot be reached: \(element)")
        }
        func expect(_ id: String, _ value: String) {
            let label = app.staticTexts[id]
            let predicate = NSPredicate(format: "label == %@", value)
            expectation(for: predicate, evaluatedWith: label)
            waitForExpectations(timeout: 15)
        }
        let increment = app.buttons["component-increment"]
        reveal(increment); increment.tap()
        expect("component-count", "点击: 1")
        XCTAssertFalse(app.buttons["component-disabled"].isEnabled)
        let input = app.textFields["component-input"]
        reveal(input); input.tap(); input.typeText("AnseronUI\n")
        // The field can be current while the previous accessibility snapshot still shows the first key.
        XCTAssertTrue(app.staticTexts["input-echo"].wait(for: \.label, toEqual: "输入: AnseronUI", timeout: 30))

        let rich = app.descendants(matching: .any)["component-rich"].firstMatch
        reveal(rich)
        // Tap the underlined fourth span on the first line.
        let prefix = ("普通 " as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: 16)]).width
            + ("粗体 " as NSString).size(withAttributes: [.font: UIFont.boldSystemFont(ofSize: 16)]).width
            + ("斜体 " as NSString).size(withAttributes: [.font: UIFont.italicSystemFont(ofSize: 16)]).width
        rich.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: prefix + 10, dy: 10)).tap()
        expect("component-event", "事件: rich span 3")

        let pad = app.otherElements["touch-pad"]
        reveal(pad)
        pad.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)).press(forDuration: 0.1,
            thenDragTo: pad.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
        expect("component-event", "事件: touch up")
        XCTAssertNotEqual(app.staticTexts["touch-moves"].label, "移动事件: 0")
        XCTAssertEqual(app.staticTexts["touch-bubble"].label, "外层收到移动: 0")
        let propagation = app.buttons["允许事件冒泡"]
        reveal(propagation); propagation.tap()
        XCTAssertTrue(app.buttons["阻止事件冒泡"].waitForExistence(timeout: 5))
        let movedPad = app.otherElements["touch-pad"]
        reveal(movedPad)
        movedPad.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)).press(forDuration: 0.1,
            thenDragTo: movedPad.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
        let bubbled = NSPredicate(format: "label BEGINSWITH '外层收到移动: ' AND label != '外层收到移动: 0'")
        expectation(for: bubbled, evaluatedWith: app.staticTexts["touch-bubble"])
        waitForExpectations(timeout: 5)

        XCTAssertNotEqual(app.staticTexts["touch-capture"].label, "捕获收到移动: 0")
        // Ending outside the original pad must still complete the original stream.
        reveal(pad)
        pad.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5)).press(forDuration: 0.1,
            thenDragTo: pad.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 1.25)))
        expect("component-event", "事件: touch up")
        let actionToggle = app.buttons["touch-action-toggle"]
        reveal(actionToggle); actionToggle.tap()
        XCTAssertTrue(app.buttons["切换为允许纵向滚动"].waitForExistence(timeout: 5))
        reveal(pad)
        let initialY = pad.frame.minY
        pad.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.8)).press(forDuration: 0.1,
            thenDragTo: pad.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.2)))
        expect("component-event", "事件: touch up")
        XCTAssertEqual(pad.frame.minY, initialY, accuracy: 2, "touchAction none must retain vertical drags")
        reveal(actionToggle); actionToggle.tap()
        // Wait for the pan-y commit before starting a new touch stream.
        XCTAssertTrue(app.buttons["切换为完全接管触摸"].waitForExistence(timeout: 5))
        reveal(pad)
        pad.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.8)).press(forDuration: 0.1,
            thenDragTo: pad.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.1)))
        expect("component-event", "事件: touch cancel")

        let imageState = app.staticTexts["image-state"]
        reveal(imageState); expect("image-state", "Image: loaded")
        let image = app.images["component-image"]
        XCTAssertTrue(image.exists)
        let imageAttachment = XCTAttachment(screenshot: image.screenshot()); imageAttachment.name = "Image"; imageAttachment.lifetime = .keepAlways; add(imageAttachment)

        let play = app.buttons["video-play"]
        reveal(play); play.tap()
        expect("video-state", "Video: playing")
        let progress = NSPredicate(format: "label CONTAINS '首帧: yes' AND NOT (label BEGINSWITH '进度: 0s')")
        expectation(for: progress, evaluatedWith: app.staticTexts["video-progress"])
        waitForExpectations(timeout: 15)
        app.buttons["video-pause"].tap(); expect("video-state", "Video: paused")
        app.buttons["video-stop"].tap()
        let attachment = XCTAttachment(screenshot: app.screenshot()); attachment.name = "Components media"; attachment.lifetime = .keepAlways; add(attachment)
        let footer = app.staticTexts["scroll-footer"]
        reveal(footer)
        XCTAssertFalse(footer.label.hasSuffix("滚动: 0"))
        app.segmentedControls.buttons["Counter"].tap()
        XCTAssertTrue(app.staticTexts["Count: 0"].waitForExistence(timeout: 15))
    }

    func testNativeExtensions() {
        let app = XCUIApplication()
        app.launchArguments += ["--page", "extensions"]
        launch(app)
        func expect(_ id: String, _ value: String) {
            expectation(for: NSPredicate(format: "label == %@", value), evaluatedWith: app.staticTexts[id])
            waitForExpectations(timeout: 15)
        }
        XCTAssertTrue(app.buttons["读取平台信息"].waitForExistence(timeout: 15))
        app.buttons["读取平台信息"].tap(); expect("extension-platform", "平台: iOS")
        expect("canvas-status", "Canvas 已绘制")
        print("AnseronUIContract:canvas.frame")
        let control = app.switches["demo-switch-control"]
        XCTAssertTrue(control.exists)
        control.tap(); expect("extension-value", "开关: on")
        expect("extension-status", "状态: native change")
        app.buttons["更新原生属性"].tap(); expect("extension-value", "开关: off")
        XCTAssertEqual(control.value as? String, "0")
        app.buttons["调用原生方法"].tap(); expect("extension-status", "状态: ref toggle")
        XCTAssertEqual(control.value as? String, "1")
        app.buttons["测量原生节点"].tap(); expect("extension-status", "状态: measure 100")
        app.buttons["组件 ref 聚焦"].tap(); expect("extension-status", "状态: component focus")
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        app.textFields["extension-input"].typeText("ref test\n")
        // Return dismisses the keyboard asynchronously. During the animation
        // XCTest can report an invalid hit point for the button below it.
        expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: keyboard)
        waitForExpectations(timeout: 5)
        app.buttons["卸载原生组件"].tap()
        expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: control)
        waitForExpectations(timeout: 5)
        app.buttons["检查卸载 ref"].tap(); expect("extension-status", "状态: ref cleared / stale rejected")
        app.buttons["重新挂载"].tap(); XCTAssertTrue(control.waitForExistence(timeout: 5))
    }

    func testStartupAndPageSwitching() {
        let app = XCUIApplication()
        launch(app)
        XCTAssertTrue(app.staticTexts["Count: 0"].waitForExistence(timeout: 15))
        app.segmentedControls.buttons["Async form"].tap()
        XCTAssertTrue(app.staticTexts["Status: idle"].waitForExistence(timeout: 15))
        app.buttons["Wait"].tap()
        XCTAssertTrue(app.staticTexts["Status: done"].waitForExistence(timeout: 15))
        app.segmentedControls.buttons["Counter"].tap()
        XCTAssertTrue(app.staticTexts["Count: 0"].waitForExistence(timeout: 15))
        app.buttons["+1"].tap()
        XCTAssertTrue(app.staticTexts["Count: 1"].waitForExistence(timeout: 15))
    }

    func testCounterTextIsVisibleAfterUpdates() throws {
        let app = XCUIApplication()
        app.launchArguments += ["-AppleInterfaceStyle", "Light"]
        launch(app)
        try assertVisibleCounter(app.staticTexts["Count: 0"])
        app.buttons["+1"].tap()
        try assertVisibleCounter(app.staticTexts["Count: 1"])
    }

    private func assertVisibleCounter(_ label: XCUIElement) throws {
        XCTAssertTrue(label.waitForExistence(timeout: 15))
        let screenshot = label.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = label.label
        attachment.lifetime = .keepAlways
        add(attachment)

        // Accessibility still exposes the text when its backing surface is black.
        // Check actual rendered pixels, including both background and glyphs.
        let image = try XCTUnwrap(screenshot.image.cgImage)
        let width = image.width
        let height = image.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        try pixels.withUnsafeMutableBytes { buffer in
            let context = try XCTUnwrap(CGContext(
                data: buffer.baseAddress, width: width, height: height,
                bitsPerComponent: 8, bytesPerRow: width * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
            ))
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        }
        var backgroundPixels = 0
        var glyphPixels = 0
        for offset in stride(from: 0, to: pixels.count, by: 4) {
            let red = pixels[offset], green = pixels[offset + 1], blue = pixels[offset + 2]
            if red > 220 && green > 220 && blue > 220 { backgroundPixels += 1 }
            if red < 100 && green < 100 && blue < 100 { glyphPixels += 1 }
        }
        XCTAssertGreaterThan(backgroundPixels, width * height / 2, "Text must show the light parent background, not a black rectangle")
        XCTAssertGreaterThan(glyphPixels, width * height / 200, "Counter glyphs must actually be visible")
        let textWidth = (label.label as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: 20)]).width
        XCTAssertGreaterThanOrEqual(label.frame.width, ceil(textWidth), "Counter must have enough width to show the complete value")
    }

    func testSharedPages() throws {
        let app = XCUIApplication()
        launch(app)
        func expect(_ label: String) {
            XCTAssertTrue(app.staticTexts[label].waitForExistence(timeout: 15), "Missing: \(label)")
        }
        expect("Count: 0")
        app.buttons["+1"].tap()
        expect("Count: 1")
        app.segmentedControls.buttons["Async form"].tap()
        expect("Status: idle")
        let field = app.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText("iOS shared task")
        app.buttons["Add task"].tap()
        expect("iOS shared task")
        app.buttons["Wait"].tap()
        expect("Status: done")
        app.buttons["Load message"].tap()
        expect("Status: loaded from HTTP")
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.lifetime = .keepAlways
        add(screenshot)
        app.segmentedControls.buttons["Counter"].tap()
        expect("Count: 0")
        app.buttons["+1"].tap()
        expect("Count: 1")
    }
}
