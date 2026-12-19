import UIKit
import UserNotifications
#if ANSERONUI_BENCHMARK
import Darwin
#endif

@main final class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    var window: UIWindow?
    func application(_ app: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) { AnseronUINotifications.didRegister(deviceToken: token) }
    func application(_ app: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) { AnseronUINotifications.didFailToRegister(error) }
    func application(_ app: UIApplication, didReceiveRemoteNotification payload: [AnyHashable: Any], fetchCompletionHandler complete: @escaping (UIBackgroundFetchResult) -> Void) {
        AnseronUINotifications.receive(Dictionary(uniqueKeysWithValues: payload.map { (String(describing: $0.key), $0.value) })); complete(.noData)
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler complete: @escaping (UNNotificationPresentationOptions) -> Void) {
        DispatchQueue.main.async {
            AnseronUINotifications.receive(Dictionary(uniqueKeysWithValues: notification.request.content.userInfo.map { (String(describing: $0.key), $0.value) })); complete([.banner, .sound])
        }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler complete: @escaping () -> Void) {
        DispatchQueue.main.async {
            AnseronUINotifications.receive(Dictionary(uniqueKeysWithValues: response.notification.request.content.userInfo.map { (String(describing: $0.key), $0.value) }), opened: true); complete()
        }
    }
    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool { AnseronUILinks.receive(url); return true }
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        AnseronUIBackground.register("org.anseronui.demo.refresh") { complete in
            UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: "anseronui.demo.lastBackgroundRun"); complete(true); return nil
        }
        UNUserNotificationCenter.current().delegate = self
        if let url = options?[.url] as? URL { AnseronUILinks.receive(url) }
        return true
    }
}

final class DemoSceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        for context in options.urlContexts { AnseronUILinks.receive(context.url) }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = DemoController()
        window.makeKeyAndVisible()
        self.window = window
    }
    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        for context in contexts { AnseronUILinks.receive(context.url) }
    }
}

final class DemoController: UIViewController {
    private let selector = UISegmentedControl()
    private let content = AnseronUIRenderView(baseURL: URL(string: "http://127.0.0.1:5174"), extensions: demoExtensions())
    private let status = UILabel()
    #if ANSERONUI_BENCHMARK
    private var benchmarkCapture: IOSBenchmarkCapture?
    #endif
    private var pages: [String] = []
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        content.onFailure = { [weak self] error in self?.status.text = "Error: \(error)"; NSLog("AnseronUI: %@", String(describing: error)) }
        content.onDiagnostic = { [weak self] code, message in self?.status.text = "\(code): \(message)"; NSLog("AnseronUI: %@ %@", code, message) }
        pages = readPages()
        for page in pages { selector.insertSegment(withTitle: pageTitle(page), at: selector.numberOfSegments, animated: false) }
        selector.selectedSegmentIndex = min(selector.numberOfSegments - 1, 0)
        let arguments = ProcessInfo.processInfo.arguments
        if let flag = arguments.firstIndex(of: "--page"), arguments.indices.contains(flag + 1),
           let index = pages.firstIndex(of: arguments[flag + 1]) {
            selector.selectedSegmentIndex = index
        }
        selector.addTarget(self, action: #selector(selectPage), for: .valueChanged)
        selector.accessibilityIdentifier = "page-selector"
        status.font = .systemFont(ofSize: 12)
        #if ANSERONUI_BENCHMARK
        status.accessibilityIdentifier = "ios-benchmark-status"
        if ProcessInfo.processInfo.arguments.contains("--benchmark-virtual-list") {
            status.isUserInteractionEnabled = true
            status.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(finishBenchmarkCapture)))
        }
        #endif
        status.text = "AnseronUI · shared TSX → AOT Core → UIKit"
        for child in [selector, status, content] { child.translatesAutoresizingMaskIntoConstraints = false; view.addSubview(child) }
        NSLayoutConstraint.activate([
            selector.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
            selector.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            selector.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            status.topAnchor.constraint(equalTo: selector.bottomAnchor, constant: 10),
            status.leadingAnchor.constraint(equalTo: selector.leadingAnchor),
            content.topAnchor.constraint(equalTo: status.bottomAnchor, constant: 12),
            content.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            content.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            content.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
        ])
        selectPage()
    }
    #if ANSERONUI_BENCHMARK
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard ProcessInfo.processInfo.arguments.contains("--benchmark-virtual-list"), benchmarkCapture == nil else { return }
        let capture = IOSBenchmarkCapture()
        benchmarkCapture = capture
        status.text = "iOS benchmark running; tap to finish"
        capture.start { [weak self] report in
            guard let self else { return }
            do {
                let directory = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
                let destination = directory.appendingPathComponent("ios-benchmark.json")
                let data = try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys])
                try data.write(to: destination, options: .atomic)
                self.status.text = "iOS benchmark complete"
            } catch {
                self.status.text = "iOS benchmark failed: \(error)"
            }
        }
    }
    @objc private func finishBenchmarkCapture() { benchmarkCapture?.finish() }
    #endif
    @objc private func selectPage() {
        guard selector.selectedSegmentIndex >= 0, selector.selectedSegmentIndex < pages.count else { return }
        content.load(page: pages[selector.selectedSegmentIndex])
    }
    private func readPages() -> [String] {
        guard let url = Bundle.main.url(forResource: "core.manifest", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let values = object["pages"] as? [[String: Any]] else { return ["counter", "async-form", "components", "extensions"] }
        let result = values.compactMap { $0["name"] as? String }.filter { !$0.isEmpty }
        return result.isEmpty ? ["counter", "async-form", "components", "extensions"] : result
    }
    private func pageTitle(_ page: String) -> String { ["appearance": "外观", "counter": "Counter", "async-form": "Async form", "components": "组件", "extensions": "扩展"][page] ?? page }
}

#if ANSERONUI_BENCHMARK
@MainActor private final class IOSBenchmarkCapture: NSObject {
    private let timeoutSeconds = 60.0
    private var displayLink: CADisplayLink?
    private var memoryTimer: Timer?
    private var startedAt = 0.0
    private var lastFrameTimestamp: CFTimeInterval?
    private var frameIntervalsMs: [Double] = []
    private var rssBytes: [UInt64] = []
    private var completion: (([String: Any]) -> Void)?
    private var finished = false

    func start(completion: @escaping ([String: Any]) -> Void) {
        self.completion = completion
        startedAt = CACurrentMediaTime()
        displayLink = CADisplayLink(target: self, selector: #selector(recordFrame(_:)))
        displayLink?.add(to: .main, forMode: .common)
        sampleRSS()
        memoryTimer = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.sampleRSS() }
        }
        if let memoryTimer { RunLoop.main.add(memoryTimer, forMode: .common) }
    }

    @objc private func recordFrame(_ link: CADisplayLink) {
        guard !finished else { return }
        if let previous = lastFrameTimestamp {
            let interval = (link.timestamp - previous) * 1000
            if interval > 0 { frameIntervalsMs.append(interval) }
        }
        lastFrameTimestamp = link.timestamp
        if CACurrentMediaTime() - startedAt >= timeoutSeconds { finish() }
    }

    private func sampleRSS() {
        var info = mach_task_basic_info()
        var count = mach_msg_type_number_t(MemoryLayout<mach_task_basic_info>.size / MemoryLayout<natural_t>.size)
        let result = withUnsafeMutablePointer(to: &info) { pointer in
            pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), $0, &count)
            }
        }
        if result == KERN_SUCCESS { rssBytes.append(UInt64(info.resident_size)) }
    }

    fileprivate func finish() {
        guard !finished else { return }
        finished = true
        displayLink?.invalidate(); displayLink = nil
        memoryTimer?.invalidate(); memoryTimer = nil
        let elapsedMs = (CACurrentMediaTime() - startedAt) * 1000
        let targetFPS = Double(UIScreen.main.maximumFramesPerSecond)
        let targetFrameMs = 1000 / targetFPS
        let sortedIntervals = frameIntervalsMs.sorted()
        let sortedRSS = rssBytes.sorted()
        let report: [String: Any] = [
            "schemaVersion": 1,
            "mode": "ios-uikit-simulator",
            "fixture": "5000 variable-height rows; expand, repeated swipe, jump to row 4000 and prepend",
            "deviceModel": Self.deviceModel(),
            "systemVersion": UIDevice.current.systemVersion,
            "screenMaximumFPS": targetFPS,
            "elapsedMs": elapsedMs,
            "frameSampleCount": frameIntervalsMs.count,
            "effectiveFPS": Double(frameIntervalsMs.count) * 1000 / max(1, elapsedMs),
            "medianFPS": sortedIntervals.isEmpty ? 0 : 1000 / Self.percentile(sortedIntervals, 0.5),
            "frameTimeMs": ["p50": Self.percentile(sortedIntervals, 0.5), "p95": Self.percentile(sortedIntervals, 0.95), "p99": Self.percentile(sortedIntervals, 0.99), "max": sortedIntervals.last ?? 0],
            "missedFrameCount": frameIntervalsMs.filter { $0 > max(targetFrameMs * 1.5, targetFrameMs + 5) }.count,
            "rssSampleCount": rssBytes.count,
            "rssBytes": ["min": sortedRSS.first ?? 0, "median": Self.percentile(sortedRSS.map(Double.init), 0.5), "max": sortedRSS.last ?? 0],
            "rawFrameIntervalsMs": frameIntervalsMs,
            "rawRSSBytes": rssBytes,
        ]
        completion?(report)
        completion = nil
    }

    private static func percentile(_ sorted: [Double], _ percentile: Double) -> Double {
        guard !sorted.isEmpty else { return 0 }
        return sorted[min(sorted.count - 1, Int(ceil(Double(sorted.count) * percentile)) - 1)]
    }

    private static func deviceModel() -> String {
        var info = utsname()
        uname(&info)
        let capacity = MemoryLayout.size(ofValue: info.machine)
        return withUnsafePointer(to: &info.machine) {
            $0.withMemoryRebound(to: CChar.self, capacity: capacity) { String(cString: $0) }
        }
    }
}
#endif

@MainActor private func demoExtensions() -> IOSPlatformExtensions {
    IOSPlatformExtensions(modules: ["device": { method, args, completion in
        guard method == "info" else { throw NativeExtensionError.unsupportedMethod(method) }
        completion(.success(["platform": "iOS", "version": UIDevice.current.systemVersion])); return nil
    }], components: ["DemoSwitch": { emit in DemoSwitch(emit: emit) }])
}
@MainActor private final class DemoSwitch: NSObject, IOSNativeComponent {
    private let control = UISwitch()
    private let container = UIView(frame: CGRect(x: 0, y: 0, width: 100, height: 44))
    private let emit: (String, Any) -> Void
    var view: UIView { container }
    init(emit: @escaping (String, Any) -> Void) {
        self.emit = emit; super.init()
        // UISwitch enforces its intrinsic bounds; expose a layout-sized wrapper.
        control.sizeToFit()
        control.center = CGPoint(x: container.bounds.midX, y: container.bounds.midY)
        control.autoresizingMask = [.flexibleLeftMargin, .flexibleRightMargin, .flexibleTopMargin, .flexibleBottomMargin]
        control.accessibilityIdentifier = "demo-switch-control"
        container.addSubview(control)
        control.addTarget(self, action: #selector(changed), for: .valueChanged)
    }
    func setProps(_ props: [String: Any]) throws { control.setOn(props["value"] as? Bool ?? false, animated: false) }
    @objc private func changed() { emit("change", ["value": control.isOn]) }
    func invoke(_ method: String, args: Any, completion: @escaping NativeCompletion) throws -> (() -> Void)? {
        guard method == "toggle" else { throw NativeExtensionError.unsupportedMethod(method) }
        control.setOn(!control.isOn, animated: false)
        completion(.success(["value": control.isOn])); return nil
    }
    func dispose() { control.removeTarget(self, action: nil, for: .allEvents) }
}
