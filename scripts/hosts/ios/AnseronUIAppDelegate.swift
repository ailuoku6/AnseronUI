import UIKit
import UserNotifications

class AnseronUIAppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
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
        UNUserNotificationCenter.current().delegate = self
        if let url = options?[.url] as? URL { AnseronUILinks.receive(url) }
        return true
    }
}

class AnseronUISceneDelegate: UIResponder, UIWindowSceneDelegate {
    func makeRootViewController() -> UIViewController { preconditionFailure("Provide an app root controller") }
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        for context in options.urlContexts { AnseronUILinks.receive(context.url) }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = makeRootViewController()
        window.makeKeyAndVisible()
        self.window = window
    }
    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        for context in contexts { AnseronUILinks.receive(context.url) }
    }
}

class AnseronUIViewController: UIViewController {
    private var statusBarStyle: UIStatusBarStyle = .darkContent
    override var preferredStatusBarStyle: UIStatusBarStyle { statusBarStyle }
    let content: AnseronUIRenderView

    init(buildId: String, extensions: IOSPlatformExtensions, baseURL: URL? = URL(string: "http://127.0.0.1:5175")) {
        content = AnseronUIRenderView(baseURL: baseURL, extensions: extensions,
            createCore: { try NativeCore(bundleBuildId: buildId) })
        super.init(nibName: nil, bundle: nil)
    }
    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .white
        content.onPageBackgroundColor = { [weak self] color in
            guard let self else { return }
            let resolved = color.resolvedColor(with: self.traitCollection)
            var r: CGFloat = 1, g: CGFloat = 1, b: CGFloat = 1, alpha: CGFloat = 0
            resolved.getRed(&r, green: &g, blue: &b, alpha: &alpha)
            // Composite transparent page backgrounds over the host's white fallback.
            r = r * alpha + 1 - alpha
            g = g * alpha + 1 - alpha
            b = b * alpha + 1 - alpha
            let background = UIColor(red: r, green: g, blue: b, alpha: 1)
            self.view.backgroundColor = background
            self.view.window?.backgroundColor = background
            self.statusBarStyle = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5 ? .darkContent : .lightContent
            self.setNeedsStatusBarAppearanceUpdate()
        }
        content.onFailure = { error in NSLog("AnseronUI: %@", String(describing: error)) }
        content.onDiagnostic = { code, message in NSLog("AnseronUI: %@ %@", code, message) }
        content.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(content)
        NSLayoutConstraint.activate([
            content.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            content.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            content.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            content.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
        ])
        content.load(page: initialPage())
    }

    func initialPage() -> String {
        guard let url = Bundle.main.url(forResource: "core.manifest", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let pages = object["pages"] as? [[String: Any]],
              let name = pages.first?["name"] as? String, !name.isEmpty else { return "home" }
        return name
    }
}
