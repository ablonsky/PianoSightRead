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
        CAPPluginMethod(name: "clearLogs", returnType: CAPPluginReturnPromise)
    ]

    private static let bleMidiServiceUUID = CBUUID(string: "03B80E5A-EDE8-4B33-A751-6CE34EC4C700")
    private static let bleMidiCharUUID = CBUUID(string: "7772E5DB-3868-4112-A1A9-F2669D106BF3")
    private static let lastBlePeripheralKey = "PianoSightRead.LastBleMidiPeripheralUUID"

    // Standard CoreMIDI state
    private var midiClient = MIDIClientRef()
    private var inputPort = MIDIPortRef()
    private var connectedSources = Set<MIDIEndpointRef>()
    private var isSetup = false

    // CoreBluetooth diagnostic & direct BLE-MIDI fallback state
    private var centralManager: CBCentralManager?
    private var discoveredPeripherals: [UUID: CBPeripheral] = [:]
    private var peripheralRssi: [UUID: Int] = [:]
    private var alreadyConnectedIds = Set<UUID>()
    private var activeBlePeripheral: CBPeripheral?
    private var activeBleChar: CBCharacteristic?
    private var pendingScanAfterPowerOn = false
    private var pendingAutoConnect = false
    private var scanStopWorkItem: DispatchWorkItem?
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

        // If no online CoreMIDI source is present, automatically attempt standard BLE-MIDI reconnect
        let hasOnlineCoreMidi = sources.contains { ($0["offline"] as? Bool) == false }
        if !hasOnlineCoreMidi {
            ensureCentralManager()
            if let cm = centralManager, cm.state == .poweredOn {
                attemptAutoReconnectBle(cm)
            } else {
                pendingAutoConnect = true
            }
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

        let stateStr = describeCentralState(cm.state)
        emitLog("BLE scan requested (state=\(stateStr))")

        if cm.state == .poweredOn {
            startBleScan(cm)
        } else {
            pendingScanAfterPowerOn = true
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

        cm.stopScan()
        activeBlePeripheral = peripheral
        activeBleChar = nil
        rxBlePacketCount = 0
        peripheral.delegate = self

        emitLog("BLE connecting to '\(peripheral.name ?? "Unnamed")' (\(uuid.uuidString))...")
        cm.connect(peripheral, options: nil)
        call.resolve()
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

    private func refreshRetrievedConnectedPeripherals(_ cm: CBCentralManager) {
        let connected = cm.retrieveConnectedPeripherals(withServices: [Self.bleMidiServiceUUID])
        alreadyConnectedIds.removeAll()
        for p in connected {
            discoveredPeripherals[p.identifier] = p
            alreadyConnectedIds.insert(p.identifier)
            emitLog("OS already-connected BLE MIDI peripheral: '\(p.name ?? "Unnamed")' (state=\(describePeripheralState(p.state)))")
        }
    }

    private func startBleScan(_ cm: CBCentralManager) {
        scanStopWorkItem?.cancel()
        refreshRetrievedConnectedPeripherals(cm)

        cm.scanForPeripherals(
            withServices: [Self.bleMidiServiceUUID],
            options: [CBCentralManagerScanOptionAllowDuplicatesKey: false]
        )
        emitLog("Scanning for BLE-MIDI service 03B80E5A-... (10s)...")
        notifyBleDevicesChanged()

        let stopWork = DispatchWorkItem { [weak self, weak cm] in
            cm?.stopScan()
            self?.emitLog("BLE-MIDI scan finished (found \(self?.discoveredPeripherals.count ?? 0) peripheral(s))")
            self?.notifyBleDevicesChanged()
        }
        scanStopWorkItem = stopWork
        DispatchQueue.main.asyncAfter(deadline: .now() + 10.0, execute: stopWork)
    }

    private func listBlePeripherals() -> [[String: Any]] {
        return discoveredPeripherals.values
            .sorted { ($0.name ?? "") < ($1.name ?? "") }
            .map { p in
                [
                    "id": p.identifier.uuidString,
                    "name": p.name ?? "Unnamed BLE MIDI",
                    "rssi": peripheralRssi[p.identifier] ?? 0,
                    "state": describePeripheralState(p.state),
                    "alreadyConnected": alreadyConnectedIds.contains(p.identifier)
                ]
            }
    }

    private func attemptAutoReconnectBle(_ cm: CBCentralManager) {
        guard !hasOnlineCoreMidiSource() else { return }
        guard activeBlePeripheral == nil || activeBlePeripheral?.state != .connected else { return }
        refreshRetrievedConnectedPeripherals(cm)

        var target: CBPeripheral?
        if let savedId = UserDefaults.standard.string(forKey: Self.lastBlePeripheralKey),
           let uuid = UUID(uuidString: savedId) {
            target = discoveredPeripherals[uuid] ?? cm.retrievePeripherals(withIdentifiers: [uuid]).first
        }
        if target == nil, let firstOsConnectedId = alreadyConnectedIds.first {
            target = discoveredPeripherals[firstOsConnectedId]
        }

        guard let peripheral = target else { return }
        discoveredPeripherals[peripheral.identifier] = peripheral
        activeBlePeripheral = peripheral
        activeBleChar = nil
        rxBlePacketCount = 0
        peripheral.delegate = self
        emitLog("Auto-reconnecting to BLE MIDI piano '\(peripheral.name ?? "Piano")'...")
        cm.connect(peripheral, options: nil)
    }

    public func centralManagerDidUpdateState(_ central: CBCentralManager) {
        let stateStr = describeCentralState(central.state)
        emitLog("CBCentralManager state -> \(stateStr)")
        if central.state == .poweredOn {
            refreshRetrievedConnectedPeripherals(central)
            if pendingScanAfterPowerOn {
                pendingScanAfterPowerOn = false
                startBleScan(central)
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
        let isNew = discoveredPeripherals[peripheral.identifier] == nil
        discoveredPeripherals[peripheral.identifier] = peripheral
        peripheralRssi[peripheral.identifier] = RSSI.intValue
        if isNew {
            let advName = advertisementData[CBAdvertisementDataLocalNameKey] as? String
            emitLog("Discovered BLE MIDI: '\(peripheral.name ?? advName ?? "Unnamed")' RSSI=\(RSSI.intValue)")
        }
        notifyBleDevicesChanged()
    }

    public func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        UserDefaults.standard.set(peripheral.identifier.uuidString, forKey: Self.lastBlePeripheralKey)
        emitLog("BLE didConnect '\(peripheral.name ?? "Unnamed")' — discovering services...")
        notifyBleDevicesChanged()
        peripheral.discoverServices([Self.bleMidiServiceUUID])
    }

    public func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        emitLog("BLE didFailToConnect '\(peripheral.name ?? "Unnamed")': \(error?.localizedDescription ?? "unknown error")")
        notifyBleDevicesChanged()
    }

    public func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        let errText = error?.localizedDescription ?? "clean disconnect"
        emitLog("BLE didDisconnect '\(peripheral.name ?? "Unnamed")': \(errText)")
        if activeBlePeripheral?.identifier == peripheral.identifier {
            activeBleChar = nil
        }
        notifyBleDevicesChanged()
        notifyDevicesChanged()
    }

    public func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        if let err = error {
            emitLog("BLE didDiscoverServices error: \(err.localizedDescription)")
            return
        }
        let services = peripheral.services ?? []
        let uuids = services.map { $0.uuid.uuidString }.joined(separator: ", ")
        emitLog("BLE services (\(services.count)): [\(uuids)]")

        guard let midiService = services.first(where: { $0.uuid == Self.bleMidiServiceUUID }) else {
            emitLog("BLE MIDI service 03B80E5A-... not found on peripheral!")
            return
        }
        peripheral.discoverCharacteristics([Self.bleMidiCharUUID], for: midiService)
    }

    public func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        if let err = error {
            emitLog("BLE didDiscoverCharacteristics error: \(err.localizedDescription)")
            return
        }
        let chars = service.characteristics ?? []
        emitLog("BLE MIDI characteristics found: \(chars.count)")
        guard let midiChar = chars.first(where: { $0.uuid == Self.bleMidiCharUUID }) else {
            emitLog("BLE MIDI I/O characteristic 7772E5DB-... missing!")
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
        if let err = error {
            emitLog("BLE setNotifyValue ERROR: \(err.localizedDescription)")
            return
        }
        emitLog("BLE MIDI notify=\(characteristic.isNotifying) (READY to receive notes!)")
        let actStatus = activateBluetoothDriver()
        reconnectAllSources()
        emitLog("Post-BLE MIDIBluetoothDriverActivateAllConnections status=\(actStatus)")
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
