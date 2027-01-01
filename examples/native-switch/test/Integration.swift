import AppKit

@main @MainActor struct SwitchIntegration {
    static func main() throws {
        _ = NSApplication.shared
        let bundleID = CommandLine.arguments[1]
        let view = AnseronUIRenderView(
            frame: NSRect(x: 0, y: 0, width: 390, height: 844),
            extensions: AnseronUIPlugins.makeExtensions(),
            createCore: { try NativeCore(bundleBuildId: bundleID) })
        defer { view.destroy() }
        view.onFailure = { print("Host failure:", $0); exit(1) }
        view.onDiagnostic = { print("Diagnostic:", $0, $1) }
        func descendants(_ node: NSView) -> [NSView] {
            node.subviews.flatMap { [$0] + descendants($0) }
        }
        func control() -> NSSwitch? { descendants(view).compactMap { $0 as? NSSwitch }.first }
        func labels() -> [String] { descendants(view).compactMap { ($0 as? NSTextField)?.stringValue } }
        func wait(_ what: String, _ matches: () -> Bool) {
            let end = Date(timeIntervalSinceNow: 10)
            while !matches() && Date() < end { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.01)) }
            guard matches() else { print("Failed", what, labels()); exit(1) }
            print("OK", what)
        }
        func press(_ name: String) {
            let button = descendants(view).first { $0.accessibilityRole() == .button && $0.accessibilityLabel() == name }
            precondition(button != nil, name)
            button!.accessibilityPerformPress()
        }
        view.load(page: "home")
        wait("native NSSwitch") { control()?.state == .off && labels().contains("已关闭 · 事件 0") }
        let first = control()!
        press("切换属性")
        wait("silent prop update") { first.state == .on && labels().contains("已打开 · 事件 0") }
        press("读取原生值")
        wait("getValue true") { labels().contains("原生值开") }
        first.performClick(nil)
        wait("one event") { first.state == .off && labels().contains("已关闭 · 事件 1") }
        press("读取原生值")
        wait("getValue false") { labels().contains("原生值关") }
        press("卸载")
        wait("dispose and detach") { control() == nil && first.action == nil && first.target == nil }
        press("读取原生值")
        wait("ref cleared") { labels().contains("已卸载") }
        press("挂载")
        wait("fresh instance") { control() != nil && control() !== first }
        control()!.performClick(nil)
        wait("only the new control sends events") { labels().contains("已打开 · 事件 2") }
    }
}
