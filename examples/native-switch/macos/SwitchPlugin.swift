import AppKit

@MainActor enum ExampleSwitchPlugin {
    static func createExtensions() -> MacOSPlatformExtensions {
        MacOSPlatformExtensions(components: ["Example.Switch": { ExampleSwitch(emit: $0) }])
    }
}

@MainActor private final class ExampleSwitch: NSObject, MacOSNativeComponent {
    private let control = NSSwitch()
    private let emit: (String, Any) -> Void
    var view: NSView { control }

    init(emit: @escaping (String, Any) -> Void) {
        self.emit = emit
        super.init()
        control.target = self
        control.action = #selector(changed)
    }

    func setProps(_ props: [String: Any]) {
        control.state = props["value"] as? Bool == true ? .on : .off
    }

    @objc private func changed() { emit("change", control.state == .on) }

    func invoke(_ method: String, args: Any, completion: @escaping NativeCompletion) throws -> (() -> Void)? {
        guard method == "getValue" else { throw NativeExtensionError.unsupportedMethod(method) }
        completion(.success(control.state == .on))
        return nil
    }

    func dispose() {
        control.action = nil
        control.target = nil
    }
}
