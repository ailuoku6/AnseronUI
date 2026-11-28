import Foundation
import UIKit

@MainActor final class IOSDateTimePicker: NSObject, IOSNativeComponent {
    private let container = UIView()
    private let picker = UIDatePicker()
    private let formatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = .current
        formatter.dateFormat = "yyyy-MM-dd HH:mm"
        formatter.isLenient = false
        return formatter
    }()
    private var emit: ((String, Any) -> Void)?
    private var selected = Date()
    private var updating = false
    var view: UIView { container }

    init(emit: @escaping (String, Any) -> Void) {
        self.emit = emit
        super.init()
        picker.datePickerMode = .dateAndTime
        picker.preferredDatePickerStyle = .wheels
        picker.minuteInterval = 1
        picker.timeZone = .current
        picker.calendar = Calendar(identifier: .gregorian)
        picker.addTarget(self, action: #selector(changed), for: .valueChanged)
        picker.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(picker)
        NSLayoutConstraint.activate([
            picker.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            picker.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            picker.topAnchor.constraint(equalTo: container.topAnchor),
            picker.bottomAnchor.constraint(equalTo: container.bottomAnchor),
        ])
    }

    func setProps(_ props: [String: Any]) throws {
        if let value = props["value"] as? String {
            guard let date = formatter.date(from: value), formatter.string(from: date) == value else {
                throw NativeExtensionError.invalidArguments
            }
            if date != selected { selected = date; updating = true; picker.date = date; updating = false }
        }
        picker.isEnabled = !(props["disabled"] as? Bool ?? false)
    }

    @objc private func changed() {
        guard !updating, let emit else { return }
        selected = picker.date
        emit("change", formatter.string(from: selected))
    }

    func dispose() {
        emit = nil
        picker.removeTarget(self, action: #selector(changed), for: .valueChanged)
    }
}
