import UIKit
import WebKit
import Capacitor
import Photos
import AVFoundation

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        DispatchQueue.main.async { [weak self] in
            if let bridgeVC = self?.window?.rootViewController as? CAPBridgeViewController {
                MoriBridgeManager.shared.attach(to: bridgeVC)
            }
        }
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {}
    func applicationDidEnterBackground(_ application: UIApplication) {}
    func applicationWillEnterForeground(_ application: UIApplication) {}
    func applicationDidBecomeActive(_ application: UIApplication) {}
    func applicationWillTerminate(_ application: UIApplication) {}

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }
}

// MARK: - Mori Native Bridge Manager
final class MoriBridgeManager: NSObject, WKScriptMessageHandler {
    static let shared = MoriBridgeManager()
    private weak var bridgeViewController: CAPBridgeViewController?
    private var hasAttached = false
    private var activeParallelJobs: [String: MoriParallelDownloadJob] = [:]
    private var activeHlsJobs: [String: MoriHlsDownloadJob] = [:]
    private let parallelJobsLock = NSLock()

    func attach(to vc: CAPBridgeViewController) {
        self.bridgeViewController = vc
        _ = vc.view
        guard let webView = vc.webView else { return }
        guard !hasAttached else { return }
        hasAttached = true

        webView.configuration.userContentController.add(self, name: "moriNativeBridge")

        let bridgeScript = """
        (function() {
            window.MoriMainBridge = window.MoriMainBridge || {};
            window.__moriParallelCallbacks = window.__moriParallelCallbacks || {};
            window.__moriResolveParallel = function(id, payload) {
                var cb = window.__moriParallelCallbacks[id];
                if (cb) {
                    delete window.__moriParallelCallbacks[id];
                    cb(payload);
                }
            };
            window.__moriParallelProgress = function(url, bytes, total) {
                window.dispatchEvent(new CustomEvent('mori_parallel_progress', {
                    detail: { url: url, bytes: bytes, contentLength: total }
                }));
            };
            window.MoriMainBridge.openSnifferBrowser = function(url) {
                if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.moriNativeBridge) {
                    window.webkit.messageHandlers.moriNativeBridge.postMessage({ action: 'openSnifferBrowser', url: String(url || '') });
                }
            };
            window.MoriMainBridge.saveToCameraRoll = function(path) {
                if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.moriNativeBridge) {
                    window.webkit.messageHandlers.moriNativeBridge.postMessage({ action: 'saveToCameraRoll', path: String(path || '') });
                }
            };
            window.MoriMainBridge.scanMediaFile = function(path) {
                var enabled = localStorage.getItem('mori_save_to_photos') !== 'false';
                if (enabled && window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.moriNativeBridge) {
                    window.webkit.messageHandlers.moriNativeBridge.postMessage({ action: 'saveToCameraRoll', path: String(path || '') });
                }
            };
            window.MoriMainBridge.downloadFileParallel = function(opts) {
                return new Promise(function(resolve) {
                    if (!opts || !opts.url || !window.webkit || !window.webkit.messageHandlers || !window.webkit.messageHandlers.moriNativeBridge) {
                        resolve({ fallback: true });
                        return;
                    }
                    var reqId = 'pdl_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
                    window.__moriParallelCallbacks[reqId] = resolve;
                    window.webkit.messageHandlers.moriNativeBridge.postMessage({
                        action: 'downloadFileParallel',
                        requestId: reqId,
                        url: String(opts.url || ''),
                        path: String(opts.path || ''),
                        directory: String(opts.directory || 'DOCUMENTS'),
                        headers: opts.headers || {},
                        connections: Number(opts.connections || 4)
                    });
                });
            };
            window.MoriMainBridge.cancelParallelDownload = function(url) {
                if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.moriNativeBridge) {
                    window.webkit.messageHandlers.moriNativeBridge.postMessage({ action: 'cancelParallelDownload', url: String(url || '') });
                }
            };
            window.MoriMainBridge.downloadHlsToMp4 = function(opts) {
                return new Promise(function(resolve) {
                    if (!opts || !opts.url || !window.webkit || !window.webkit.messageHandlers || !window.webkit.messageHandlers.moriNativeBridge) {
                        resolve({ success: false, error: 'Native bridge unavailable' });
                        return;
                    }
                    var reqId = 'hls_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
                    window.__moriParallelCallbacks[reqId] = resolve;
                    window.webkit.messageHandlers.moriNativeBridge.postMessage({
                        action: 'downloadHlsToMp4',
                        requestId: reqId,
                        url: String(opts.url || ''),
                        path: String(opts.path || ''),
                        directory: String(opts.directory || 'DOCUMENTS'),
                        headers: opts.headers || {}
                    });
                });
            };
            window.MoriMainBridge.cancelHlsDownload = function(url) {
                if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.moriNativeBridge) {
                    window.webkit.messageHandlers.moriNativeBridge.postMessage({ action: 'cancelHlsDownload', url: String(url || '') });
                }
            };
        })();
        """
        let userScript = WKUserScript(source: bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: false)
        webView.configuration.userContentController.addUserScript(userScript)
        webView.evaluateJavaScript(bridgeScript, completionHandler: nil)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "moriNativeBridge",
              let dict = message.body as? [String: Any],
              let action = dict["action"] as? String else { return }

        if action == "openSnifferBrowser", let url = dict["url"] as? String {
            openSnifferBrowser(initialUrl: url)
        } else if action == "saveToCameraRoll", let path = dict["path"] as? String {
            saveToCameraRoll(rawPath: path)
        } else if action == "downloadFileParallel",
                  let requestId = dict["requestId"] as? String,
                  let urlString = dict["url"] as? String,
                  let relPath = dict["path"] as? String {
            let directory = (dict["directory"] as? String) ?? "DOCUMENTS"
            let rawHeaders = (dict["headers"] as? [String: Any]) ?? [:]
            var headers: [String: String] = [:]
            for (k, v) in rawHeaders {
                headers[k] = String(describing: v)
            }
            let connections = (dict["connections"] as? Int) ?? 4
            startParallelDownload(
                requestId: requestId,
                urlString: urlString,
                relPath: relPath,
                directory: directory,
                headers: headers,
                connections: connections
            )
        } else if action == "cancelParallelDownload", let urlString = dict["url"] as? String {
            cancelParallelDownload(urlString: urlString)
        } else if action == "downloadHlsToMp4",
                  let requestId = dict["requestId"] as? String,
                  let urlString = dict["url"] as? String,
                  let relPath = dict["path"] as? String {
            let directory = (dict["directory"] as? String) ?? "DOCUMENTS"
            let rawHeaders = (dict["headers"] as? [String: Any]) ?? [:]
            var headers: [String: String] = [:]
            for (k, v) in rawHeaders {
                headers[k] = String(describing: v)
            }
            startHlsDownload(
                requestId: requestId,
                urlString: urlString,
                relPath: relPath,
                directory: directory,
                headers: headers
            )
        } else if action == "cancelHlsDownload", let urlString = dict["url"] as? String {
            cancelHlsDownload(urlString: urlString)
        }
    }

    private func saveToCameraRoll(rawPath: String) {
        guard let fileUrl = resolveFileURL(from: rawPath) else {
            print("[MoriBridge] saveToCameraRoll: file not found for path: \(rawPath)")
            return
        }

        let ext = fileUrl.pathExtension.lowercased()
        let isVideo = ["mp4", "mov", "m4v", "3gp"].contains(ext)
        let isPhoto = ["jpg", "jpeg", "png", "webp", "gif", "heic", "bmp"].contains(ext)

        guard isVideo || isPhoto else {
            print("[MoriBridge] saveToCameraRoll: skipping unsupported media extension: .\(ext)")
            return
        }

        func executeSave() {
            PHPhotoLibrary.shared().performChanges({
                let request = PHAssetCreationRequest.forAsset()
                let options = PHAssetResourceCreationOptions()
                options.originalFilename = fileUrl.lastPathComponent
                options.shouldMoveFile = false
                request.addResource(with: isVideo ? .video : .photo, fileURL: fileUrl, options: options)
            }) { success, error in
                if success {
                    print("[MoriBridge] Successfully saved \(fileUrl.lastPathComponent) to Camera Roll.")
                } else if let error = error {
                    print("[MoriBridge] Failed to save to Camera Roll: \(error.localizedDescription)")
                }
            }
        }

        if #available(iOS 14, *) {
            PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
                if status == .authorized || status == .limited {
                    executeSave()
                } else {
                    print("[MoriBridge] Photo library authorization denied/restricted: \(status.rawValue)")
                }
            }
        } else {
            PHPhotoLibrary.requestAuthorization { status in
                if status == .authorized {
                    executeSave()
                } else {
                    print("[MoriBridge] Photo library authorization denied: \(status.rawValue)")
                }
            }
        }
    }

    private func resolveFileURL(from rawPath: String) -> URL? {
        let trimmed = rawPath.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return nil }

        let fileManager = FileManager.default

        // 1. Direct file:// URL handling
        if trimmed.lowercased().hasPrefix("file://") {
            if let url = URL(string: trimmed), fileManager.fileExists(atPath: url.path) {
                return url
            }
            let stripped = trimmed.replacingOccurrences(of: "file://", with: "")
            let decoded = stripped.removingPercentEncoding ?? stripped
            if fileManager.fileExists(atPath: decoded) {
                return URL(fileURLWithPath: decoded)
            }
            if fileManager.fileExists(atPath: stripped) {
                return URL(fileURLWithPath: stripped)
            }
        }

        // 2. Direct absolute path handling
        let decoded = trimmed.removingPercentEncoding ?? trimmed
        if fileManager.fileExists(atPath: decoded) {
            return URL(fileURLWithPath: decoded)
        }
        if fileManager.fileExists(atPath: trimmed) {
            return URL(fileURLWithPath: trimmed)
        }

        // 3. Sandbox standard directories fallback
        let searchDirs: [FileManager.SearchPathDirectory] = [
            .documentDirectory,
            .cachesDirectory,
            .applicationSupportDirectory
        ]

        let cleanRel = decoded.replacingOccurrences(of: "^/+", with: "", options: .regularExpression)
        for dirType in searchDirs {
            if let baseDir = fileManager.urls(for: dirType, in: .userDomainMask).first {
                let cand1 = baseDir.appendingPathComponent(cleanRel)
                if fileManager.fileExists(atPath: cand1.path) {
                    return cand1
                }
                let strippedPrefix = cleanRel.replacingOccurrences(of: "^(?i)(documents|download)/+", with: "", options: .regularExpression)
                let cand2 = baseDir.appendingPathComponent("Download").appendingPathComponent(strippedPrefix)
                if fileManager.fileExists(atPath: cand2.path) {
                    return cand2
                }
                let cand3 = baseDir.appendingPathComponent(strippedPrefix)
                if fileManager.fileExists(atPath: cand3.path) {
                    return cand3
                }
            }
        }

        return nil
    }

    private func openSnifferBrowser(initialUrl: String) {
        guard let rootVC = bridgeViewController else { return }
        let snifferVC = MoriSnifferViewController(initialUrl: initialUrl) { [weak self] resultJson in
            let js = "if (window.__moriLiveSnifferCallback) { window.__moriLiveSnifferCallback(\(resultJson)); }"
            self?.bridgeViewController?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
        snifferVC.modalPresentationStyle = .fullScreen
        rootVC.present(snifferVC, animated: true, completion: nil)
    }

    private func resolveDestinationURL(relPath: String, directory: String) -> URL? {
        let fm = FileManager.default
        let searchDir: FileManager.SearchPathDirectory =
            directory.uppercased() == "CACHE" ? .cachesDirectory : .documentDirectory
        guard let baseDir = fm.urls(for: searchDir, in: .userDomainMask).first else {
            return nil
        }
        let cleanRel = relPath
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "^/+", with: "", options: .regularExpression)
        if cleanRel.isEmpty { return nil }
        let dest = baseDir.appendingPathComponent(cleanRel)
        let parent = dest.deletingLastPathComponent()
        try? fm.createDirectory(at: parent, withIntermediateDirectories: true, attributes: nil)
        return dest
    }

    private func resolveParallelJS(requestId: String, payload: [String: Any]) {
        guard let idData = try? JSONSerialization.data(withJSONObject: [requestId], options: []),
              let idArrStr = String(data: idData, encoding: .utf8),
              let payloadData = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let payloadStr = String(data: payloadData, encoding: .utf8) else { return }
        let js = "if (window.__moriResolveParallel) { window.__moriResolveParallel((\(idArrStr))[0], \(payloadStr)); }"
        DispatchQueue.main.async { [weak self] in
            self?.bridgeViewController?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func emitParallelProgressJS(urlString: String, bytes: Int64, total: Int64) {
        guard let urlData = try? JSONSerialization.data(withJSONObject: [urlString], options: []),
              let urlArrStr = String(data: urlData, encoding: .utf8) else { return }
        let js = "if (window.__moriParallelProgress) { window.__moriParallelProgress((\(urlArrStr))[0], \(bytes), \(total)); }"
        DispatchQueue.main.async { [weak self] in
            self?.bridgeViewController?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func startParallelDownload(
        requestId: String,
        urlString: String,
        relPath: String,
        directory: String,
        headers: [String: String],
        connections: Int
    ) {
        guard let url = URL(string: urlString),
              let destURL = resolveDestinationURL(relPath: relPath, directory: directory) else {
            resolveParallelJS(requestId: requestId, payload: ["fallback": true])
            return
        }

        let job = MoriParallelDownloadJob(
            requestId: requestId,
            url: url,
            destURL: destURL,
            headers: headers,
            connections: min(max(connections, 2), 4),
            onProgress: { [weak self] bytes, total in
                self?.emitParallelProgressJS(urlString: urlString, bytes: bytes, total: total)
            },
            onFinish: { [weak self] payload in
                self?.parallelJobsLock.lock()
                self?.activeParallelJobs.removeValue(forKey: requestId)
                self?.parallelJobsLock.unlock()
                self?.resolveParallelJS(requestId: requestId, payload: payload)
            }
        )

        parallelJobsLock.lock()
        activeParallelJobs[requestId] = job
        parallelJobsLock.unlock()

        job.start()
    }

    private func cancelParallelDownload(urlString: String) {
        parallelJobsLock.lock()
        let matchingJobs = activeParallelJobs.values.filter { $0.url.absoluteString == urlString }
        parallelJobsLock.unlock()
        for job in matchingJobs {
            job.cancel()
        }
    }

    private func startHlsDownload(
        requestId: String,
        urlString: String,
        relPath: String,
        directory: String,
        headers: [String: String]
    ) {
        guard let url = URL(string: urlString),
              let destURL = resolveDestinationURL(relPath: relPath, directory: directory) else {
            resolveParallelJS(requestId: requestId, payload: ["success": false, "error": "Invalid HLS URL or destination path"])
            return
        }

        let job = MoriHlsDownloadJob(
            requestId: requestId,
            url: url,
            destURL: destURL,
            headers: headers,
            onProgress: { [weak self] bytes, total in
                self?.emitParallelProgressJS(urlString: urlString, bytes: bytes, total: total)
            },
            onFinish: { [weak self] payload in
                self?.parallelJobsLock.lock()
                self?.activeHlsJobs.removeValue(forKey: requestId)
                self?.parallelJobsLock.unlock()
                self?.resolveParallelJS(requestId: requestId, payload: payload)
            }
        )

        parallelJobsLock.lock()
        activeHlsJobs[requestId] = job
        parallelJobsLock.unlock()

        job.start()
    }

    private func cancelHlsDownload(urlString: String) {
        parallelJobsLock.lock()
        let matchingJobs = activeHlsJobs.values.filter { $0.url.absoluteString == urlString }
        parallelJobsLock.unlock()
        for job in matchingJobs {
            job.cancel()
        }
    }
}

// MARK: - Native HLS (.m3u8) to MP4 Exporter (AVFoundation Hardware-Accelerated)
final class MoriHlsDownloadJob {
    let requestId: String
    let url: URL
    private let destURL: URL
    private let headers: [String: String]
    private let onProgress: (Int64, Int64) -> Void
    private let onFinish: ([String: Any]) -> Void

    private let stateQueue = DispatchQueue(label: "com.mori.hls.download.state")
    private var exportSession: AVAssetExportSession?
    private var progressTimer: DispatchSourceTimer?
    private var tempExportURL: URL?
    private var finished: Bool = false
    private var isCancelled: Bool = false

    init(
        requestId: String,
        url: URL,
        destURL: URL,
        headers: [String: String],
        onProgress: @escaping (Int64, Int64) -> Void,
        onFinish: @escaping ([String: Any]) -> Void
    ) {
        self.requestId = requestId
        self.url = url
        self.destURL = destURL
        self.headers = headers
        self.onProgress = onProgress
        self.onFinish = onFinish
    }

    func start() {
        var options: [String: Any] = [:]
        if !headers.isEmpty {
            options["AVURLAssetHTTPHeaderFieldsKey"] = headers
        }
        let asset = AVURLAsset(url: url, options: options)
        let keys = ["playable", "tracks"]

        asset.loadValuesAsynchronously(forKeys: keys) { [weak self] in
            guard let self = self else { return }
            self.stateQueue.async {
                if self.finished { return }
                if self.isCancelled {
                    self.completeLocked(["cancelled": true])
                    return
                }

                var loadErr: NSError?
                let tracksStatus = asset.statusOfValue(forKey: "tracks", error: &loadErr)
                if tracksStatus == .failed {
                    self.completeLocked([
                        "success": false,
                        "error": loadErr?.localizedDescription ?? "Failed to load HLS stream"
                    ])
                    return
                }

                let compatible = AVAssetExportSession.exportPresets(compatibleWith: asset)
                let chosenPreset: String
                if compatible.contains(AVAssetExportPresetPassthrough) {
                    chosenPreset = AVAssetExportPresetPassthrough
                } else if compatible.contains(AVAssetExportPresetHighestQuality) {
                    chosenPreset = AVAssetExportPresetHighestQuality
                } else if compatible.contains(AVAssetExportPreset1280x720) {
                    chosenPreset = AVAssetExportPreset1280x720
                } else {
                    chosenPreset = AVAssetExportPresetHighestQuality
                }

                guard let session = AVAssetExportSession(asset: asset, presetName: chosenPreset) else {
                    self.completeLocked(["success": false, "error": "Could not initialize AVAssetExportSession"])
                    return
                }

                // AVAssetExportSession requires a .mp4 output extension; move to destURL (.tmp) upon completion
                let exportURL = self.destURL.deletingLastPathComponent()
                    .appendingPathComponent("mori_hls_\(self.requestId).mp4")
                try? FileManager.default.removeItem(at: exportURL)
                self.tempExportURL = exportURL

                session.outputURL = exportURL
                session.outputFileType = session.supportedFileTypes.contains(.mp4) ? .mp4 : (session.supportedFileTypes.first ?? .mp4)
                session.shouldOptimizeForNetworkUse = true
                self.exportSession = session

                let timer = DispatchSource.makeTimerSource(queue: self.stateQueue)
                timer.schedule(deadline: .now() + 0.3, repeating: 0.3)
                timer.setEventHandler { [weak self, weak session] in
                    guard let self = self, let s = session, !self.finished, !self.isCancelled else { return }
                    let pct = Int64(max(0, min(999, Int(s.progress * 1000.0))))
                    self.onProgress(pct, 1000)
                }
                self.progressTimer = timer
                timer.resume()

                session.exportAsynchronously { [weak self, weak session] in
                    guard let self = self else { return }
                    self.stateQueue.async {
                        self.stopTimerLocked()
                        if self.finished { return }
                        let fm = FileManager.default
                        guard let s = session else {
                            self.cleanupTempLocked()
                            self.completeLocked(["success": false, "error": "Export session released"])
                            return
                        }

                        switch s.status {
                        case .completed:
                            do {
                                try? fm.removeItem(at: self.destURL)
                                try fm.moveItem(at: exportURL, to: self.destURL)
                                let attrs = try? fm.attributesOfItem(atPath: self.destURL.path)
                                let finalSize = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
                                self.onProgress(1000, 1000)
                                self.completeLocked([
                                    "success": true,
                                    "path": self.destURL.path,
                                    "bytes": finalSize
                                ])
                            } catch {
                                self.cleanupTempLocked()
                                self.completeLocked(["success": false, "error": error.localizedDescription])
                            }
                        case .cancelled:
                            self.cleanupTempLocked()
                            self.completeLocked(["cancelled": true])
                        default:
                            self.cleanupTempLocked()
                            self.completeLocked([
                                "success": false,
                                "error": s.error?.localizedDescription ?? "HLS export failed"
                            ])
                        }
                    }
                }
            }
        }
    }

    func cancel() {
        stateQueue.async { [weak self] in
            guard let self = self, !self.finished else { return }
            self.isCancelled = true
            self.stopTimerLocked()
            self.exportSession?.cancelExport()
            self.cleanupTempLocked()
            self.completeLocked(["cancelled": true])
        }
    }

    private func stopTimerLocked() {
        progressTimer?.cancel()
        progressTimer = nil
    }

    private func cleanupTempLocked() {
        if let tempURL = tempExportURL {
            try? FileManager.default.removeItem(at: tempURL)
            tempExportURL = nil
        }
    }

    private func completeLocked(_ payload: [String: Any]) {
        guard !finished else { return }
        finished = true
        stopTimerLocked()
        onFinish(payload)
    }
}

// MARK: - Native Parallel Range Downloader (Disk-Streamed, Low RAM)
final class MoriParallelDownloadJob: NSObject, URLSessionDownloadDelegate {
    let requestId: String
    let url: URL
    private let destURL: URL
    private let headers: [String: String]
    private let connections: Int
    private let onProgress: (Int64, Int64) -> Void
    private let onFinish: ([String: Any]) -> Void

    private static let minParallelSizeBytes: Int64 = 5 * 1024 * 1024 // 5 MB

    private let stateQueue = DispatchQueue(label: "com.mori.parallel.download.state")
    private var session: URLSession?
    private var totalBytes: Int64 = 0
    private var taskIndexMap: [Int: Int] = [:]
    private var chunkFiles: [Int: URL] = [:]
    private var chunkBytesWritten: [Int: Int64] = [:]
    private var completedChunks: Int = 0
    private var expectedChunks: Int = 0
    private var finished: Bool = false
    private var isCancelled: Bool = false
    private var lastProgressEmit: TimeInterval = 0

    init(
        requestId: String,
        url: URL,
        destURL: URL,
        headers: [String: String],
        connections: Int,
        onProgress: @escaping (Int64, Int64) -> Void,
        onFinish: @escaping ([String: Any]) -> Void
    ) {
        self.requestId = requestId
        self.url = url
        self.destURL = destURL
        self.headers = headers
        self.connections = connections
        self.onProgress = onProgress
        self.onFinish = onFinish
        super.init()
    }

    func start() {
        // Step 1: Probe Range support & exact total file size using bytes=0-0
        let probeConfig = URLSessionConfiguration.ephemeral
        probeConfig.timeoutIntervalForRequest = 10
        probeConfig.timeoutIntervalForResource = 15
        let probeSession = URLSession(configuration: probeConfig)

        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        applyHeaders(to: &req)
        req.setValue("bytes=0-0", forHTTPHeaderField: "Range")

        let task = probeSession.dataTask(with: req) { [weak self] _, response, error in
            probeSession.finishTasksAndInvalidate()
            guard let self = self else { return }
            self.stateQueue.async {
                if self.finished { return }
                if self.isCancelled {
                    self.completeLocked(["cancelled": true])
                    return
                }
                guard error == nil, let http = response as? HTTPURLResponse, http.statusCode == 206 else {
                    self.completeLocked(["fallback": true])
                    return
                }

                let ct = (http.allHeaderFields.first { ($0.key as? String)?.lowercased() == "content-type" }?.value as? String ?? "").lowercased()
                if ct.contains("text/html") || ct.contains("application/json") || ct.contains("text/plain") {
                    self.completeLocked(["fallback": true])
                    return
                }

                let cr = http.allHeaderFields.first { ($0.key as? String)?.lowercased() == "content-range" }?.value as? String ?? ""
                guard let slashIdx = cr.lastIndex(of: "/"),
                      let parsedTotal = Int64(cr[cr.index(after: slashIdx)...].trimmingCharacters(in: .whitespaces)),
                      parsedTotal >= MoriParallelDownloadJob.minParallelSizeBytes else {
                    self.completeLocked(["fallback": true])
                    return
                }

                self.totalBytes = parsedTotal
                self.launchParallelTasksLocked(total: parsedTotal)
            }
        }
        task.resume()
    }

    func cancel() {
        stateQueue.async { [weak self] in
            guard let self = self, !self.finished else { return }
            self.isCancelled = true
            self.session?.invalidateAndCancel()
            self.cleanupChunksLocked()
            self.completeLocked(["cancelled": true])
        }
    }

    private func applyHeaders(to req: inout URLRequest) {
        for (k, v) in headers {
            if k.lowercased() == "range" { continue }
            req.setValue(v, forHTTPHeaderField: k)
        }
    }

    private func launchParallelTasksLocked(total: Int64) {
        let config = URLSessionConfiguration.ephemeral
        config.httpMaximumConnectionsPerHost = connections + 2
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 3600
        let dlSession = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        self.session = dlSession
        self.expectedChunks = connections

        let chunkSize = total / Int64(connections)
        for idx in 0..<connections {
            let startByte = Int64(idx) * chunkSize
            let endByte = (idx == connections - 1) ? (total - 1) : ((Int64(idx + 1) * chunkSize) - 1)
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            applyHeaders(to: &req)
            req.setValue("bytes=\(startByte)-\(endByte)", forHTTPHeaderField: "Range")

            let task = dlSession.downloadTask(with: req)
            taskIndexMap[task.taskIdentifier] = idx
            chunkBytesWritten[idx] = 0
            task.resume()
        }
    }

    func urlSession(
        _ session: URLSession,
        downloadTask: URLSessionDownloadTask,
        didWriteData bytesWritten: Int64,
        totalBytesWritten: Int64,
        totalBytesExpectedToWrite: Int64
    ) {
        stateQueue.async { [weak self] in
            guard let self = self, !self.finished, !self.isCancelled else { return }
            guard let idx = self.taskIndexMap[downloadTask.taskIdentifier] else { return }
            self.chunkBytesWritten[idx] = totalBytesWritten

            let now = Date().timeIntervalSince1970
            if now - self.lastProgressEmit >= 0.25 {
                self.lastProgressEmit = now
                let sum = self.chunkBytesWritten.values.reduce(0, +)
                self.onProgress(min(sum, self.totalBytes), self.totalBytes)
            }
        }
    }

    func urlSession(
        _ session: URLSession,
        downloadTask: URLSessionDownloadTask,
        didFinishDownloadingTo location: URL
    ) {
        let statusCode = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 0
        // Immediately copy/move system temp file before delegate returns (iOS deletes `location` upon return)
        let tempDir = FileManager.default.temporaryDirectory
        let safePartURL = tempDir.appendingPathComponent("mori_chunk_\(requestId)_\(downloadTask.taskIdentifier).part")
        var moveSucceeded = false
        if statusCode == 206 {
            try? FileManager.default.removeItem(at: safePartURL)
            do {
                try FileManager.default.moveItem(at: location, to: safePartURL)
                moveSucceeded = true
            } catch {
                moveSucceeded = false
            }
        }

        stateQueue.async { [weak self] in
            guard let self = self, !self.finished else {
                try? FileManager.default.removeItem(at: safePartURL)
                return
            }
            if self.isCancelled {
                try? FileManager.default.removeItem(at: safePartURL)
                return
            }
            guard moveSucceeded, let idx = self.taskIndexMap[downloadTask.taskIdentifier] else {
                try? FileManager.default.removeItem(at: safePartURL)
                self.failToFallbackLocked()
                return
            }

            self.chunkFiles[idx] = safePartURL
            self.completedChunks += 1

            if self.completedChunks == self.expectedChunks {
                self.mergeChunksAndFinishLocked()
            }
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard error != nil else { return }
        stateQueue.async { [weak self] in
            guard let self = self, !self.finished, !self.isCancelled else { return }
            self.failToFallbackLocked()
        }
    }

    private func mergeChunksAndFinishLocked() {
        let fm = FileManager.default
        try? fm.removeItem(at: destURL)
        guard fm.createFile(atPath: destURL.path, contents: nil, attributes: nil),
              let outHandle = try? FileHandle(forWritingTo: destURL) else {
            failToFallbackLocked()
            return
        }

        let bufferSize = 256 * 1024 // 256 KB streaming buffer (low RAM for iPhone 7 Plus)
        var mergeOk = true

        for idx in 0..<expectedChunks {
            guard let partURL = chunkFiles[idx],
                  let inHandle = try? FileHandle(forReadingFrom: partURL) else {
                mergeOk = false
                break
            }
            while true {
                var reachedEOF = false
                autoreleasepool {
                    let chunk = inHandle.readData(ofLength: bufferSize)
                    if chunk.isEmpty {
                        reachedEOF = true
                    } else {
                        outHandle.write(chunk)
                    }
                }
                if reachedEOF { break }
            }
            inHandle.closeFile()
            try? fm.removeItem(at: partURL)
            chunkFiles.removeValue(forKey: idx)
        }

        outHandle.closeFile()

        if !mergeOk {
            try? fm.removeItem(at: destURL)
            failToFallbackLocked()
            return
        }

        let attrs = try? fm.attributesOfItem(atPath: destURL.path)
        let finalSize = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
        if finalSize != totalBytes {
            try? fm.removeItem(at: destURL)
            failToFallbackLocked()
            return
        }

        onProgress(totalBytes, totalBytes)
        session?.finishTasksAndInvalidate()
        completeLocked([
            "success": true,
            "path": destURL.path,
            "bytes": totalBytes
        ])
    }

    private func failToFallbackLocked() {
        session?.invalidateAndCancel()
        cleanupChunksLocked()
        completeLocked(["fallback": true])
    }

    private func cleanupChunksLocked() {
        let fm = FileManager.default
        for (_, partURL) in chunkFiles {
            try? fm.removeItem(at: partURL)
        }
        chunkFiles.removeAll()
    }

    private func completeLocked(_ payload: [String: Any]) {
        guard !finished else { return }
        finished = true
        onFinish(payload)
    }
}

// MARK: - In-App Live Browser Sniffer
final class MoriSnifferViewController: UIViewController, WKNavigationDelegate, WKScriptMessageHandler {
    private let initialUrl: String
    private let onComplete: ((String) -> Void)?

    private var webView: WKWebView!
    private let topBar = UIView()
    private let bottomBar = UIView()
    private let progressView = UIProgressView(progressViewStyle: .bar)
    private let titleLabel = UILabel()
    private let counterBadge = UILabel()
    private let backButton = UIButton(type: .system)
    private let forwardButton = UIButton(type: .system)
    private let reloadButton = UIButton(type: .system)

    private var detectedUrls = Set<String>()
    private var progressObserver: NSKeyValueObservation?

    private let adDomains: [String] = [
        "adtng.com", "trafficjunky", "exoclick", "tsyndicate", "popads",
        "juicyads", "ero-advertising", "propellerads", "adsterra", "clickadu",
        "doubleclick.net", "googlesyndication.com", "adservice.google",
        "a.magsrv.com", "creative.ad", "ad-delivery", "smartadserver"
    ]

    init(initialUrl: String, onComplete: ((String) -> Void)?) {
        self.initialUrl = initialUrl
        self.onComplete = onComplete
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        setupUI()
        setupWebView()
        loadInitialPage()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        webView.stopLoading()
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "moriMediaDetected")
        progressObserver?.invalidate()
    }

    private func setupUI() {
        view.backgroundColor = UIColor(red: 26/255, green: 25/255, blue: 23/255, alpha: 1.0)

        // Top Bar
        topBar.translatesAutoresizingMaskIntoConstraints = false
        topBar.backgroundColor = UIColor(red: 26/255, green: 25/255, blue: 23/255, alpha: 1.0)
        view.addSubview(topBar)

        let closeBtn = UIButton(type: .system)
        closeBtn.translatesAutoresizingMaskIntoConstraints = false
        closeBtn.setTitle("✕", for: .normal)
        closeBtn.setTitleColor(.white, for: .normal)
        closeBtn.titleLabel?.font = UIFont.systemFont(ofSize: 18, weight: .bold)
        closeBtn.addTarget(self, action: #selector(handleClose), for: .touchUpInside)
        topBar.addSubview(closeBtn)

        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        titleLabel.textColor = .white
        titleLabel.font = UIFont.systemFont(ofSize: 13, weight: .semibold)
        titleLabel.text = initialUrl.isEmpty ? "Live Browser" : initialUrl
        titleLabel.lineBreakMode = .byTruncatingTail
        titleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        topBar.addSubview(titleLabel)

        counterBadge.translatesAutoresizingMaskIntoConstraints = false
        counterBadge.backgroundColor = UIColor(red: 229/255, green: 169/255, blue: 60/255, alpha: 1.0)
        counterBadge.textColor = UIColor(red: 26/255, green: 25/255, blue: 23/255, alpha: 1.0)
        counterBadge.font = UIFont.systemFont(ofSize: 11, weight: .bold)
        counterBadge.text = " 0 Media "
        counterBadge.textAlignment = .center
        counterBadge.layer.cornerRadius = 10
        counterBadge.clipsToBounds = true
        counterBadge.setContentCompressionResistancePriority(.required, for: .horizontal)
        topBar.addSubview(counterBadge)

        let doneBtn = UIButton(type: .system)
        doneBtn.translatesAutoresizingMaskIntoConstraints = false
        doneBtn.setTitle(" Done ", for: .normal)
        doneBtn.setTitleColor(UIColor(red: 26/255, green: 25/255, blue: 23/255, alpha: 1.0), for: .normal)
        doneBtn.backgroundColor = UIColor(red: 255/255, green: 251/255, blue: 242/255, alpha: 1.0)
        doneBtn.titleLabel?.font = UIFont.systemFont(ofSize: 12, weight: .bold)
        doneBtn.layer.cornerRadius = 6
        doneBtn.setContentCompressionResistancePriority(.required, for: .horizontal)
        doneBtn.addTarget(self, action: #selector(handleDone), for: .touchUpInside)
        topBar.addSubview(doneBtn)

        progressView.translatesAutoresizingMaskIntoConstraints = false
        progressView.progressTintColor = UIColor(red: 229/255, green: 169/255, blue: 60/255, alpha: 1.0)
        progressView.trackTintColor = .clear
        view.addSubview(progressView)

        // Bottom Bar
        bottomBar.translatesAutoresizingMaskIntoConstraints = false
        bottomBar.backgroundColor = UIColor(red: 26/255, green: 25/255, blue: 23/255, alpha: 1.0)
        view.addSubview(bottomBar)

        backButton.translatesAutoresizingMaskIntoConstraints = false
        backButton.setTitle("◀", for: .normal)
        backButton.setTitleColor(.white, for: .normal)
        backButton.titleLabel?.font = UIFont.systemFont(ofSize: 16, weight: .bold)
        backButton.addTarget(self, action: #selector(handleBack), for: .touchUpInside)
        bottomBar.addSubview(backButton)

        forwardButton.translatesAutoresizingMaskIntoConstraints = false
        forwardButton.setTitle("▶", for: .normal)
        forwardButton.setTitleColor(.white, for: .normal)
        forwardButton.titleLabel?.font = UIFont.systemFont(ofSize: 16, weight: .bold)
        forwardButton.addTarget(self, action: #selector(handleForward), for: .touchUpInside)
        bottomBar.addSubview(forwardButton)

        reloadButton.translatesAutoresizingMaskIntoConstraints = false
        reloadButton.setTitle("↻", for: .normal)
        reloadButton.setTitleColor(.white, for: .normal)
        reloadButton.titleLabel?.font = UIFont.systemFont(ofSize: 20, weight: .bold)
        reloadButton.addTarget(self, action: #selector(handleReload), for: .touchUpInside)
        bottomBar.addSubview(reloadButton)

        NSLayoutConstraint.activate([
            topBar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            topBar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            topBar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            topBar.heightAnchor.constraint(equalToConstant: 44),

            closeBtn.leadingAnchor.constraint(equalTo: topBar.leadingAnchor, constant: 12),
            closeBtn.centerYAnchor.constraint(equalTo: topBar.centerYAnchor),
            closeBtn.widthAnchor.constraint(equalToConstant: 32),

            titleLabel.leadingAnchor.constraint(equalTo: closeBtn.trailingAnchor, constant: 8),
            titleLabel.centerYAnchor.constraint(equalTo: topBar.centerYAnchor),

            counterBadge.leadingAnchor.constraint(equalTo: titleLabel.trailingAnchor, constant: 8),
            counterBadge.centerYAnchor.constraint(equalTo: topBar.centerYAnchor),
            counterBadge.heightAnchor.constraint(equalToConstant: 20),

            doneBtn.leadingAnchor.constraint(equalTo: counterBadge.trailingAnchor, constant: 8),
            doneBtn.trailingAnchor.constraint(equalTo: topBar.trailingAnchor, constant: -12),
            doneBtn.centerYAnchor.constraint(equalTo: topBar.centerYAnchor),

            progressView.topAnchor.constraint(equalTo: topBar.bottomAnchor),
            progressView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            progressView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            progressView.heightAnchor.constraint(equalToConstant: 2),

            bottomBar.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            bottomBar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            bottomBar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            bottomBar.heightAnchor.constraint(equalToConstant: 44),

            backButton.leadingAnchor.constraint(equalTo: bottomBar.leadingAnchor, constant: 20),
            backButton.centerYAnchor.constraint(equalTo: bottomBar.centerYAnchor),

            forwardButton.leadingAnchor.constraint(equalTo: backButton.trailingAnchor, constant: 24),
            forwardButton.centerYAnchor.constraint(equalTo: bottomBar.centerYAnchor),

            reloadButton.trailingAnchor.constraint(equalTo: bottomBar.trailingAnchor, constant: -20),
            reloadButton.centerYAnchor.constraint(equalTo: bottomBar.centerYAnchor),
        ])
    }

    private func setupWebView() {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.javaScriptCanOpenWindowsAutomatically = true

        let userContentController = WKUserContentController()
        userContentController.add(self, name: "moriMediaDetected")

        let snifferScriptSource = """
        (function() {
            if (window.__moriSnifferActive) return;
            window.__moriSnifferActive = true;

            function report(u, type) {
                if (!u || typeof u !== 'string') return;
                try {
                    window.webkit.messageHandlers.moriMediaDetected.postMessage({ url: u, type: type || 'MEDIA' });
                } catch(e) {}
            }

            var origOpen = XMLHttpRequest.prototype.open;
            XMLHttpRequest.prototype.open = function(method, url) {
                if (url) report(url.toString(), 'XHR');
                return origOpen.apply(this, arguments);
            };

            var origFetch = window.fetch;
            if (origFetch) {
                window.fetch = function(input, init) {
                    var u = typeof input === 'string' ? input : (input && input.url ? input.url : '');
                    if (u) report(u, 'FETCH');
                    return origFetch.apply(this, arguments);
                };
            }

            function scan() {
                document.querySelectorAll('video, audio').forEach(function(el) {
                    if (el.src) report(el.src, el.tagName);
                    if (el.currentSrc) report(el.currentSrc, el.tagName);
                    el.querySelectorAll('source').forEach(function(s) {
                        if (s.src) report(s.src, 'SOURCE');
                    });
                });
                var bVid = document.querySelector('#gelcomVideoPlayer, video[id*="player"]');
                if (bVid) {
                    if (bVid.src) report(bVid.src, 'VIDEO');
                    if (bVid.currentSrc) report(bVid.currentSrc, 'VIDEO');
                }
                var bImg = document.querySelector('#image, #image-container img');
                if (bImg && bImg.src) report(bImg.src, 'IMAGE');

                var og = document.querySelector('meta[property="og:video"], meta[property="og:video:url"]');
                if (og && og.content) report(og.content, 'OG_VIDEO');
            }

            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', scan);
            } else {
                scan();
            }
            setInterval(scan, 1500);

            var obs = new MutationObserver(scan);
            if (document.documentElement) {
                obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
            }
        })();
        """
        let userScript = WKUserScript(source: snifferScriptSource, injectionTime: .atDocumentStart, forMainFrameOnly: false)
        userContentController.addUserScript(userScript)
        config.userContentController = userContentController

        webView = WKWebView(frame: .zero, configuration: config)
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.navigationDelegate = self
        webView.customUserAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"
        view.addSubview(webView)

        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: progressView.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: bottomBar.topAnchor)
        ])

        progressObserver = webView.observe(\.estimatedProgress, options: [.new]) { [weak self] wv, _ in
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.progressView.progress = Float(wv.estimatedProgress)
                self.progressView.isHidden = wv.estimatedProgress >= 1.0
            }
        }
    }

    private func loadInitialPage() {
        var clean = initialUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.isEmpty {
            clean = "https://www.google.com"
        } else if !clean.lowercased().hasPrefix("http://") && !clean.lowercased().hasPrefix("https://") {
            clean = "https://" + clean
        }
        if let url = URL(string: clean) {
            webView.load(URLRequest(url: url))
        }
    }

    @objc private func handleClose() {
        dismiss(animated: true, completion: nil)
    }

    @objc private func handleDone() {
        let resultDict: [String: Any] = [
            "pageTitle": webView.title ?? "Live Browser Capture",
            "pageUrl": webView.url?.absoluteString ?? initialUrl,
            "urls": Array(detectedUrls)
        ]
        if let jsonData = try? JSONSerialization.data(withJSONObject: resultDict),
           let jsonString = String(data: jsonData, encoding: .utf8) {
            onComplete?(jsonString)
        }
        dismiss(animated: true, completion: nil)
    }

    @objc private func handleBack() {
        if webView.canGoBack { webView.goBack() }
    }

    @objc private func handleForward() {
        if webView.canGoForward { webView.goForward() }
    }

    @objc private func handleReload() {
        webView.reload()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "moriMediaDetected",
              let dict = message.body as? [String: Any],
              let url = dict["url"] as? String else { return }

        addDetectedUrl(url)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        detectedUrls.removeAll()
        updateBadgeUI()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        titleLabel.text = webView.title ?? webView.url?.host ?? initialUrl
        backButton.isEnabled = webView.canGoBack
        forwardButton.isEnabled = webView.canGoForward
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = navigationAction.request.url {
            let lower = url.absoluteString.lowercased()
            if isSnifferMedia(lower) {
                addDetectedUrl(url.absoluteString)
            }
            if let scheme = url.scheme?.lowercased(), scheme != "http" && scheme != "https" && scheme != "about" {
                decisionHandler(.cancel)
                return
            }
        }
        decisionHandler(.allow)
    }

    private func addDetectedUrl(_ rawUrl: String) {
        guard isSnifferMedia(rawUrl) else { return }
        if !detectedUrls.contains(rawUrl) {
            detectedUrls.insert(rawUrl)
            DispatchQueue.main.async { [weak self] in
                self?.updateBadgeUI()
            }
        }
    }

    private func updateBadgeUI() {
        counterBadge.text = " \(detectedUrls.count) Media "
        UIView.animate(withDuration: 0.15, animations: {
            self.counterBadge.transform = CGAffineTransform(scaleX: 1.15, y: 1.15)
        }) { _ in
            UIView.animate(withDuration: 0.15) {
                self.counterBadge.transform = .identity
            }
        }
    }

    private func isSnifferMedia(_ rawUrl: String) -> Bool {
        let lower = rawUrl.lowercased()

        for ad in adDomains {
            if lower.contains(ad) { return false }
        }

        if lower.contains("preview") || lower.contains("short_preview") || lower.contains("-preview.mp4") || lower.contains("trailer") {
            return false
        }

        let mediaExts = [".mp4", ".webm", ".mov", ".mkv", ".m4v", ".m3u8", ".mpd", ".mp3", ".m4a", ".wav", ".aac", ".flac", ".ogg"]
        for ext in mediaExts {
            if lower.contains(ext) { return true }
        }

        let platforms = [
            "/video/tos/", "tiktokcdn.com", "byteoversea.com", "akamaized.net/video/",
            "googlevideo.com/videoplayback", "video_versions", "player.vimeo.com/video",
            "fbcdn.net/v/", "mime_type=video_mp4", "mime=video"
        ]
        for p in platforms {
            if lower.contains(p) { return true }
        }

        if let r34 = Data(base64Encoded: "cnVsZTM0Lnh4eA==").flatMap({ String(data: $0, encoding: .utf8) }), lower.contains(r34) {
            if lower.contains("/images/") || lower.contains(".mp4") || lower.contains(".webm") {
                return true
            }
        }
        if let phc = Data(base64Encoded: "cGhuY2RuLmNvbQ==").flatMap({ String(data: $0, encoding: .utf8) }), lower.contains(phc) {
            return true
        }
        if let ph = Data(base64Encoded: "cG9ybmh1Yi5jb20=").flatMap({ String(data: $0, encoding: .utf8) }), lower.contains(ph) {
            return true
        }

        if lower.contains("booru") && lower.contains("/images/") {
            let imgExts = [".jpeg", ".jpg", ".png", ".gif", ".webp"]
            for ext in imgExts {
                if lower.contains(ext) { return true }
            }
        }

        return false
    }
}
