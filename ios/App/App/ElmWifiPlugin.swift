import Foundation
import Capacitor
import Network

@objc(ElmWifiPlugin)
public class ElmWifiPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ElmWifiPlugin"
    public let jsName = "ElmWifi"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "command", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise)
    ]

    private let queue = DispatchQueue(label: "com.pronaluedon.moto.elmwifi", qos: .userInteractive)
    private var connection: NWConnection?
    private var rxBuffer = Data()
    private var isReceiving = false

    private var pendingCommandCall: CAPPluginCall?
    private var pendingCommandTimer: DispatchWorkItem?
    private var pendingConnectCall: CAPPluginCall?
    private var pendingConnectTimer: DispatchWorkItem?

    @objc func connect(_ call: CAPPluginCall) {
        let hostStr = (call.getString("host") ?? "192.168.0.10").trimmingCharacters(in: .whitespacesAndNewlines)
        let portInt = call.getInt("port") ?? 35000

        guard !hostStr.isEmpty else {
            call.resolve(["ok": false, "error": "กรุณากรอก IP ของตัว ELM327 Wi-Fi"])
            return
        }
        guard let port = NWEndpoint.Port(rawValue: UInt16(max(1, min(65535, portInt)))) else {
            call.resolve(["ok": false, "error": "Port ไม่ถูกต้อง: \(portInt)"])
            return
        }

        queue.async { [weak self] in
            guard let self = self else { return }
            self.cleanupConnection(errorMessage: "ยกเลิกการเชื่อมต่อเดิม")

            let host = NWEndpoint.Host(hostStr)
            let tcpOptions = NWProtocolTCP.Options()
            tcpOptions.noDelay = true
            tcpOptions.enableKeepalive = true
            tcpOptions.keepaliveIdle = 10
            let params = NWParameters(tls: nil, tcp: tcpOptions)
            params.allowLocalEndpointReuse = true
            let conn = NWConnection(host: host, port: port, using: params)
            self.connection = conn
            self.pendingConnectCall = call

            let timeoutItem = DispatchWorkItem { [weak self] in
                guard let self = self, let connectCall = self.pendingConnectCall else { return }
                self.pendingConnectCall = nil
                self.pendingConnectTimer = nil
                self.cleanupConnection(errorMessage: nil)
                connectCall.resolve([
                    "ok": false,
                    "error": "เชื่อมต่อ \(hostStr):\(portInt) ไม่สำเร็จ (หมดเวลา) — กรุณาตรวจสอบว่า iPhone ต่อ Wi-Fi ของตัว ELM327 และอนุญาต Local Network แล้ว"
                ])
            }
            self.pendingConnectTimer = timeoutItem
            self.queue.asyncAfter(deadline: .now() + 5.0, execute: timeoutItem)

            conn.stateUpdateHandler = { [weak self] state in
                guard let self = self else { return }
                switch state {
                case .ready:
                    if let connectCall = self.pendingConnectCall {
                        self.pendingConnectTimer?.cancel()
                        self.pendingConnectTimer = nil
                        self.pendingConnectCall = nil
                        self.startReceiveLoop(conn)
                        connectCall.resolve([
                            "ok": true,
                            "message": "เชื่อมต่อ ELM327 Wi-Fi (\(hostStr):\(portInt)) สำเร็จ"
                        ])
                    }
                case .failed(let err):
                    let msg = err.localizedDescription
                    if let connectCall = self.pendingConnectCall {
                        self.pendingConnectTimer?.cancel()
                        self.pendingConnectTimer = nil
                        self.pendingConnectCall = nil
                        self.cleanupConnection(errorMessage: nil)
                        connectCall.resolve([
                            "ok": false,
                            "error": "เชื่อมต่อ \(hostStr):\(portInt) ไม่สำเร็จ: \(msg)"
                        ])
                    } else {
                        self.cleanupConnection(errorMessage: "การเชื่อมต่อหลุด: \(msg)")
                    }
                case .cancelled:
                    break
                default:
                    break
                }
            }

            conn.start(queue: self.queue)
        }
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

            if let oldCall = self.pendingCommandCall {
                self.pendingCommandTimer?.cancel()
                self.pendingCommandTimer = nil
                self.pendingCommandCall = nil
                oldCall.resolve(["ok": false, "error": "ถูกแทนที่ด้วยคำสั่งใหม่"])
            }

            self.rxBuffer.removeAll(keepingCapacity: true)
            self.pendingCommandCall = call

            let timer = DispatchWorkItem { [weak self] in
                guard let self = self, let cmdCall = self.pendingCommandCall else { return }
                let partial = self.cleanResponse(self.rxBuffer)
                self.rxBuffer.removeAll(keepingCapacity: true)
                self.pendingCommandCall = nil
                self.pendingCommandTimer = nil
                if !partial.isEmpty {
                    cmdCall.resolve(["ok": true, "response": partial])
                } else {
                    cmdCall.resolve(["ok": false, "error": "NO RESPONSE (timeout)"])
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

    @objc func disconnect(_ call: CAPPluginCall) {
        queue.async { [weak self] in
            guard let self = self else { return }
            self.cleanupConnection(errorMessage: "ตัดการเชื่อมต่อแล้ว")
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
                    if let cmdCall = self.pendingCommandCall {
                        let cleaned = self.cleanResponse(self.rxBuffer)
                        self.rxBuffer.removeAll(keepingCapacity: true)
                        self.pendingCommandTimer?.cancel()
                        self.pendingCommandTimer = nil
                        self.pendingCommandCall = nil
                        cmdCall.resolve(["ok": true, "response": cleaned])
                    }
                }
            }

            if isComplete || error != nil {
                self.isReceiving = false
                if let err = error {
                    self.cleanupConnection(errorMessage: "การเชื่อมต่อหลุด: \(err.localizedDescription)")
                } else {
                    self.cleanupConnection(errorMessage: "ELM327 ปิดการเชื่อมต่อ")
                }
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

    private func cleanupConnection(errorMessage: String?) {
        pendingConnectTimer?.cancel()
        pendingConnectTimer = nil
        if let connectCall = pendingConnectCall {
            pendingConnectCall = nil
            if let msg = errorMessage {
                connectCall.resolve(["ok": false, "error": msg])
            }
        }

        pendingCommandTimer?.cancel()
        pendingCommandTimer = nil
        if let cmdCall = pendingCommandCall {
            pendingCommandCall = nil
            if let msg = errorMessage {
                cmdCall.resolve(["ok": false, "error": msg])
            }
        }

        rxBuffer.removeAll(keepingCapacity: true)
        isReceiving = false
        if let conn = connection {
            connection = nil
            conn.stateUpdateHandler = nil
            conn.cancel()
        }
    }
}
