// storage.js — file system downloading, retries, and persistence
import { Filesystem, CapacitorHttp } from "../utils/index.js";
import { translations } from "../i18n/index.js";
import { currentLang } from "../modules/core.js";

/**
 * Removes temporary .tmp files across all search directories
 */
export async function cleanupTempFiles(fullPath, targetName, directoriesToTry) {
  if (!Filesystem || !targetName) return;
  const tempName = targetName.endsWith(".tmp") ? targetName : `${targetName}.tmp`;
  for (const dir of directoriesToTry) {
    await Filesystem.deleteFile({
      path: fullPath + "/" + tempName,
      directory: dir,
    }).catch(() => {});
  }
}

/**
 * Deletes saved file across directories (e.g. after cancellation)
 */
export async function deleteSavedFile(savedFile, directoriesToTry) {
  if (!Filesystem || !savedFile?.path) return;
  for (const dir of directoriesToTry) {
    await Filesystem.deleteFile({
      path: savedFile.path,
      directory: dir,
    }).catch(() => {});
  }
}

const MIN_VALID_MEDIA_BYTES = 4096;

function getHeaderCaseInsensitive(headersObj, name) {
  if (!headersObj || typeof headersObj !== "object") return "";
  const target = name.toLowerCase();
  for (const key of Object.keys(headersObj)) {
    if (key.toLowerCase() === target) {
      return headersObj[key] ?? "";
    }
  }
  return "";
}

/**
 * Probes Content-Length header if not yet reported by native stream.
 * Never buffers full bodies via CapacitorHttp GET to prevent OOM / data waste.
 */
export async function probeContentLength(
  url,
  headers = {},
  {
    httpClient = CapacitorHttp,
    fetchImpl = typeof fetch === "function" ? fetch : null,
  } = {},
) {
  if (!url || typeof url !== "string" || !url.startsWith("http")) return 0;

  const isInvalidContentType = (ct) => {
    const s = String(ct || "").toLowerCase();
    return (
      s.includes("text/html") ||
      s.includes("text/plain") ||
      s.includes("application/json") ||
      s.includes("application/problem+json") ||
      s.includes("application/xml") ||
      s.includes("text/xml")
    );
  };

  let nativeHeadStatus = 0;

  // 1. HEAD request via CapacitorHttp (safe: no response body)
  try {
    if (httpClient?.request) {
      const headRes = await httpClient.request({
        method: "HEAD",
        url,
        headers,
        connectTimeout: 6000,
        readTimeout: 6000,
      });
      nativeHeadStatus = headRes?.status || 0;
      if (nativeHeadStatus === 403 || nativeHeadStatus === 404 || nativeHeadStatus === 410) {
        return 0;
      }
      if (nativeHeadStatus >= 200 && nativeHeadStatus < 400) {
        const h = headRes?.headers || {};
        const ct = getHeaderCaseInsensitive(h, "content-type");
        if (!isInvalidContentType(ct)) {
          const parsed = parseInt(getHeaderCaseInsensitive(h, "content-length") || "0", 10);
          if (parsed >= MIN_VALID_MEDIA_BYTES) return parsed;
        }
      }
      // 1b. If HEAD was rejected (405) or omitted Content-Length, probe 1 byte via Range GET
      if (
        nativeHeadStatus === 405 ||
        (nativeHeadStatus >= 200 && nativeHeadStatus < 400)
      ) {
        try {
          const rangeRes = await httpClient.request({
            method: "GET",
            url,
            headers: { ...headers, Range: "bytes=0-0" },
            connectTimeout: 6000,
            readTimeout: 6000,
          });
          const rStatus = rangeRes?.status || 0;
          if (rStatus === 206 || (rStatus >= 200 && rStatus < 400)) {
            const rh = rangeRes?.headers || {};
            const rct = getHeaderCaseInsensitive(rh, "content-type");
            if (!isInvalidContentType(rct)) {
              const cr = getHeaderCaseInsensitive(rh, "content-range");
              const m = String(cr || "").match(/\/(\d+)\s*$/);
              if (m && m[1]) {
                const total = parseInt(m[1], 10);
                if (total >= MIN_VALID_MEDIA_BYTES) return total;
              }
              if (rStatus === 200) {
                const parsed = parseInt(
                  getHeaderCaseInsensitive(rh, "content-length") || "0",
                  10,
                );
                if (parsed >= MIN_VALID_MEDIA_BYTES) return parsed;
              }
            }
          }
        } catch (_) {}
      }
    }
  } catch (_) {}

  // 2. HEAD request via fetch (only if CapacitorHttp was unavailable or errored)
  if (nativeHeadStatus === 0 && fetchImpl) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await fetchImpl(url, {
        method: "HEAD",
        headers,
        signal: ctrl.signal,
      });
      if (res.status === 403 || res.status === 404 || res.status === 410) {
        return 0;
      }
      if (res.status >= 200 && res.status < 400) {
        const ct = res.headers.get("content-type") || "";
        if (!isInvalidContentType(ct)) {
          const parsed = parseInt(res.headers.get("content-length") || "0", 10);
          if (parsed >= MIN_VALID_MEDIA_BYTES) return parsed;
        }
      }
    } catch (_) {
    } finally {
      clearTimeout(timer);
    }
  }

  // 3. Fallback Range GET (bytes=0-0) via fetch ONLY when CapacitorHttp did not already respond
  // (in Capacitor WebView, fetch strips Referer/User-Agent and fails CORS on most media CDNs)
  if (nativeHeadStatus > 0) return 0;
  if (!fetchImpl) return 0;

  const rangeCtrl = new AbortController();
  const rangeTimer = setTimeout(() => rangeCtrl.abort(), 5000);
  let rangeRes = null;
  try {
    rangeRes = await fetchImpl(url, {
      method: "GET",
      headers: { ...headers, Range: "bytes=0-0" },
      signal: rangeCtrl.signal,
    });
    if (rangeRes.status >= 200 && rangeRes.status < 400) {
      const ct = rangeRes.headers.get("content-type") || "";
      if (!isInvalidContentType(ct)) {
        const cr = rangeRes.headers.get("content-range") || "";
        const match = cr.match(/\/(\d+)$/);
        if (match && match[1]) {
          const total = parseInt(match[1], 10);
          if (total >= MIN_VALID_MEDIA_BYTES) return total;
        }
        // Only trust Content-Length when server returned full 200 OK (not 206 which reports 1 byte)
        if (rangeRes.status === 200) {
          const parsed = parseInt(rangeRes.headers.get("content-length") || "0", 10);
          if (parsed >= MIN_VALID_MEDIA_BYTES) return parsed;
        }
      }
    }
  } catch (_) {
  } finally {
    clearTimeout(rangeTimer);
    try {
      rangeRes?.body?.cancel?.().catch(() => {});
    } catch (_) {}
    rangeCtrl.abort();
  }

  return 0;
}

export function resolveMaxDownloadAttempts() {
  let isAutoRetry = true;
  let rawMaxRetry = "3";
  try {
    if (typeof localStorage !== "undefined") {
      isAutoRetry = localStorage.getItem("mori_auto_retry") !== "false";
      rawMaxRetry = localStorage.getItem("mori_max_retry") || "3";
    }
  } catch (_) {}
  if (!isAutoRetry) return 1;
  const parsed = parseInt(rawMaxRetry, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 3;
  return Math.min(10, parsed);
}

/**
 * Executes file download using Capacitor Filesystem or CapacitorHttp fallback
 */
export async function saveToStorage({
  actualDownloadUrl,
  fileName,
  fullPath,
  targetFolder,
  downloadHeaders,
  directoriesToTry,
  checkCancelled,
  onSaving,
}) {
  let savedFile = null;
  let successfulDir = "EXTERNAL_STORAGE";
  let attempts = 0;

  const maxAttempts = resolveMaxDownloadAttempts();

  // 1. Mobile / Capacitor Filesystem Download
  const tempFileName = `${fileName}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.tmp`;

  if (!savedFile && Filesystem) {
    for (const dir of directoriesToTry) {
      if (savedFile) break;
      // Lazily ensure target directory exists only on the storage root currently being attempted
      await Filesystem.mkdir({
        path: fullPath,
        directory: dir,
        recursive: true,
      }).catch((e) => {
        console.warn(`Mkdir on ${dir} failed or exists:`, e);
      });
      attempts = 0;
      while (attempts < maxAttempts && !savedFile) {
        if (checkCancelled()) {
          await cleanupTempFiles(fullPath, tempFileName, directoriesToTry);
          return { savedFile: null, successfulDir, cancelled: true };
        }
        attempts++;
        try {
          if (attempts > 1) {
            await new Promise((r) => setTimeout(r, 1000));
          }
          const isBypassSsl =
            localStorage.getItem("mori_bypass_ssl") === "true";
          const isForceIpv4 =
            localStorage.getItem("mori_force_ipv4") === "true";

          const dlOpts = {
            url: actualDownloadUrl,
            path: fullPath + "/" + tempFileName,
            directory: dir,
            progress: true,
            headers: downloadHeaders,
          };
          if (isBypassSsl) dlOpts.disableSSLValidation = true;
          if (isForceIpv4) dlOpts.ipv4Only = true;

          // On iOS native, export HLS (.m3u8) streams directly to a full .mp4 via AVFoundation
          // or try 4-connection parallel Range download for large regular files (>5MB)
          let tempSaved = null;
          const isHlsUrl = actualDownloadUrl.toLowerCase().includes(".m3u8");
          if (
            isHlsUrl &&
            typeof window !== "undefined" &&
            typeof window.MoriMainBridge?.downloadHlsToMp4 === "function"
          ) {
            const hlsRes = await window.MoriMainBridge.downloadHlsToMp4({
              url: actualDownloadUrl,
              path: fullPath + "/" + tempFileName,
              directory: dir,
              headers: downloadHeaders,
            });
            if (hlsRes?.cancelled || checkCancelled()) {
              await cleanupTempFiles(fullPath, tempFileName, directoriesToTry);
              return { savedFile: null, successfulDir, cancelled: true };
            }
            if (hlsRes?.success) {
              tempSaved = { path: fullPath + "/" + tempFileName };
            } else {
              throw new Error(hlsRes?.error || "HLS MP4 export failed");
            }
          } else if (
            attempts === 1 &&
            !isHlsUrl &&
            typeof window !== "undefined" &&
            typeof window.MoriMainBridge?.downloadFileParallel === "function" &&
            actualDownloadUrl.startsWith("http")
          ) {
            try {
              const pRes = await window.MoriMainBridge.downloadFileParallel({
                url: actualDownloadUrl,
                path: fullPath + "/" + tempFileName,
                directory: dir,
                headers: downloadHeaders,
                connections: 4,
              });
              if (pRes?.cancelled || checkCancelled()) {
                await cleanupTempFiles(fullPath, tempFileName, directoriesToTry);
                return { savedFile: null, successfulDir, cancelled: true };
              }
              if (pRes?.success) {
                tempSaved = { path: fullPath + "/" + tempFileName };
              }
            } catch (_) {}
          }

          if (!tempSaved) {
            tempSaved = await Filesystem.downloadFile(dlOpts);
          }
          if (tempSaved) {
            // Guard against saving small HTML error / 403 access denied pages as video files
            const stat = await Filesystem.stat({
              path: fullPath + "/" + tempFileName,
              directory: dir,
            }).catch(() => null);
            if (stat && typeof stat.size === "number" && stat.size > 0 && stat.size < 500) {
              await Filesystem.deleteFile({
                path: fullPath + "/" + tempFileName,
                directory: dir,
              }).catch(() => {});
              throw new Error(`Downloaded file too small (${stat.size} bytes), CDN access denied`);
            }
            if (stat && typeof stat.size === "number" && stat.size > 0 && stat.size < 250000) {
              try {
                const head = await Filesystem.readFile({
                  path: fullPath + "/" + tempFileName,
                  directory: dir,
                  length: 512,
                });
                const headStr = typeof head?.data === "string" ? head.data : "";
                if (
                  /<(!doctype|html|head|title>access denied)/i.test(headStr) ||
                  headStr.includes("Access Denied") ||
                  headStr.includes("403 Forbidden")
                ) {
                  await Filesystem.deleteFile({
                    path: fullPath + "/" + tempFileName,
                    directory: dir,
                  }).catch(() => {});
                  throw new Error(`Downloaded file is an HTML error page (${stat.size} bytes), CDN access denied`);
                }
              } catch (readErr) {
                if (readErr.message?.includes("CDN access denied")) throw readErr;
              }
            }

            onSaving?.();
            // Rename .tmp to actual file name atomically on completion
            try {
              await Filesystem.rename({
                from: fullPath + "/" + tempFileName,
                to: fullPath + "/" + fileName,
                directory: dir,
              });
              savedFile = { path: fullPath + "/" + fileName };
            } catch (_) {
              // Fallback copy if rename unsupported
              await Filesystem.copy({
                from: fullPath + "/" + tempFileName,
                to: fullPath + "/" + fileName,
                directory: dir,
              });
              await Filesystem.deleteFile({
                path: fullPath + "/" + tempFileName,
                directory: dir,
              }).catch(() => {});
              savedFile = { path: fullPath + "/" + fileName };
            }
            successfulDir = dir;
          }
        } catch (dlErr) {
          console.warn(
            `Download attempt ${attempts} on ${dir} failed:`,
            dlErr,
          );
          // Clean up leftover .tmp file on error
          await Filesystem.deleteFile({
            path: fullPath + "/" + tempFileName,
            directory: dir,
          }).catch(() => {});

          // Fallback to CapacitorHttp blob download if retries exhausted
          if (attempts >= maxAttempts && CapacitorHttp) {
            try {
              const httpRes = await CapacitorHttp.get({
                url: actualDownloadUrl,
                responseType: "blob",
                headers: downloadHeaders,
                connectTimeout: 20000,
                readTimeout: 30000,
              });
              if (
                httpRes &&
                (httpRes.status === 200 || httpRes.status === 206) &&
                httpRes.data &&
                typeof httpRes.data === "string" &&
                !/^(<!|<html|<head)/i.test(httpRes.data.trim()) &&
                !httpRes.data.includes("Access Denied") &&
                !httpRes.data.includes("403 Forbidden")
              ) {
                onSaving?.();
                await Filesystem.writeFile({
                  path: fullPath + "/" + fileName,
                  data: httpRes.data,
                  directory: dir,
                });
                savedFile = { path: fullPath + "/" + fileName };
                successfulDir = dir;
              }
            } catch (fallbackErr) {
              console.warn(
                `Http blob fallback on ${dir} failed:`,
                fallbackErr,
              );
            }
          }
        }
      }
    }
  }

  if (!savedFile) {
    if (checkCancelled()) {
      await cleanupTempFiles(fullPath, tempFileName, directoriesToTry);
      return { savedFile: null, successfulDir, cancelled: true };
    }
    await cleanupTempFiles(fullPath, tempFileName, directoriesToTry);
    throw new Error(
      translations[currentLang]?.["toast-download-failed"] || "Download failed",
    );
  }

  if (checkCancelled()) {
    await deleteSavedFile(savedFile, directoriesToTry);
    return { savedFile: null, successfulDir, cancelled: true };
  }

  return { savedFile, successfulDir, cancelled: false };
}
