import Foundation
import Capacitor
import CoreMIDI
import CoreAudioKit
import UIKit

@objc(CoreMidiPlugin)
public class CoreMidiPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CoreMidiPlugin"
    public let jsName = "CoreMidi"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getDevices", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openBluetoothMidiPicker", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setKeepAwake", returnType: CAPPluginReturnPromise)
    ]

    private var midiClient = MIDIClientRef()
    private var inputPort = MIDIPortRef()
    private var connectedSources = Set<MIDIEndpointRef>()
    private var isSetup = false

    @objc func connect(_ call: CAPPluginCall) {
        if !isSetup {
            let status = setupCoreMidi()
            if status != noErr {
                call.reject("Failed to initialize CoreMIDI (OSStatus \(status))")
                return
            }
        }
        reconnectAllSources()
        call.resolve(["devices": listSources()])
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        teardownCoreMidi()
        call.resolve()
    }

    @objc func getDevices(_ call: CAPPluginCall) {
        call.resolve(["devices": listSources()])
    }

    @objc func setKeepAwake(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? true
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = enabled
            call.resolve()
        }
    }

    @objc func openBluetoothMidiPicker(_ call: CAPPluginCall) {
        if !isSetup {
            _ = setupCoreMidi()
            reconnectAllSources()
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self, let presenter = self.bridge?.viewController else {
                call.reject("No active view controller to present Bluetooth MIDI picker")
                return
            }

            let bleController = CABTMIDICentralViewController()
            let nav = UINavigationController(rootViewController: bleController)
            bleController.navigationItem.title = "Bluetooth MIDI Piano"
            bleController.navigationItem.rightBarButtonItem = UIBarButtonItem(
                barButtonSystemItem: .done,
                target: self,
                action: #selector(self.dismissBluetoothPicker)
            )
            nav.modalPresentationStyle = .formSheet
            presenter.present(nav, animated: true) {
                call.resolve()
            }
        }
    }

    @objc private func dismissBluetoothPicker() {
        DispatchQueue.main.async { [weak self] in
            self?.bridge?.viewController?.dismiss(animated: true) {
                self?.reconnectAllSources()
                self?.notifyListeners("devicesChanged", data: ["devices": self?.listSources() ?? []])
            }
        }
    }

    private func setupCoreMidi() -> OSStatus {
        let clientStatus = MIDIClientCreateWithBlock("PianoSightRead.MIDIClient" as CFString, &midiClient) { [weak self] notificationPtr in
            let msgID = notificationPtr.pointee.messageID
            if msgID == .msgSetupChanged || msgID == .msgObjectAdded || msgID == .msgObjectRemoved {
                DispatchQueue.main.async {
                    self?.reconnectAllSources()
                    self?.notifyListeners("devicesChanged", data: ["devices": self?.listSources() ?? []])
                }
            }
        }
        guard clientStatus == noErr else { return clientStatus }

        let portStatus = MIDIInputPortCreateWithBlock(
            midiClient,
            "PianoSightRead.MIDIInput" as CFString,
            &inputPort
        ) { [weak self] packetListPtr, _ in
            self?.handlePacketList(packetListPtr)
        }
        guard portStatus == noErr else {
            MIDIClientDispose(midiClient)
            midiClient = 0
            return portStatus
        }

        isSetup = true
        return noErr
    }

    private func teardownCoreMidi() {
        if inputPort != 0 {
            for src in connectedSources {
                MIDIPortDisconnectSource(inputPort, src)
            }
            connectedSources.removeAll()
            MIDIPortDispose(inputPort)
            inputPort = 0
        }
        if midiClient != 0 {
            MIDIClientDispose(midiClient)
            midiClient = 0
        }
        isSetup = false
    }

    private func reconnectAllSources() {
        guard isSetup, inputPort != 0 else { return }

        let sourceCount = MIDIGetNumberOfSources()
        var currentSources = Set<MIDIEndpointRef>()

        for idx in 0..<sourceCount {
            let src = MIDIGetSource(idx)
            if src == 0 { continue }
            currentSources.insert(src)
            if !connectedSources.contains(src) {
                MIDIPortConnectSource(inputPort, src, nil)
                connectedSources.insert(src)
            }
        }

        for oldSrc in connectedSources.subtracting(currentSources) {
            MIDIPortDisconnectSource(inputPort, oldSrc)
            connectedSources.remove(oldSrc)
        }
    }

    private func listSources() -> [[String: String]] {
        let sourceCount = MIDIGetNumberOfSources()
        var devices: [[String: String]] = []

        for idx in 0..<sourceCount {
            let src = MIDIGetSource(idx)
            if src == 0 { continue }
            var uid: MIDIUniqueID = 0
            MIDIObjectGetIntegerProperty(src, kMIDIPropertyUniqueID, &uid)
            let name = endpointDisplayName(src) ?? "MIDI Source \(idx + 1)"
            devices.append([
                "id": String(uid != 0 ? uid : Int32(idx)),
                "name": name
            ])
        }
        return devices
    }

    private func endpointDisplayName(_ endpoint: MIDIEndpointRef) -> String? {
        var param: Unmanaged<CFString>?
        if MIDIObjectGetStringProperty(endpoint, kMIDIPropertyDisplayName, &param) == noErr,
           let cfName = param?.takeRetainedValue() {
            return cfName as String
        }
        if MIDIObjectGetStringProperty(endpoint, kMIDIPropertyName, &param) == noErr,
           let cfName = param?.takeRetainedValue() {
            return cfName as String
        }
        return nil
    }

    private func handlePacketList(_ packetListPtr: UnsafePointer<MIDIPacketList>) {
        let timestampMs = ProcessInfo.processInfo.systemUptime * 1000.0
        guard let dataOffset = MemoryLayout<MIDIPacket>.offset(of: \MIDIPacket.data) else {
            return
        }

        for packetPtr in packetListPtr.unsafeSequence() {
            let length = Int(packetPtr.pointee.length)
            if length <= 0 { continue }

            let dataPtr = UnsafeRawPointer(packetPtr)
                .advanced(by: dataOffset)
                .assumingMemoryBound(to: UInt8.self)
            let bytes = (0..<length).map { Int(dataPtr[$0]) }

            notifyListeners("midiPacket", data: [
                "bytes": bytes,
                "timestampMs": timestampMs
            ])
        }
    }

    deinit {
        teardownCoreMidi()
    }
}
