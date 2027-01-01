import UIKit

@MainActor enum ExampleSwitchPlugin {
    static func createExtensions() -> IOSPlatformExtensions {
        IOSPlatformExtensions(components: ["Example.Switch": { ExampleSwitch(emit: $0) }])
    }
}

@MainActor private final class ExampleSwitch: NSObject, IOSNativeComponent {
    private let control = UISwitch()
    private let emit: (String, Any) -> Void
    let view = UIView()

    init(emit: @escaping (String, Any) -> Void) {
        self.emit = emit
        super.init()
        // UIKit manages the switch's intrinsic size. The wrapper owns the TSX layout.
        control.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(control)
        NSLayoutConstraint.activate([
            control.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            control.centerYAnchor.constraint(equalTo: view.centerYAnchor)
        ])
        control.addTarget(self, action: #selector(changed), for: .valueChanged)
    }

    func setProps(_ props: [String: Any]) {
        control.setOn(props["value"] as? Bool ?? false, animated: false)
    }

    @objc private func changed() { emit("change", control.isOn) }

    func invoke(_ method: String, args: Any, completion: @escaping NativeCompletion) throws -> (() -> Void)? {
        guard method == "getValue" else { throw NativeExtensionError.unsupportedMethod(method) }
        completion(.success(control.isOn))
        return nil
    }

    func dispose() { control.removeTarget(self, action: nil, for: .allEvents) }
}
