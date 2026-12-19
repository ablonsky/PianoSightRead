import Foundation
import Capacitor
import CoreMIDI
import CoreAudioKit
import CoreBluetooth
import UIKit

@objc(CoreMidiPlugin)
public class CoreMidiPlugin: CAPPlugin, CAPBridgedPlugin, UIAdaptivePresentationControllerDelegate, CBCentralManagerDelegate, CBPeripheralDelegate {
    public let identifier = "CoreMidiPlugin"
    public let jsName = "CoreMidi"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getDevices", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openBluetoothMidiPicker", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setKeepAwake", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "refreshDiagnostics", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scanBleMidi", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connectBlePeripheral", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnectBlePeripheral", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "forgetBlePeripheral", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resetBluetoothMidi", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearLogs", returnType: CAPPluginReturnPromise)
    ]

    private static let bleMidiServiceUUID = CBUUID(string: "03B80E5A-EDE8-4B33-A751-6CE34EC4C700")
    private static let bleMidiCharUUID = CBUUID(string: "7772E5DB-3868-4112-A1A9-F2669D106BF3")
    private static let lastBlePeripheralKey = "PianoSightRead.LastBleMidiPeripheralUUID"
    private static let savedBlePianosKey = "PianoSightRead.SavedBleMidiPianos"
    private static let forgottenBlePianosKey = "PianoSightRead.ForgottenBleMidiUUIDs"
    private static let pianoNameKeywords: [String] = [
        "midi", "piano", "keyboard", "roland", "yamaha", "casio", "kawai", "korg",
        "nord", "donner", "alesis", "arturia", "akai", "m-audio", "novation",
        "studiologic", "dexibell", "widi", "cme", "quicco", "mi.1", "m-vave",
        "sinco", "chocolate", "fp-", "cdp", "px-", "ap-", "gp-", "clp", "csp",
        "cvp", "psr", "dgx", "kdp", "kross", "krome", "keystation", "keylab",
        "launchkey", "oxygen", "mpk", "minilab", "lumi", "roli", "seaboard",
        "synth", "stage", "clavinova", "privia", "celviano", "digital"
    ]

    // Standard CoreMIDI state
    private var midiClient = MIDIClientRef()
    private var inputPort = MIDIPortRef()
    private var connectedSources = Set<MIDIEndpointRef>()
    private var isSetup = false

    // CoreBluetooth diagnostic & direct BLE-MIDI fallback state
    private var centralManager: CBCentralManager?
    private var discoveredPeripherals: [UUID: CBPeripheral] = [:]
    private var peripheralAdvNames: [UUID: String] = [:]
    private var peripheralRssi: [UUID: Int] = [:]
    private var alreadyConnectedIds = Set<UUID>()
    private var midiAdvertisedIds = Set<UUID>()
    private var activeBlePeripheral: CBPeripheral?
    private var activeBleChar: CBCharacteristic?
    private var pendingScanAfterPowerOn = false
    private var pendingBroadScan = false
    private var broadScanActive = false
    private var pendingAutoConnect = false
    private var scanStopWorkItem: DispatchWorkItem?
    private var connectTimeoutWorkItem: DispatchWorkItem?
    private var rxBlePacketCount = 0

    // Rolling diagnostic log
    private var logs: [String] = []
    private let logLock = NSLock()

    // MARK: - Plugin API

    @objc func connect(_ call: CAPPluginCall) {
        if !isSetup {
            let status = setupCoreMidi()
            if status != noErr {
                emitLog("CoreMIDI setup failed: OSStatus \(status)")
                call.reject("Failed to initialize CoreMIDI (OSStatus \(status))")
                return
            }
        }
        let actStatus = activateBluetoothDriver()
        reconnectAllSources()
        let sources = listSources()
        emitLog("CoreMIDI connect: activateStatus=\(actStatus), sources=\(sources.count)")

        // Hydrate saved pianos and automatically attempt BLE-MIDI reconnect if no CoreMIDI source is online
        ensureCentralManager()
        let hasOnlineCoreMidi = sources.contains { ($0["offline"] as? Bool) == false }
        if let cm = centralManager, cm.state == .poweredOn {
            hydrateSavedPeripherals(cm)
            if !hasOnlineCoreMidi {
                attemptAutoReconnectBle(cm)
            }
            notifyBleDevicesChanged()
        } else if !hasOnlineCoreMidi {
            pendingAutoConnect = true
        }

        call.resolve(["devices": listSources()])
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        teardownCoreMidi()
        if let p = activeBlePeripheral {
            centralManager?.cancelPeripheralConnection(p)
        }
        activeBlePeripheral = nil
        activeBleChar = nil
        call.resolve()
    }

    @objc func getDevices(_ call: CAPPluginCall) {
        call.resolve(["devices": listSources()])
    }

    @objc func clearLogs(_ call: CAPPluginCall) {
        logLock.lock()
        logs.removeAll()
        rxBlePacketCount = 0
        logLock.unlock()
        call.resolve()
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
        emitLog("Opening Apple CABTMIDICentralViewController...")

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
            nav.presentationController?.delegate = self
            presenter.present(nav, animated: true) {
                call.resolve()
            }
        }
    }

    @objc func refreshDiagnostics(_ call: CAPPluginCall) {
        if !isSetup {
            _ = setupCoreMidi()
        }
        let actStatus = activateBluetoothDriver()
        reconnectAllSources()

        ensureCentralManager()
        if let cm = centralManager, cm.state == .poweredOn {
            hydrateSavedPeripherals(cm)
            refreshRetrievedConnectedPeripherals(cm)
        }

        let sources = listSources()
        let devices = listAllCoreMidiDevices()
        let bleList = listBlePeripherals()
        let btState = describeCentralState(centralManager?.state)

        emitLog(
            "Refresh: bt=\(btState), activateBT=\(actStatus), sources=\(MIDIGetNumberOfSources()), devices=\(MIDIGetNumberOfDevices()), bleFound=\(bleList.count)"
        )

        notifyDevicesChanged()
        call.resolve([
            "bluetoothState": btState,
            "activateDriverStatus": Int(actStatus),
            "sourceCount": Int(MIDIGetNumberOfSources()),
            "destinationCount": Int(MIDIGetNumberOfDestinations()),
            "deviceCount": Int(MIDIGetNumberOfDevices()),
            "sources": sources,
            "allCoreMidiDevices": devices,
            "blePeripherals": bleList,
            "logs": snapshotLogs()
        ])
    }

    @objc func scanBleMidi(_ call: CAPPluginCall) {
        ensureCentralManager()
        guard let cm = centralManager else {
            call.reject("Failed to initialize CBCentralManager")
            return
        }

        let broad = call.getBool("broad") ?? true
        let stateStr = describeCentralState(cm.state)
        emitLog("BLE scan requested (broad=\(broad), state=\(stateStr))")

        if cm.state == .poweredOn {
            startBleScan(cm, broad: broad)
        } else {
            pendingScanAfterPowerOn = true
            pendingBroadScan = broad
            emitLog("Waiting for CBCentralManager poweredOn before scanning...")
        }

        call.resolve([
            "bluetoothState": stateStr,
            "peripherals": listBlePeripherals()
        ])
    }

    @objc func connectBlePeripheral(_ call: CAPPluginCall) {
        guard let idStr = call.getString("id"), let uuid = UUID(uuidString: idStr) else {
            call.reject("Missing or invalid peripheral id")
            return
        }
        ensureCentralManager()
        guard let cm = centralManager else {
            call.reject("CBCentralManager unavailable")
            return
        }

        var target = discoveredPeripherals[uuid]
        if target == nil {
            target = cm.retrievePeripherals(withIdentifiers: [uuid]).first
            if let p = target {
                discoveredPeripherals[uuid] = p
            }
        }
        guard let peripheral = target else {
            emitLog("BLE connect failed: peripheral \(idStr) not found")
            call.reject("Peripheral \(idStr) not found; scan again")
            return
        }

        // User explicitly selected this piano — un-forget it if previously forgotten
        removeForgottenId(idStr)

        // Cleanly disconnect any different active BLE piano before switching
        if let prev = activeBlePeripheral, prev.identifier != peripheral.identifier {
            if let ch = activeBleChar, prev.state == .connected {
                prev.setNotifyValue(false, for: ch)
            }
            cm.cancelPeripheralConnection(prev)
            activeBleChar = nil
            activeBlePeripheral = nil
        }

        cm.stopScan()
        broadScanActive = false
        scanStopWorkItem?.cancel()
        activeBlePeripheral = peripheral
        activeBleChar = nil
        rxBlePacketCount = 0
        peripheral.delegate = self

        let displayName = peripheralDisplayName(peripheral)
        emitLog("BLE connecting to '\(displayName)' (\(uuid.uuidString))...")
        emitBleStatus(level: "info", message: "Connecting to \(displayName)…", peripheralId: uuid.uuidString)
        scheduleConnectTimeout(for: peripheral, seconds: 10.0)
        cm.connect(peripheral, options: nil)
        notifyBleDevicesChanged()
        call.resolve()
    }

    @objc func disconnectBlePeripheral(_ call: CAPPluginCall) {
        connectTimeoutWorkItem?.cancel()
        connectTimeoutWorkItem = nil
        let idStr = call.getString("id")
        if let idStr = idStr, let uuid = UUID(uuidString: idStr) {
            if let target = discoveredPeripherals[uuid] ?? (activeBlePeripheral?.identifier == uuid ? activeBlePeripheral : nil) {
                if activeBlePeripheral?.identifier == uuid, let ch = activeBleChar, target.state == .connected {
                    target.setNotifyValue(false, for: ch)
                }
                centralManager?.cancelPeripheralConnection(target)
                if activeBlePeripheral?.identifier == uuid {
                    activeBleChar = nil
                    activeBlePeripheral = nil
                }
                let name = peripheralDisplayName(target)
                emitLog("Disconnected BLE piano '\(name)'")
                emitBleStatus(level: "info", message: "Disconnected \(name).", peripheralId: uuid.uuidString)
            }
        } else if let active = activeBlePeripheral {
            if let ch = activeBleChar, active.state == .connected {
                active.setNotifyValue(false, for: ch)
            }
            centralManager?.cancelPeripheralConnection(active)
            let name = peripheralDisplayName(active)
            emitLog("Disconnected active BLE piano '\(name)'")
            emitBleStatus(level: "info", message: "Disconnected \(name).", peripheralId: active.identifier.uuidString)
            activeBleChar = nil
            activeBlePeripheral = nil
        }
        notifyBleDevicesChanged()
        notifyDevicesChanged()
        call.resolve(["peripherals": listBlePeripherals()])
    }

    @objc func resetBluetoothMidi(_ call: CAPPluginCall) {
        scanStopWorkItem?.cancel()
        scanStopWorkItem = nil
        connectTimeoutWorkItem?.cancel()
        connectTimeoutWorkItem = nil
        broadScanActive = false
        pendingScanAfterPowerOn = false
        pendingBroadScan = false
        pendingAutoConnect = false

        if let cm = centralManager {
            cm.stopScan()
            if let active = activeBlePeripheral {
                if let ch = activeBleChar, active.state == .connected {
                    active.setNotifyValue(false, for: ch)
                }
                cm.cancelPeripheralConnection(active)
            }
            for p in discoveredPeripherals.values where p.state == .connected || p.state == .connecting {
                cm.cancelPeripheralConnection(p)
            }
        }

        activeBlePeripheral = nil
        activeBleChar = nil
        rxBlePacketCount = 0
        discoveredPeripherals.removeAll()
        peripheralAdvNames.removeAll()
        peripheralRssi.removeAll()
        alreadyConnectedIds.removeAll()
        midiAdvertisedIds.removeAll()

        // Tear down and rebuild both CoreMIDI and CoreBluetooth cleanly so users never need to restart the app
        teardownCoreMidi()
        let restartStatus = MIDIRestart()
        let setupStatus = setupCoreMidi()
        let actStatus = activateBluetoothDriver()
        reconnectAllSources()

        centralManager?.delegate = nil
        centralManager = CBCentralManager(delegate: self, queue: .main)

        emitLog("Reset Bluetooth & MIDI stack (MIDIRestart=\(restartStatus), setup=\(setupStatus), activateBT=\(actStatus))")
        emitBleStatus(
            level: "info",
            message: "Bluetooth & MIDI stack reset cleanly. Tap '+ Pair New Piano' or 'Reconnect Piano'."
        )
        notifyBleDevicesChanged()
        notifyDevicesChanged()

        call.resolve([
            "bluetoothState": describeCentralState(centralManager?.state),
            "devices": listSources(),
            "peripherals": listBlePeripherals()
        ])
    }

    @objc func forgetBlePeripheral(_ call: CAPPluginCall) {
        guard let idStr = call.getString("id") else {
            call.reject("Missing peripheral id")
            return
        }
        let uuid = UUID(uuidString: idStr)

        if let uuid = uuid {
            if let active = activeBlePeripheral, active.identifier == uuid {
                if let ch = activeBleChar, active.state == .connected {
                    active.setNotifyValue(false, for: ch)
                }
                centralManager?.cancelPeripheralConnection(active)
                activeBleChar = nil
                activeBlePeripheral = nil
            } else if let known = discoveredPeripherals[uuid], known.state == .connected || known.state == .connecting {
                centralManager?.cancelPeripheralConnection(known)
            }
            discoveredPeripherals.removeValue(forKey: uuid)
            peripheralAdvNames.removeValue(forKey: uuid)
            peripheralRssi.removeValue(forKey: uuid)
            alreadyConnectedIds.remove(uuid)
            midiAdvertisedIds.remove(uuid)
        }

        removeSavedPiano(idStr)
        addForgottenId(idStr)
        if UserDefaults.standard.string(forKey: Self.lastBlePeripheralKey) == idStr {
            UserDefaults.standard.removeObject(forKey: Self.lastBlePeripheralKey)
        }

        emitLog("Forgot BLE piano \(idStr)")
        notifyBleDevicesChanged()
        notifyDevicesChanged()
        call.resolve(["peripherals": listBlePeripherals()])
    }

    // MARK: - Picker Dismiss Handling

    @objc private func dismissBluetoothPicker() {
        DispatchQueue.main.async { [weak self] in
            self?.bridge?.viewController?.dismiss(animated: true) {
                self?.onPickerClosed(reason: "Done button")
            }
        }
    }

    public func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        onPickerClosed(reason: "swipe down")
    }

    private func onPickerClosed(reason: String) {
        let actStatus = activateBluetoothDriver()
        reconnectAllSources()
        emitLog("Apple BLE MIDI picker closed (\(reason)): activateBT=\(actStatus), sources=\(MIDIGetNumberOfSources())")
        notifyDevicesChanged()
    }

    // MARK: - CoreMIDI Internals

    private func activateBluetoothDriver() -> OSStatus {
        return MIDIBluetoothDriverActivateAllConnections()
    }

    private func setupCoreMidi() -> OSStatus {
        let clientStatus = MIDIClientCreateWithBlock("PianoSightRead.MIDIClient" as CFString, &midiClient) { [weak self] notificationPtr in
            let msgID = notificationPtr.pointee.messageID
            DispatchQueue.main.async {
                guard let self = self else { return }
                if msgID == .msgSetupChanged || msgID == .msgObjectAdded || msgID == .msgObjectRemoved {
                    self.reconnectAllSources()
                    self.emitLog("CoreMIDI notification \(msgID.rawValue): sources=\(MIDIGetNumberOfSources())")
                    self.notifyDevicesChanged()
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
        emitLog("CoreMIDI client & input port initialized")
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
                let st = MIDIPortConnectSource(inputPort, src, nil)
                connectedSources.insert(src)
                let name = stringProperty(src, kMIDIPropertyDisplayName) ?? stringProperty(src, kMIDIPropertyName) ?? "Source \(idx)"
                emitLog("Connected CoreMIDI source '\(name)' (status=\(st))")
            }
        }

        for oldSrc in connectedSources.subtracting(currentSources) {
            MIDIPortDisconnectSource(inputPort, oldSrc)
            connectedSources.remove(oldSrc)
        }

        releaseBleFallbackIfCoreMidiOnline()
    }

    private func hasOnlineCoreMidiSource() -> Bool {
        let sourceCount = MIDIGetNumberOfSources()
        for idx in 0..<sourceCount {
            let src = MIDIGetSource(idx)
            if src != 0 && intProperty(src, kMIDIPropertyOffline) == 0 {
                return true
            }
        }
        return false
    }

    private func releaseBleFallbackIfCoreMidiOnline() {
        guard hasOnlineCoreMidiSource(), let ble = activeBlePeripheral else { return }
        if let ch = activeBleChar, ble.state == .connected {
            ble.setNotifyValue(false, for: ch)
        }
        centralManager?.cancelPeripheralConnection(ble)
        activeBleChar = nil
        activeBlePeripheral = nil
        emitLog("CoreMIDI source online — released CoreBluetooth fallback to prevent duplicate notes")
    }

    private func listSources() -> [[String: Any]] {
        let sourceCount = MIDIGetNumberOfSources()
        var devices: [[String: Any]] = []

        for idx in 0..<sourceCount {
            let src = MIDIGetSource(idx)
            if src == 0 { continue }
            let uid = intProperty(src, kMIDIPropertyUniqueID)
            let offline = intProperty(src, kMIDIPropertyOffline) != 0
            let name = stringProperty(src, kMIDIPropertyDisplayName)
                ?? stringProperty(src, kMIDIPropertyName)
                ?? "MIDI Source \(idx + 1)"
            let driver = stringProperty(src, kMIDIPropertyDriverOwner) ?? "unknown"
            devices.append([
                "id": String(uid != 0 ? uid : Int32(idx)),
                "name": name,
                "offline": offline,
                "driverOwner": driver
            ])
        }

        // Include direct CoreBluetooth MIDI peripheral if subscribed
        if let ble = activeBlePeripheral, activeBleChar != nil {
            devices.append([
                "id": ble.identifier.uuidString,
                "name": ble.name ?? "Bluetooth MIDI Piano",
                "offline": ble.state != .connected,
                "driverOwner": "CoreBluetooth.BLEMIDI"
            ])
        }

        return devices
    }

    private func listAllCoreMidiDevices() -> [[String: Any]] {
        let count = MIDIGetNumberOfDevices()
        var out: [[String: Any]] = []
        for idx in 0..<count {
            let dev = MIDIGetDevice(idx)
            if dev == 0 { continue }
            out.append([
                "name": stringProperty(dev, kMIDIPropertyDisplayName) ?? stringProperty(dev, kMIDIPropertyName) ?? "Device \(idx)",
                "manufacturer": stringProperty(dev, kMIDIPropertyManufacturer) ?? "",
                "model": stringProperty(dev, kMIDIPropertyModel) ?? "",
                "driverOwner": stringProperty(dev, kMIDIPropertyDriverOwner) ?? "",
                "offline": intProperty(dev, kMIDIPropertyOffline) != 0
            ])
        }
        return out
    }

    private func stringProperty(_ obj: MIDIObjectRef, _ prop: CFString) -> String? {
        var param: Unmanaged<CFString>?
        if MIDIObjectGetStringProperty(obj, prop, &param) == noErr,
           let cf = param?.takeRetainedValue() {
            return cf as String
        }
        return nil
    }

    private func intProperty(_ obj: MIDIObjectRef, _ prop: CFString) -> Int32 {
        var val: Int32 = 0
        MIDIObjectGetIntegerProperty(obj, prop, &val)
        return val
    }

    private func handlePacketList(_ packetListPtr: UnsafePointer<MIDIPacketList>) {
        let timestampMs = ProcessInfo.processInfo.systemUptime * 1000.0
        guard let dataOffset = MemoryLayout<MIDIPacket>.offset(of: \MIDIPacket.data) else {
            return
        }

        var packets: [[Int]] = []
        for packetPtr in packetListPtr.unsafeSequence() {
            let length = Int(packetPtr.pointee.length)
            if length <= 0 { continue }
            let dataPtr = UnsafeRawPointer(packetPtr)
                .advanced(by: dataOffset)
                .assumingMemoryBound(to: UInt8.self)
            packets.append((0..<length).map { Int(dataPtr[$0]) })
        }

        if packets.isEmpty { return }
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            for bytes in packets {
                self.notifyListeners("midiPacket", data: [
                    "bytes": bytes,
                    "timestampMs": timestampMs
                ])
            }
        }
    }

    // MARK: - CoreBluetooth BLE-MIDI Diagnostics & Direct Fallback

    private func ensureCentralManager() {
        if centralManager == nil {
            centralManager = CBCentralManager(delegate: self, queue: .main)
        }
    }

    private func loadSavedPianos() -> [String: String] {
        var saved = UserDefaults.standard.dictionary(forKey: Self.savedBlePianosKey) as? [String: String] ?? [:]
        // Migrate legacy single lastBlePeripheralKey into saved list if not forgotten
        if let legacyId = UserDefaults.standard.string(forKey: Self.lastBlePeripheralKey),
           saved[legacyId] == nil,
           !loadForgottenIds().contains(legacyId) {
            saved[legacyId] = "Saved Bluetooth Piano"
        }
        return saved
    }

    private func savePiano(id: String, name: String) {
        var saved = loadSavedPianos()
        saved[id] = name
        UserDefaults.standard.set(saved, forKey: Self.savedBlePianosKey)
        UserDefaults.standard.set(id, forKey: Self.lastBlePeripheralKey)
    }

    private func removeSavedPiano(_ id: String) {
        var saved = loadSavedPianos()
        saved.removeValue(forKey: id)
        UserDefaults.standard.set(saved, forKey: Self.savedBlePianosKey)
    }

    private func loadForgottenIds() -> Set<String> {
        let arr = UserDefaults.standard.stringArray(forKey: Self.forgottenBlePianosKey) ?? []
        return Set(arr)
    }

    private func addForgottenId(_ id: String) {
        var set = loadForgottenIds()
        set.insert(id)
        UserDefaults.standard.set(Array(set), forKey: Self.forgottenBlePianosKey)
    }

    private func removeForgottenId(_ id: String) {
        var set = loadForgottenIds()
        if set.remove(id) != nil {
            UserDefaults.standard.set(Array(set), forKey: Self.forgottenBlePianosKey)
        }
    }

    private func peripheralDisplayName(_ peripheral: CBPeripheral) -> String {
        if let name = peripheral.name?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            return name
        }
        if let adv = peripheralAdvNames[peripheral.identifier]?.trimmingCharacters(in: .whitespacesAndNewlines), !adv.isEmpty {
            return adv
        }
        if let savedName = loadSavedPianos()[peripheral.identifier.uuidString], !savedName.isEmpty {
            return savedName
        }
        return "Unnamed BLE Device"
    }

    private func nameLooksLikePiano(_ name: String) -> Bool {
        let lower = name.lowercased()
        return Self.pianoNameKeywords.contains { lower.contains($0) }
    }

    private func hydrateSavedPeripherals(_ cm: CBCentralManager) {
        let saved = loadSavedPianos()
        let uuids = saved.keys.compactMap { UUID(uuidString: $0) }
        guard !uuids.isEmpty else { return }
        for p in cm.retrievePeripherals(withIdentifiers: uuids) {
            discoveredPeripherals[p.identifier] = p
            midiAdvertisedIds.insert(p.identifier)
        }
    }

    private func refreshRetrievedConnectedPeripherals(_ cm: CBCentralManager) {
        let forgotten = loadForgottenIds()
        let connected = cm.retrieveConnectedPeripherals(withServices: [Self.bleMidiServiceUUID])
        alreadyConnectedIds.removeAll()
        for p in connected {
            if forgotten.contains(p.identifier.uuidString) && activeBlePeripheral?.identifier != p.identifier {
                continue
            }
            discoveredPeripherals[p.identifier] = p
            alreadyConnectedIds.insert(p.identifier)
            midiAdvertisedIds.insert(p.identifier)
            emitLog("OS already-connected BLE MIDI peripheral: '\(peripheralDisplayName(p))' (state=\(describePeripheralState(p.state)))")
        }
    }

    private func startBleScan(_ cm: CBCentralManager, broad: Bool) {
        scanStopWorkItem?.cancel()
        cm.stopScan()
        broadScanActive = broad

        // Drop stale disconnected non-saved discoveries before starting a fresh sweep
        let savedIds = Set(loadSavedPianos().keys)
        for (uuid, p) in discoveredPeripherals {
            let isSaved = savedIds.contains(uuid.uuidString)
            let isActive = activeBlePeripheral?.identifier == uuid
            if !isSaved && !isActive && p.state != .connected && p.state != .connecting {
                discoveredPeripherals.removeValue(forKey: uuid)
                peripheralRssi.removeValue(forKey: uuid)
                peripheralAdvNames.removeValue(forKey: uuid)
                midiAdvertisedIds.remove(uuid)
            }
        }

        hydrateSavedPeripherals(cm)
        refreshRetrievedConnectedPeripherals(cm)

        if broad {
            // Broad Bluetooth sweep catches pianos that omit the 128-bit MIDI UUID from primary adverts
            cm.scanForPeripherals(
                withServices: nil,
                options: [CBCentralManagerScanOptionAllowDuplicatesKey: false]
            )
            emitLog("Broad BLE sweep started (all nearby MIDI & Bluetooth pianos, 12s)...")
        } else {
            cm.scanForPeripherals(
                withServices: [Self.bleMidiServiceUUID],
                options: [CBCentralManagerScanOptionAllowDuplicatesKey: false]
            )
            emitLog("Scanning for BLE-MIDI service 03B80E5A-... (10s)...")
        }
        notifyBleDevicesChanged()

        let duration = broad ? 12.0 : 10.0
        let stopWork = DispatchWorkItem { [weak self, weak cm] in
            cm?.stopScan()
            self?.broadScanActive = false
            self?.emitLog("BLE scan finished (found \(self?.discoveredPeripherals.count ?? 0) device(s))")
            self?.notifyBleDevicesChanged()
        }
        scanStopWorkItem = stopWork
        DispatchQueue.main.asyncAfter(deadline: .now() + duration, execute: stopWork)
    }

    private func listBlePeripherals() -> [[String: Any]] {
        let saved = loadSavedPianos()
        var entries: [[String: Any]] = []
        var seenIds = Set<String>()

        for p in discoveredPeripherals.values {
            let idStr = p.identifier.uuidString
            seenIds.insert(idStr)
            let name = peripheralDisplayName(p)
            let isSaved = saved[idStr] != nil
            let isMidi = midiAdvertisedIds.contains(p.identifier) || alreadyConnectedIds.contains(p.identifier) || isSaved
            let looksPiano = isMidi || nameLooksLikePiano(name)
            entries.append([
                "id": idStr,
                "name": name,
                "rssi": peripheralRssi[p.identifier] ?? 0,
                "state": describePeripheralState(p.state),
                "alreadyConnected": alreadyConnectedIds.contains(p.identifier),
                "isSaved": isSaved,
                "isMidiAdvertised": isMidi,
                "looksLikePiano": looksPiano
            ])
        }

        // Also surface any saved pianos not currently returned by retrievePeripherals so the user can Forget them
        for (idStr, savedName) in saved where !seenIds.contains(idStr) {
            entries.append([
                "id": idStr,
                "name": savedName,
                "rssi": 0,
                "state": "disconnected",
                "alreadyConnected": false,
                "isSaved": true,
                "isMidiAdvertised": true,
                "looksLikePiano": true
            ])
        }

        return entries.sorted { a, b in
            let aConn = (a["state"] as? String) == "connected"
            let bConn = (b["state"] as? String) == "connected"
            if aConn != bConn { return aConn }
            let aSaved = (a["isSaved"] as? Bool) ?? false
            let bSaved = (b["isSaved"] as? Bool) ?? false
            if aSaved != bSaved { return aSaved }
            let aMidi = (a["isMidiAdvertised"] as? Bool) ?? false
            let bMidi = (b["isMidiAdvertised"] as? Bool) ?? false
            if aMidi != bMidi { return aMidi }
            let aPiano = (a["looksLikePiano"] as? Bool) ?? false
            let bPiano = (b["looksLikePiano"] as? Bool) ?? false
            if aPiano != bPiano { return aPiano }
            return (a["name"] as? String ?? "") < (b["name"] as? String ?? "")
        }
    }

    private func attemptAutoReconnectBle(_ cm: CBCentralManager) {
        guard !hasOnlineCoreMidiSource() else { return }
        guard activeBlePeripheral == nil || activeBlePeripheral?.state != .connected else { return }
        let forgotten = loadForgottenIds()
        hydrateSavedPeripherals(cm)
        refreshRetrievedConnectedPeripherals(cm)

        var target: CBPeripheral?
        if let savedId = UserDefaults.standard.string(forKey: Self.lastBlePeripheralKey),
           !forgotten.contains(savedId),
           let uuid = UUID(uuidString: savedId) {
            target = discoveredPeripherals[uuid] ?? cm.retrievePeripherals(withIdentifiers: [uuid]).first
        }
        if target == nil, let firstOsConnectedId = alreadyConnectedIds.first(where: { !forgotten.contains($0.uuidString) }) {
            target = discoveredPeripherals[firstOsConnectedId]
        }

        guard let peripheral = target else { return }
        discoveredPeripherals[peripheral.identifier] = peripheral
        activeBlePeripheral = peripheral
        activeBleChar = nil
        rxBlePacketCount = 0
        peripheral.delegate = self
        let displayName = peripheralDisplayName(peripheral)
        emitLog("Auto-reconnecting to BLE MIDI piano '\(displayName)'...")
        emitBleStatus(level: "info", message: "Auto-reconnecting to \(displayName)…", peripheralId: peripheral.identifier.uuidString)
        scheduleConnectTimeout(for: peripheral, seconds: 10.0)
        cm.connect(peripheral, options: nil)
    }

    private func scheduleConnectTimeout(for peripheral: CBPeripheral, seconds: Double) {
        connectTimeoutWorkItem?.cancel()
        let targetId = peripheral.identifier
        let work = DispatchWorkItem { [weak self] in
            guard let self = self else { return }
            let isStillWaiting =
                self.activeBlePeripheral?.identifier == targetId &&
                (peripheral.state != .connected || self.activeBleChar == nil)
            guard isStillWaiting else { return }

            let name = self.peripheralDisplayName(peripheral)
            self.centralManager?.cancelPeripheralConnection(peripheral)
            self.activeBlePeripheral = nil
            self.activeBleChar = nil
            self.emitLog("BLE connect TIMED OUT for '\(name)' after \(Int(seconds))s — cancelled")
            self.emitBleStatus(
                level: "error",
                message: "Timed out connecting to \(name). Make sure the piano is powered on and not paired to another app/device, or tap Reset Bluetooth MIDI.",
                peripheralId: targetId.uuidString
            )
            self.notifyBleDevicesChanged()
            self.notifyDevicesChanged()
        }
        connectTimeoutWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
    }

    public func centralManagerDidUpdateState(_ central: CBCentralManager) {
        let stateStr = describeCentralState(central.state)
        emitLog("CBCentralManager state -> \(stateStr)")
        if central.state == .poweredOff {
            emitBleStatus(
                level: "error",
                message: "iPad Bluetooth is turned off. Enable Bluetooth in iPad Settings, then tap Reconnect Piano."
            )
        } else if central.state == .unauthorized {
            emitBleStatus(
                level: "error",
                message: "Bluetooth permission is denied for PianoSightRead. Enable Bluetooth in iPad Settings → PianoSightRead."
            )
        } else if central.state == .poweredOn {
            hydrateSavedPeripherals(central)
            refreshRetrievedConnectedPeripherals(central)
            if pendingScanAfterPowerOn {
                pendingScanAfterPowerOn = false
                let broad = pendingBroadScan
                pendingBroadScan = false
                startBleScan(central, broad: broad)
            } else if pendingAutoConnect {
                pendingAutoConnect = false
                attemptAutoReconnectBle(central)
                notifyBleDevicesChanged()
            } else {
                notifyBleDevicesChanged()
            }
        }
    }

    public func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        let advServiceUUIDs = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? [])
            + (advertisementData[CBAdvertisementDataOverflowServiceUUIDsKey] as? [CBUUID] ?? [])
            + (advertisementData[CBAdvertisementDataSolicitedServiceUUIDsKey] as? [CBUUID] ?? [])
        let hasMidiService = advServiceUUIDs.contains(Self.bleMidiServiceUUID)
        let advName = (advertisementData[CBAdvertisementDataLocalNameKey] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let pName = peripheral.name?.trimmingCharacters(in: .whitespacesAndNewlines)
        let bestName = (pName?.isEmpty == false ? pName : nil) ?? (advName?.isEmpty == false ? advName : nil)

        if hasMidiService {
            midiAdvertisedIds.insert(peripheral.identifier)
        } else if broadScanActive {
            // In broad sweep mode, skip unnamed or non-connectable BLE beacons (AirTags, trackers, etc.)
            let isConnectable = (advertisementData[CBAdvertisementDataIsConnectable] as? NSNumber)?.boolValue ?? true
            guard isConnectable, bestName != nil else { return }
        }

        let isNew = discoveredPeripherals[peripheral.identifier] == nil
        discoveredPeripherals[peripheral.identifier] = peripheral
        if let advName = advName, !advName.isEmpty {
            peripheralAdvNames[peripheral.identifier] = advName
        }
        peripheralRssi[peripheral.identifier] = RSSI.intValue
        if isNew {
            let tag = hasMidiService ? "BLE-MIDI" : "BLE"
            emitLog("Discovered \(tag): '\(bestName ?? "Unnamed")' RSSI=\(RSSI.intValue)")
        }
        notifyBleDevicesChanged()
    }

    public func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        let name = peripheralDisplayName(peripheral)
        emitLog("BLE didConnect '\(name)' — discovering MIDI service...")
        emitBleStatus(level: "info", message: "Connected to \(name) — starting MIDI handshake…", peripheralId: peripheral.identifier.uuidString)
        notifyBleDevicesChanged()
        peripheral.discoverServices([Self.bleMidiServiceUUID])
    }

    public func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        connectTimeoutWorkItem?.cancel()
        connectTimeoutWorkItem = nil
        let name = peripheralDisplayName(peripheral)
        let errMsg = error?.localizedDescription ?? "connection rejected"
        emitLog("BLE didFailToConnect '\(name)': \(errMsg)")
        if activeBlePeripheral?.identifier == peripheral.identifier {
            activeBlePeripheral = nil
            activeBleChar = nil
        }
        emitBleStatus(
            level: "error",
            message: "Failed to connect to \(name) (\(errMsg)). Try Reset Bluetooth MIDI or power-cycle your piano.",
            peripheralId: peripheral.identifier.uuidString
        )
        notifyBleDevicesChanged()
        notifyDevicesChanged()
    }

    public func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        let name = peripheralDisplayName(peripheral)
        let errText = error?.localizedDescription ?? "clean disconnect"
        emitLog("BLE didDisconnect '\(name)': \(errText)")
        if activeBlePeripheral?.identifier == peripheral.identifier {
            connectTimeoutWorkItem?.cancel()
            connectTimeoutWorkItem = nil
            activeBleChar = nil
            activeBlePeripheral = nil
        }
        if let err = error {
            emitBleStatus(
                level: "warning",
                message: "\(name) disconnected unexpectedly (\(err.localizedDescription)). Tap Reconnect Piano or Reset Bluetooth MIDI.",
                peripheralId: peripheral.identifier.uuidString
            )
        }
        notifyBleDevicesChanged()
        notifyDevicesChanged()
    }

    public func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        let name = peripheralDisplayName(peripheral)
        if let err = error {
            connectTimeoutWorkItem?.cancel()
            connectTimeoutWorkItem = nil
            emitLog("BLE didDiscoverServices error: \(err.localizedDescription)")
            centralManager?.cancelPeripheralConnection(peripheral)
            if activeBlePeripheral?.identifier == peripheral.identifier {
                activeBlePeripheral = nil
                activeBleChar = nil
            }
            emitBleStatus(
                level: "error",
                message: "MIDI handshake failed for \(name) (\(err.localizedDescription)). Tap Reset Bluetooth MIDI and try again.",
                peripheralId: peripheral.identifier.uuidString
            )
            notifyBleDevicesChanged()
            notifyDevicesChanged()
            return
        }
        let services = peripheral.services ?? []
        let uuids = services.map { $0.uuid.uuidString }.joined(separator: ", ")
        emitLog("BLE services (\(services.count)): [\(uuids)]")

        guard let midiService = services.first(where: { $0.uuid == Self.bleMidiServiceUUID }) else {
            connectTimeoutWorkItem?.cancel()
            connectTimeoutWorkItem = nil
            emitLog("'\(name)' does not expose BLE-MIDI service — disconnecting")
            centralManager?.cancelPeripheralConnection(peripheral)
            if activeBlePeripheral?.identifier == peripheral.identifier {
                activeBlePeripheral = nil
                activeBleChar = nil
            }
            emitBleStatus(
                level: "warning",
                message: "'\(name)' is not a Bluetooth MIDI piano (no BLE-MIDI service found).",
                peripheralId: peripheral.identifier.uuidString
            )
            notifyBleDevicesChanged()
            notifyDevicesChanged()
            return
        }
        // Confirmed real BLE-MIDI piano — remember it for quick reconnect & Forget management
        midiAdvertisedIds.insert(peripheral.identifier)
        savePiano(id: peripheral.identifier.uuidString, name: name)
        peripheral.discoverCharacteristics([Self.bleMidiCharUUID], for: midiService)
    }

    public func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        let name = peripheralDisplayName(peripheral)
        if let err = error {
            connectTimeoutWorkItem?.cancel()
            connectTimeoutWorkItem = nil
            emitLog("BLE didDiscoverCharacteristics error: \(err.localizedDescription)")
            centralManager?.cancelPeripheralConnection(peripheral)
            if activeBlePeripheral?.identifier == peripheral.identifier {
                activeBlePeripheral = nil
                activeBleChar = nil
            }
            emitBleStatus(
                level: "error",
                message: "MIDI setup failed on \(name) (\(err.localizedDescription)). Tap Reset Bluetooth MIDI and retry.",
                peripheralId: peripheral.identifier.uuidString
            )
            notifyBleDevicesChanged()
            notifyDevicesChanged()
            return
        }
        let chars = service.characteristics ?? []
        emitLog("BLE MIDI characteristics found: \(chars.count)")
        guard let midiChar = chars.first(where: { $0.uuid == Self.bleMidiCharUUID }) else {
            connectTimeoutWorkItem?.cancel()
            connectTimeoutWorkItem = nil
            emitLog("BLE MIDI I/O characteristic 7772E5DB-... missing — disconnecting")
            centralManager?.cancelPeripheralConnection(peripheral)
            if activeBlePeripheral?.identifier == peripheral.identifier {
                activeBlePeripheral = nil
                activeBleChar = nil
            }
            emitBleStatus(
                level: "error",
                message: "\(name) is missing the BLE-MIDI characteristic. Tap Reset Bluetooth MIDI and try again.",
                peripheralId: peripheral.identifier.uuidString
            )
            notifyBleDevicesChanged()
            notifyDevicesChanged()
            return
        }

        activeBleChar = midiChar
        let props = describeProperties(midiChar.properties)
        emitLog("MIDI char props: [\(props)] — triggering spec read + setNotifyValue(true)...")
        if midiChar.properties.contains(.read) {
            peripheral.readValue(for: midiChar)
        }
        peripheral.setNotifyValue(true, for: midiChar)
    }

    public func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        connectTimeoutWorkItem?.cancel()
        connectTimeoutWorkItem = nil
        let name = peripheralDisplayName(peripheral)
        if let err = error {
            emitLog("BLE setNotifyValue ERROR: \(err.localizedDescription)")
            centralManager?.cancelPeripheralConnection(peripheral)
            if activeBlePeripheral?.identifier == peripheral.identifier {
                activeBlePeripheral = nil
                activeBleChar = nil
            }
            emitBleStatus(
                level: "error",
                message: "Could not subscribe to MIDI notes on \(name) (\(err.localizedDescription)). Tap Reset Bluetooth MIDI and retry.",
                peripheralId: peripheral.identifier.uuidString
            )
            notifyBleDevicesChanged()
            notifyDevicesChanged()
            return
        }
        emitLog("BLE MIDI notify=\(characteristic.isNotifying) (READY to receive notes!)")
        let actStatus = activateBluetoothDriver()
        reconnectAllSources()
        emitLog("Post-BLE MIDIBluetoothDriverActivateAllConnections status=\(actStatus)")
        emitBleStatus(
            level: "success",
            message: "Connected to \(name) and ready — play any key to test!",
            peripheralId: peripheral.identifier.uuidString
        )
        notifyBleDevicesChanged()
        notifyDevicesChanged()
    }

    public func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        if let err = error {
            emitLog("BLE didUpdateValue ERROR: \(err.localizedDescription)")
            return
        }
        // Never double-deliver notes if Apple CoreMIDI already has an online source active
        if hasOnlineCoreMidiSource() {
            releaseBleFallbackIfCoreMidiOnline()
            return
        }
        guard let data = characteristic.value, !data.isEmpty else { return }

        let bytes = data.map { Int($0) }
        rxBlePacketCount += 1
        if rxBlePacketCount <= 3 {
            let hex = data.map { String(format: "%02X", $0) }.joined(separator: " ")
            emitLog("BLE RX packet #\(rxBlePacketCount): [\(hex)]")
        }

        let timestampMs = ProcessInfo.processInfo.systemUptime * 1000.0
        DispatchQueue.main.async { [weak self] in
            self?.notifyListeners("bleMidiPacket", data: [
                "bytes": bytes,
                "timestampMs": timestampMs
            ])
        }
    }

    // MARK: - Helpers

    private func notifyDevicesChanged() {
        let devices = listSources()
        DispatchQueue.main.async { [weak self] in
            self?.notifyListeners("devicesChanged", data: ["devices": devices])
        }
    }

    private func notifyBleDevicesChanged() {
        let list = listBlePeripherals()
        DispatchQueue.main.async { [weak self] in
            self?.notifyListeners("bleDevicesChanged", data: ["peripherals": list])
        }
    }

    private func emitBleStatus(level: String, message: String, peripheralId: String? = nil) {
        var payload: [String: Any] = [
            "level": level,
            "message": message
        ]
        if let pid = peripheralId {
            payload["peripheralId"] = pid
        }
        DispatchQueue.main.async { [weak self] in
            self?.notifyListeners("bleStatus", data: payload)
        }
    }

    private func emitLog(_ message: String) {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm:ss"
        let line = "[\(formatter.string(from: Date()))] \(message)"
        logLock.lock()
        logs.append(line)
        if logs.count > 80 {
            logs.removeFirst(logs.count - 80)
        }
        logLock.unlock()

        DispatchQueue.main.async { [weak self] in
            self?.notifyListeners("midiLog", data: ["line": line])
        }
    }

    private func snapshotLogs() -> [String] {
        logLock.lock()
        defer { logLock.unlock() }
        return logs
    }

    private func describeCentralState(_ state: CBManagerState?) -> String {
        guard let state = state else { return "uninitialized" }
        switch state {
        case .unknown: return "unknown"
        case .resetting: return "resetting"
        case .unsupported: return "unsupported"
        case .unauthorized: return "unauthorized"
        case .poweredOff: return "poweredOff"
        case .poweredOn: return "poweredOn"
        @unknown default: return "other(\(state.rawValue))"
        }
    }

    private func describePeripheralState(_ state: CBPeripheralState) -> String {
        switch state {
        case .disconnected: return "disconnected"
        case .connecting: return "connecting"
        case .connected: return "connected"
        case .disconnecting: return "disconnecting"
        @unknown default: return "unknown"
        }
    }

    private func describeProperties(_ props: CBCharacteristicProperties) -> String {
        var names: [String] = []
        if props.contains(.read) { names.append("read") }
        if props.contains(.write) { names.append("write") }
        if props.contains(.writeWithoutResponse) { names.append("writeNoResp") }
        if props.contains(.notify) { names.append("notify") }
        if props.contains(.indicate) { names.append("indicate") }
        return names.joined(separator: ",")
    }

    deinit {
        teardownCoreMidi()
    }
}
