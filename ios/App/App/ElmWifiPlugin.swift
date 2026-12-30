import Foundation
import Capacitor
import Network
import UIKit

@objc(ElmWifiPlugin)
public class ElmWifiPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ElmWifiPlugin"
    public let jsName = "ElmWifi"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "autoScan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "command", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "commandBatch", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise)
    ]

    private let queue = DispatchQueue(label: "com.pronaluedon.moto.elmwifi", qos: .userInteractive)
    private var connection: NWConnection?
    private var rxBuffer = Data()
    private var isReceiving = false
    private var connectedHost: String = ""
    private var connectedPort: Int = 35000
    private var keepAwakeEnabled: Bool = true
    private var lastAvgRttMs: Double = 0
    private var intentionalDisconnect: Bool = false

    private var pendingCommandCall: CAPPluginCall?
    private var pendingCommandTimer: DispatchWorkItem?
    private var pendingCommandStartTs: CFAbsoluteTime = 0

    // Native batch polling state (zero JS bridge round-trips between PIDs)
    private struct BatchState {
        let call: CAPPluginCall
        let commands: [String]
        let timeoutSec: Double
        var index: Int
        let batchStartTs: CFAbsoluteTime
        var cmdStartTs: CFAbsoluteTime
        var results: [[String: Any]]
        var rttSumMs: Double
        var rttCount: Int
    }
    private var activeBatch: BatchState?
    private var batchTimer: DispatchWorkItem?

    private static let defaultScanEndpoints: [(String, Int)] = [
        ("192.168.0.10", 35000),
        ("192.168.0.10", 23),
        ("192.168.0.1", 35000),
        ("192.168.4.1", 35000),
        ("192.168.0.11", 35000)
    ]

    private func buildWifiTcpParams(connectTimeoutSec: Int = 3) -> NWParameters {
        let tcpOptions = NWProtocolTCP.Options()
        tcpOptions.noDelay = true
        tcpOptions.enableKeepalive = true
        tcpOptions.keepaliveIdle = 8
        tcpOptions.keepaliveInterval = 3
        tcpOptions.keepaliveCount = 3
        tcpOptions.connectionTimeout = connectTimeoutSec

        let params = NWParameters(tls: nil, tcp: tcpOptions)
        // Pin strictly to Wi-Fi so iOS Wi-Fi Assist / 4G-5G Cellular never hijacks 192.168.x.x traffic
        params.requiredInterfaceType = .wifi
        params.prohibitedInterfaceTypes = [.cellular]
        params.allowLocalEndpointReuse = true
        return params
    }

    private func setScreenKeepAwake(_ enabled: Bool) {
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = enabled
        }
    }

    private func describeNetworkError(_ err: NWError, host: String, port: Int) -> String {
        let desc = err.localizedDescription
        if case .posix(let code) = err {
            switch code {
            case .EPERM, .EACCES:
                return "iOS บล็อกสิทธิ์เครือข่ายท้องถิ่น — ไปที่ การตั้งค่า iPhone > ProNaluedon Moto > เปิด 'เครือข่ายท้องถิ่น (Local Network)' แล้วลองใหม่"
            case .ENETDOWN, .ENETUNREACH, .EHOSTUNREACH:
                return "iPhone ยังไม่ได้เชื่อมต่อ Wi-Fi ของตัว ELM327 (เช่น WIFI_OBDII) กรุณาต่อ Wi-Fi แล้วลองใหม่"
            case .ECONNREFUSED:
                return "ปลายทาง \(host):\(port) ปฏิเสธการเชื่อมต่อ (พอร์ตอาจไม่ใช่ \(port) ลองสแกน IP อัตโนมัติ)"
            case .ETIMEDOUT:
                return "หมดเวลาเชื่อมต่อ \(host):\(port) — ตรวจว่าต่อ Wi-Fi ELM327 และบิดกุญแจ ON แล้ว"
            default:
                break
            }
        }
        if desc.lowercased().contains("policy") || desc.lowercased().contains("local network") || desc.lowercased().contains("denied") {
            return "iOS บล็อกสิทธิ์ Local Network — เปิดสิทธิ์ 'เครือข่ายท้องถิ่น' ในการตั้งค่า iPhone ของแอป ProNaluedon Moto"
        }
        return "เชื่อมต่อ \(host):\(port) ไม่สำเร็จ: \(desc)"
    }

    private func buildCandidateList(primaryHost: String, primaryPort: Int, autoScan: Bool) -> [(String, Int)] {
        var list: [(String, Int)] = [(primaryHost, primaryPort)]
        if autoScan {
            for ep in ElmWifiPlugin.defaultScanEndpoints {
                if !list.contains(where: { $0.0 == ep.0 && $0.1 == ep.1 }) {
                    list.append(ep)
                }
            }
        }
        return list
    }

    @objc func connect(_ call: CAPPluginCall) {
        let hostStr = (call.getString("host") ?? "192.168.0.10").trimmingCharacters(in: .whitespacesAndNewlines)
        let portInt = call.getInt("port") ?? 35000
        let autoScan = call.getBool("autoScan") ?? true
        let keepAwake = call.getBool("keepAwake") ?? true

        guard !hostStr.isEmpty else {
            call.resolve(["ok": false, "error": "กรุณากรอก IP ของตัว ELM327 Wi-Fi"])
            return
        }

        let candidates = buildCandidateList(primaryHost: hostStr, primaryPort: portInt, autoScan: autoScan)

        queue.async { [weak self] in
            guard let self = self else { return }
            self.intentionalDisconnect = true
            self.cleanupConnection(errorMessage: "ยกเลิกการเชื่อมต่อเดิม", notifyDrop: false)
            self.intentionalDisconnect = false
            self.keepAwakeEnabled = keepAwake
            self.tryConnectCandidate(candidates: candidates, idx: 0, call: call, lastError: nil)
        }
    }

    private func tryConnectCandidate(candidates: [(String, Int)], idx: Int, call: CAPPluginCall, lastError: String?) {
        guard idx < candidates.count else {
            let finalErr = lastError ?? "ไม่พบตัวเสียบ ELM327 Wi-Fi ในวงเครือข่าย — กรุณาตรวจว่า iPhone ต่อ Wi-Fi ของ ELM327 และอนุญาต Local Network แล้ว"
            call.resolve(["ok": false, "error": finalErr])
            return
        }

        let (hostStr, portInt) = candidates[idx]
        guard let port = NWEndpoint.Port(rawValue: UInt16(max(1, min(65535, portInt)))) else {
            tryConnectCandidate(candidates: candidates, idx: idx + 1, call: call, lastError: "Port ไม่ถูกต้อง: \(portInt)")
            return
        }

        let timeoutSec: Double = (idx == 0) ? 2.8 : 1.5
        let params = buildWifiTcpParams(connectTimeoutSec: idx == 0 ? 3 : 2)
        let conn = NWConnection(host: NWEndpoint.Host(hostStr), port: port, using: params)
        let startTs = CFAbsoluteTimeGetCurrent()
        var settled = false

        let timer = DispatchWorkItem { [weak self] in
            guard let self = self, !settled else { return }
            settled = true
            conn.stateUpdateHandler = nil
            conn.cancel()
            let errMsg = "หมดเวลาเชื่อมต่อ \(hostStr):\(portInt)"
            self.tryConnectCandidate(candidates: candidates, idx: idx + 1, call: call, lastError: errMsg)
        }
        queue.asyncAfter(deadline: .now() + timeoutSec, execute: timer)

        conn.stateUpdateHandler = { [weak self] state in
            guard let self = self else { return }
            switch state {
            case .ready:
                guard !settled else { return }
                settled = true
                timer.cancel()
                let connectMs = max(1, Int(round((CFAbsoluteTimeGetCurrent() - startTs) * 1000.0)))
                self.connection = conn
                self.connectedHost = hostStr
                self.connectedPort = portInt
                self.lastAvgRttMs = Double(connectMs)
                if self.keepAwakeEnabled {
                    self.setScreenKeepAwake(true)
                }
                self.installLiveStateHandler(conn)
                self.startReceiveLoop(conn)
                call.resolve([
                    "ok": true,
                    "host": hostStr,
                    "port": portInt,
                    "rttMs": connectMs,
                    "autoScanned": idx > 0,
                    "message": idx > 0
                        ? "สแกนพบและเชื่อมต่อ ELM327 Wi-Fi (\(hostStr):\(portInt)) สำเร็จ (\(connectMs) ms)"
                        : "เชื่อมต่อ ELM327 Wi-Fi (\(hostStr):\(portInt)) สำเร็จ (\(connectMs) ms)"
                ])
            case .waiting(let err):
                // Immediate abort on Local Network permission block or Wi-Fi completely offline
                if !settled {
                    let msg = self.describeNetworkError(err, host: hostStr, port: portInt)
                    if case .posix(let code) = err, (code == .EPERM || code == .EACCES || code == .ENETDOWN || code == .ENETUNREACH) {
                        settled = true
                        timer.cancel()
                        conn.stateUpdateHandler = nil
                        conn.cancel()
                        call.resolve(["ok": false, "error": msg])
                    }
                }
            case .failed(let err):
                guard !settled else { return }
                settled = true
                timer.cancel()
                conn.stateUpdateHandler = nil
                conn.cancel()
                let msg = self.describeNetworkError(err, host: hostStr, port: portInt)
                self.tryConnectCandidate(candidates: candidates, idx: idx + 1, call: call, lastError: msg)
            case .cancelled:
                break
            default:
                break
            }
        }

        conn.start(queue: queue)
    }

    private func installLiveStateHandler(_ conn: NWConnection) {
        conn.stateUpdateHandler = { [weak self] state in
            guard let self = self, self.connection === conn else { return }
            switch state {
            case .failed(let err):
                let msg = self.describeNetworkError(err, host: self.connectedHost, port: self.connectedPort)
                self.cleanupConnection(errorMessage: "การเชื่อมต่อ Wi-Fi หลุด: \(msg)", notifyDrop: !self.intentionalDisconnect)
            case .cancelled:
                break
            default:
                break
            }
        }
    }

    @objc func autoScan(_ call: CAPPluginCall) {
        let hostStr = (call.getString("host") ?? "192.168.0.10").trimmingCharacters(in: .whitespacesAndNewlines)
        let portInt = call.getInt("port") ?? 35000
        let candidates = buildCandidateList(primaryHost: hostStr.isEmpty ? "192.168.0.10" : hostStr, primaryPort: portInt, autoScan: true)

        queue.async { [weak self] in
            guard let self = self else { return }
            self.probeNextEndpoint(candidates: candidates, idx: 0, call: call, lastError: nil)
        }
    }

    private func probeNextEndpoint(candidates: [(String, Int)], idx: Int, call: CAPPluginCall, lastError: String?) {
        guard idx < candidates.count else {
            call.resolve([
                "ok": false,
                "error": lastError ?? "ไม่พบตัวเสียบ ELM327 Wi-Fi (ลองครบทุก IP มาตรฐานแล้ว) — ตรวจว่าต่อ Wi-Fi ของตัว ELM327 แล้ว"
            ])
            return
        }
        let (hostStr, portInt) = candidates[idx]
        guard let port = NWEndpoint.Port(rawValue: UInt16(max(1, min(65535, portInt)))) else {
            probeNextEndpoint(candidates: candidates, idx: idx + 1, call: call, lastError: lastError)
            return
        }

        let params = buildWifiTcpParams(connectTimeoutSec: 2)
        let probeConn = NWConnection(host: NWEndpoint.Host(hostStr), port: port, using: params)
        let startTs = CFAbsoluteTimeGetCurrent()
        var done = false

        let timer = DispatchWorkItem { [weak self] in
            guard let self = self, !done else { return }
            done = true
            probeConn.stateUpdateHandler = nil
            probeConn.cancel()
            self.probeNextEndpoint(candidates: candidates, idx: idx + 1, call: call, lastError: "ไม่พบที่ \(hostStr):\(portInt)")
        }
        queue.asyncAfter(deadline: .now() + 1.5, execute: timer)

        probeConn.stateUpdateHandler = { [weak self] state in
            guard let self = self, !done else { return }
            switch state {
            case .ready:
                done = true
                timer.cancel()
                let rttMs = max(1, Int(round((CFAbsoluteTimeGetCurrent() - startTs) * 1000.0)))
                probeConn.stateUpdateHandler = nil
                probeConn.cancel()
                call.resolve([
                    "ok": true,
                    "host": hostStr,
                    "port": portInt,
                    "rttMs": rttMs,
                    "message": "พบตัวเสียบ ELM327 Wi-Fi ที่ \(hostStr):\(portInt) (\(rttMs) ms)"
                ])
            case .waiting(let err):
                if case .posix(let code) = err, (code == .EPERM || code == .EACCES || code == .ENETDOWN || code == .ENETUNREACH) {
                    done = true
                    timer.cancel()
                    probeConn.stateUpdateHandler = nil
                    probeConn.cancel()
                    call.resolve(["ok": false, "error": self.describeNetworkError(err, host: hostStr, port: portInt)])
                }
            case .failed(let err):
                done = true
                timer.cancel()
                probeConn.stateUpdateHandler = nil
                probeConn.cancel()
                let msg = self.describeNetworkError(err, host: hostStr, port: portInt)
                self.probeNextEndpoint(candidates: candidates, idx: idx + 1, call: call, lastError: msg)
            default:
                break
            }
        }
        probeConn.start(queue: queue)
    }

    @objc func command(_ call: CAPPluginCall) {
        let rawCmd = (call.getString("cmd") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !rawCmd.isEmpty else {
            call.resolve(["ok": false, "error": "คำสั่งว่างเปล่า"])
            return
        }
        let defaultMs = rawCmd.uppercased() == "ATZ" ? 2200 : 1200
        let reqTimeoutMs = call.getInt("timeoutMs") ?? defaultMs
        let timeoutSec = Double(max(120, min(6000, reqTimeoutMs))) / 1000.0

        queue.async { [weak self] in
            guard let self = self else { return }
            guard let conn = self.connection, conn.state == .ready else {
                call.resolve(["ok": false, "error": "ยังไม่ได้เชื่อมต่อ ELM327 Wi-Fi"])
                return
            }

            self.cancelActiveBatch(errorMessage: "ถูกแทนที่ด้วยคำสั่งเดี่ยว")
            if let oldCall = self.pendingCommandCall {
                self.pendingCommandTimer?.cancel()
                self.pendingCommandTimer = nil
                self.pendingCommandCall = nil
                oldCall.resolve(["ok": false, "error": "ถูกแทนที่ด้วยคำสั่งใหม่"])
            }

            self.rxBuffer.removeAll(keepingCapacity: true)
            self.pendingCommandCall = call
            self.pendingCommandStartTs = CFAbsoluteTimeGetCurrent()

            let timer = DispatchWorkItem { [weak self] in
                guard let self = self, let cmdCall = self.pendingCommandCall else { return }
                let partial = self.cleanResponse(self.rxBuffer)
                let rttMs = max(1, Int(round((CFAbsoluteTimeGetCurrent() - self.pendingCommandStartTs) * 1000.0)))
                self.rxBuffer.removeAll(keepingCapacity: true)
                self.pendingCommandCall = nil
                self.pendingCommandTimer = nil
                if !partial.isEmpty {
                    cmdCall.resolve(["ok": true, "response": partial, "rttMs": rttMs])
                } else {
                    cmdCall.resolve(["ok": false, "error": "NO RESPONSE (timeout)", "rttMs": rttMs])
                }
            }
            self.pendingCommandTimer = timer
            self.queue.asyncAfter(deadline: .now() + timeoutSec, execute: timer)

            let payload = (rawCmd + "\r").data(using: .ascii) ?? Data()
            conn.send(content: payload, completion: .contentProcessed { [weak self] error in
                guard let self = self else { return }
                if let error = error, let cmdCall = self.pendingCommandCall {
                    self.pendingCommandTimer?.cancel()
                    self.pendingCommandTimer = nil
                    self.pendingCommandCall = nil
                    cmdCall.resolve(["ok": false, "error": error.localizedDescription])
                }
            })
        }
    }

    @objc func commandBatch(_ call: CAPPluginCall) {
        let rawList = call.getArray("commands", String.self) ?? []
        let commands = rawList
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard !commands.isEmpty else {
            call.resolve(["ok": true, "results": [], "totalMs": 0, "avgRttMs": 0])
            return
        }
        let reqTimeoutMs = call.getInt("timeoutMs") ?? 450
        let timeoutSec = Double(max(120, min(4000, reqTimeoutMs))) / 1000.0

        queue.async { [weak self] in
            guard let self = self else { return }
            guard let conn = self.connection, conn.state == .ready else {
                call.resolve(["ok": false, "error": "ยังไม่ได้เชื่อมต่อ ELM327 Wi-Fi"])
                return
            }

            if let oldCall = self.pendingCommandCall {
                self.pendingCommandTimer?.cancel()
                self.pendingCommandTimer = nil
                self.pendingCommandCall = nil
                oldCall.resolve(["ok": false, "error": "ถูกแทนที่ด้วยคำสั่ง Batch"])
            }
            self.cancelActiveBatch(errorMessage: "ถูกแทนที่ด้วยคำสั่ง Batch ใหม่")

            let now = CFAbsoluteTimeGetCurrent()
            self.activeBatch = BatchState(
                call: call,
                commands: commands,
                timeoutSec: timeoutSec,
                index: 0,
                batchStartTs: now,
                cmdStartTs: now,
                results: [],
                rttSumMs: 0,
                rttCount: 0
            )
            self.sendNextBatchCommand(conn)
        }
    }

    private func sendNextBatchCommand(_ conn: NWConnection) {
        guard var batch = activeBatch else { return }
        if batch.index >= batch.commands.count {
            finishActiveBatch()
            return
        }

        let cmd = batch.commands[batch.index]
        batch.cmdStartTs = CFAbsoluteTimeGetCurrent()
        activeBatch = batch

        rxBuffer.removeAll(keepingCapacity: true)
        batchTimer?.cancel()
        let timer = DispatchWorkItem { [weak self] in
            guard let self = self, var cur = self.activeBatch else { return }
            let curCmd = cur.commands[cur.index]
            let partial = self.cleanResponse(self.rxBuffer)
            let rttMs = max(1, Int(round((CFAbsoluteTimeGetCurrent() - cur.cmdStartTs) * 1000.0)))
            self.rxBuffer.removeAll(keepingCapacity: true)
            if !partial.isEmpty {
                cur.results.append(["cmd": curCmd, "ok": true, "response": partial, "rttMs": rttMs])
                cur.rttSumMs += Double(rttMs)
                cur.rttCount += 1
            } else {
                cur.results.append(["cmd": curCmd, "ok": false, "error": "NO RESPONSE (timeout)", "rttMs": rttMs])
            }
            cur.index += 1
            self.activeBatch = cur
            if let liveConn = self.connection, liveConn.state == .ready {
                self.sendNextBatchCommand(liveConn)
            } else {
                self.finishActiveBatch()
            }
        }
        batchTimer = timer
        queue.asyncAfter(deadline: .now() + batch.timeoutSec, execute: timer)

        let payload = (cmd + "\r").data(using: .ascii) ?? Data()
        conn.send(content: payload, completion: .contentProcessed { [weak self] error in
            guard let self = self, let error = error else { return }
            self.batchTimer?.cancel()
            self.batchTimer = nil
            self.cancelActiveBatch(errorMessage: error.localizedDescription)
        })
    }

    private func finishActiveBatch() {
        batchTimer?.cancel()
        batchTimer = nil
        guard let batch = activeBatch else { return }
        activeBatch = nil
        let totalMs = max(1, Int(round((CFAbsoluteTimeGetCurrent() - batch.batchStartTs) * 1000.0)))
        let avgRtt = batch.rttCount > 0 ? round((batch.rttSumMs / Double(batch.rttCount)) * 10.0) / 10.0 : 0
        if avgRtt > 0 {
            lastAvgRttMs = avgRtt
        }
        batch.call.resolve([
            "ok": true,
            "results": batch.results,
            "totalMs": totalMs,
            "avgRttMs": avgRtt
        ])
    }

    private func cancelActiveBatch(errorMessage: String?) {
        batchTimer?.cancel()
        batchTimer = nil
        if let batch = activeBatch {
            activeBatch = nil
            if let msg = errorMessage {
                batch.call.resolve(["ok": false, "error": msg, "results": batch.results])
            }
        }
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let isReady = (self.connection?.state == .ready)
            call.resolve([
                "connected": isReady,
                "host": self.connectedHost,
                "port": self.connectedPort,
                "avgRttMs": self.lastAvgRttMs,
                "keepAwake": self.keepAwakeEnabled
            ])
        }
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        queue.async { [weak self] in
            guard let self = self else { return }
            self.intentionalDisconnect = true
            self.cleanupConnection(errorMessage: "ตัดการเชื่อมต่อแล้ว", notifyDrop: false)
            call.resolve(["ok": true])
        }
    }

    private func startReceiveLoop(_ conn: NWConnection) {
        guard !isReceiving else { return }
        isReceiving = true
        receiveNext(conn)
    }

    private func receiveNext(_ conn: NWConnection) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 2048) { [weak self] data, _, isComplete, error in
            guard let self = self else { return }
            if let data = data, !data.isEmpty {
                self.rxBuffer.append(data)
                if let text = String(data: self.rxBuffer, encoding: .utf8) ?? String(data: self.rxBuffer, encoding: .isoLatin1),
                   text.contains(">") {
                    if var batch = self.activeBatch {
                        let curCmd = batch.commands[batch.index]
                        let cleaned = self.cleanResponse(self.rxBuffer)
                        let rttMs = max(1, Int(round((CFAbsoluteTimeGetCurrent() - batch.cmdStartTs) * 1000.0)))
                        self.rxBuffer.removeAll(keepingCapacity: true)
                        self.batchTimer?.cancel()
                        self.batchTimer = nil
                        batch.results.append(["cmd": curCmd, "ok": true, "response": cleaned, "rttMs": rttMs])
                        batch.rttSumMs += Double(rttMs)
                        batch.rttCount += 1
                        batch.index += 1
                        self.activeBatch = batch
                        self.sendNextBatchCommand(conn)
                    } else if let cmdCall = self.pendingCommandCall {
                        let cleaned = self.cleanResponse(self.rxBuffer)
                        let rttMs = max(1, Int(round((CFAbsoluteTimeGetCurrent() - self.pendingCommandStartTs) * 1000.0)))
                        self.lastAvgRttMs = Double(rttMs)
                        self.rxBuffer.removeAll(keepingCapacity: true)
                        self.pendingCommandTimer?.cancel()
                        self.pendingCommandTimer = nil
                        self.pendingCommandCall = nil
                        cmdCall.resolve(["ok": true, "response": cleaned, "rttMs": rttMs])
                    }
                }
            }

            if isComplete || error != nil {
                self.isReceiving = false
                let msg = error != nil
                    ? "การเชื่อมต่อหลุด: \(error!.localizedDescription)"
                    : "ELM327 ปิดการเชื่อมต่อ"
                self.cleanupConnection(errorMessage: msg, notifyDrop: !self.intentionalDisconnect)
                return
            }

            if self.connection === conn {
                self.receiveNext(conn)
            } else {
                self.isReceiving = false
            }
        }
    }

    private func cleanResponse(_ data: Data) -> String {
        let raw = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1) ?? ""
        return raw
            .replacingOccurrences(of: ">", with: "")
            .replacingOccurrences(of: "\r", with: "\n")
            .split(separator: "\n", omittingEmptySubsequences: true)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: "\n")
    }

    private func cleanupConnection(errorMessage: String?, notifyDrop: Bool) {
        pendingCommandTimer?.cancel()
        pendingCommandTimer = nil
        if let cmdCall = pendingCommandCall {
            pendingCommandCall = nil
            if let msg = errorMessage {
                cmdCall.resolve(["ok": false, "error": msg])
            }
        }
        cancelActiveBatch(errorMessage: errorMessage)

        rxBuffer.removeAll(keepingCapacity: true)
        isReceiving = false
        let hadConn = (connection != nil)
        if let conn = connection {
            connection = nil
            conn.stateUpdateHandler = nil
            conn.cancel()
        }
        setScreenKeepAwake(false)
        if notifyDrop && hadConn {
            notifyListeners("wifiDisconnected", data: [
                "reason": errorMessage ?? "การเชื่อมต่อ Wi-Fi หลุด",
                "host": connectedHost,
                "port": connectedPort
            ])
        }
    }
}
