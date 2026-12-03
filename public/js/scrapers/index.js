// Mori Scraper Engine Runtime Loader
// GNU General Public License v3.0 — (C) 2026 coflyn.

import * as utils from "../utils/index.js";
import * as urlUtils from "../utils/urlUtils.js";
import * as core from "../modules/core.js";
import { scraperFetch } from "./httpHelper.js";

export * from "./httpHelper.js";

// Expose deps to the bundled IIFE core
if (typeof window !== "undefined") {
  window.__moriDeps = { utils, urlUtils, core };
}

let _corePromise = null;
let _selectedTwitterSource = null;
let _selectedTikTokSource = null;

// Short-lived bounded in-memory caches for metadata lookups (avoids double requests)
const META_CACHE_TTL_MS = 30000;
const META_CACHE_MAX = 20;
const _fxTwitterCache = new Map();
const _tiktokMetaCache = new Map();
const _pixivMetaCache = new Map();
const _instagramMetaCache = new Map();

function getCachedMeta(cache, key) {
  const entry = cache.get(key);
  if (entry && Date.now() - entry.ts < META_CACHE_TTL_MS) {
    return entry.value;
  }
  if (entry) cache.delete(key);
  return undefined;
}

function setCachedMeta(cache, key, value) {
  if (cache.size >= META_CACHE_MAX) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, { value, ts: Date.now() });
}

const GENERIC_AUTHORS = new Set([
  "unknown",
  "tiktok user",
  "douyin user",
  "rednote creator",
  "bilibili creator",
  "facebook media",
  "creator",
  "user",
]);

const GENERIC_TITLES = new Set([
  "mori media",
  "mori_media",
  "media",
  "content",
  "tiktok content",
  "tiktok video",
  "tiktok photo",
  "twitter post",
  "youtube video",
  "instagram post",
  "instagram reel",
  "instagram video",
  "pinterest",
  "pinterest pin",
  "threads media",
  "reddit media",
  "facebook media",
  "facebook video",
  "bilibili video",
  "bilibili.tv video",
  "bandcamp track",
  "bandcamp album",
  "spotify track",
  "apple music content",
  "rednote",
  "douyin",
  "pixiv artwork",
]);

export function isGenericAuthor(val) {
  const clean = String(val || "")
    .trim()
    .replace(/^@+/, "")
    .toLowerCase();
  return !clean || GENERIC_AUTHORS.has(clean);
}

export function isGenericTitle(title, platform = "") {
  const clean = String(title || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return true;
  const lower = clean.toLowerCase();
  if (GENERIC_TITLES.has(lower)) return true;

  if (
    /^tweet\s*\(\d+\)$/i.test(clean) ||
    /^@[a-z0-9_]+\s*-\s*tweet(?:\s*\(\d+\))?$/i.test(clean)
  ) {
    return true;
  }
  if (
    /^(?:@[a-z0-9._-]+\s*-\s*)?instagram\s+(?:reel|post|video)(?:\s*\([a-z0-9_-]+\))?$/i.test(
      clean,
    )
  ) {
    return true;
  }
  if (/^@[a-z0-9._-]+\s*-\s*threads\s+post$/i.test(clean)) {
    return true;
  }
  if (/^pixiv\s+artwork\s*\(\d+\)$/i.test(clean)) {
    return true;
  }
  if (platform === "tiktok" && /^tiktok(?:\s+(?:content|video|photo|media))?$/i.test(clean)) {
    return true;
  }
  return false;
}

function decodeHtmlBasic(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      try {
        return String.fromCodePoint(parseInt(h, 16));
      } catch (_) {
        return "";
      }
    })
    .replace(/&#(\d+);/g, (_, d) => {
      try {
        return String.fromCodePoint(parseInt(d, 10));
      } catch (_) {
        return "";
      }
    });
}

function unescapeJsonString(raw) {
  if (!raw || typeof raw !== "string") return "";
  try {
    return JSON.parse(`"${raw.replace(/\\/g, "\\\\").replace(/\\\\([\\"bfnrt/u])/g, "\\$1").replace(/"/g, '\\"')}"`);
  } catch (_) {
    try {
      return JSON.parse(`"${raw}"`);
    } catch (__) {
      return raw;
    }
  }
}

export function extractAuthorFromUrl(url, platform) {
  if (!url || typeof url !== "string") return "";
  if (platform === "twitter") {
    const m = url.match(
      /(?:twitter\.com|x\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com)\/([a-z0-9_]{1,30})\/status/i,
    );
    if (m?.[1] && !["i", "web", "intent"].includes(m[1].toLowerCase())) {
      return `@${m[1]}`;
    }
  } else if (platform === "tiktok") {
    const m = url.match(/tiktok\.com\/@([a-z0-9._-]+)/i);
    if (m?.[1]) return `@${m[1]}`;
  } else if (platform === "instagram") {
    const m = url.match(
      /(?:instagram\.com|instagr\.am|ddinstagram\.com)\/([a-z0-9._]{1,40})\/(?:p|reel|reels|tv)\//i,
    );
    if (
      m?.[1] &&
      ![
        "p",
        "reel",
        "reels",
        "tv",
        "stories",
        "share",
        "explore",
        "accounts",
      ].includes(m[1].toLowerCase())
    ) {
      return `@${m[1]}`;
    }
  } else if (platform === "threads") {
    const m = url.match(/threads\.(?:net|com)\/@([a-z0-9._-]+)/i);
    if (m?.[1]) return `@${m[1]}`;
  } else if (platform === "facebook") {
    const m = url.match(
      /(?:facebook\.com|fb\.com)\/([a-z0-9.]{2,50})\/(?:posts|videos|reel|photos)\//i,
    );
    if (
      m?.[1] &&
      ![
        "share",
        "watch",
        "reel",
        "reels",
        "groups",
        "events",
        "story.php",
        "permalink.php",
        "profile.php",
        "photo.php",
      ].includes(m[1].toLowerCase())
    ) {
      return m[1];
    }
  } else if (platform === "reddit") {
    const m = url.match(/reddit\.com\/(r|u|user)\/([a-z0-9_-]+)/i);
    if (m?.[1] && m?.[2]) {
      const prefix = m[1].toLowerCase() === "r" ? "r" : "u";
      return `${prefix}/${m[2]}`;
    }
  } else if (platform === "bandcamp") {
    const m = url.match(/https?:\/\/([a-z0-9-]+)\.bandcamp\.com(?:[/?#]|$)/i);
    if (
      m?.[1] &&
      !["www", "daily", "bandcamp", "m", "f4", "t4"].includes(
        m[1].toLowerCase(),
      )
    ) {
      return m[1];
    }
  }
  return "";
}

export function extractAuthorFromTitle(title, platform) {
  const raw = String(title || "").trim();
  if (!raw) return "";

  if (platform === "threads") {
    const m = raw.match(/^@([a-z0-9._-]+)(?:\s*:|\s+-\s+Threads\s+Post)/i);
    if (m?.[1]) return `@${m[1]}`;
  } else if (platform === "instagram") {
    const m = raw.match(/^@([a-z0-9._-]+)\s*-\s*Instagram\s+/i);
    if (m?.[1]) return `@${m[1]}`;
  } else if (platform === "twitter") {
    const m1 = raw.match(/^@([a-z0-9_]{1,30})\s*-\s*Tweet\b/i);
    if (m1?.[1]) return `@${m1[1]}`;
    const m2 = raw.match(/\(@([a-z0-9_]{1,30})\)\s*$/i);
    if (m2?.[1]) return `@${m2[1]}`;
  } else if (
    platform === "spotify" ||
    platform === "applemusic" ||
    platform === "bandcamp" ||
    (platform === "youtube" && /\(playlist\)/i.test(raw))
  ) {
    const sepIdx = raw.indexOf(" - ");
    if (sepIdx > 0) {
      const candidate = raw.slice(0, sepIdx).trim();
      if (candidate && !isGenericAuthor(candidate)) {
        return candidate;
      }
    }
  }
  return "";
}

async function fetchTikTokMetadata(url, fetchImpl = scraperFetch) {
  if (!url || typeof url !== "string") return null;
  const cacheKey = url.trim();
  const cached = getCachedMeta(_tiktokMetaCache, cacheKey);
  if (cached !== undefined) return cached;

  let author = "";
  let title = "";

  // 1. Primary: TikWM API (handles vt.tiktok.com / vm.tiktok.com / tiktok.com/t/ & canonical URLs)
  try {
    const res = await fetchImpl(
      {
        url: `https://www.tikwm.com/api/?url=${encodeURIComponent(cacheKey)}`,
        headers: { Accept: "application/json" },
        rawResponse: true,
      },
      "TikTok Meta (TikWM)",
    );
    let data = res?.data ?? res;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch (_) {
        data = null;
      }
    }
    if (data && data.code === 0 && data.data && typeof data.data === "object") {
      const uid = String(
        data.data.author?.unique_id || data.data.author?.nickname || "",
      ).trim();
      if (uid && !isGenericAuthor(uid)) {
        author = uid.startsWith("@") ? uid : `@${uid}`;
      }
      const cap = String(data.data.title || "").replace(/\s+/g, " ").trim();
      if (cap && !isGenericTitle(cap, "tiktok")) {
        title = cap;
      }
    }
  } catch (_) {}

  // 2. Fallback: Direct TikTok redirect & HTML rehydration state
  if (!author || !title) {
    try {
      const res = await fetchImpl(
        {
          url: cacheKey,
          method: "GET",
          headers: {
            Accept:
              "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
          },
          rawResponse: true,
        },
        "TikTok Meta (Page)",
      );
      const finalUrl = res?.headers?.location || res?.url || "";
      if (!author && finalUrl) {
        const fromFinal = extractAuthorFromUrl(finalUrl, "tiktok");
        if (fromFinal) author = fromFinal;
      }
      const html = typeof res?.data === "string" ? res.data : "";
      if (html) {
        if (!author) {
          const uidMatch =
            html.match(/"author"\s*:\s*\{[^}]*"uniqueId"\s*:\s*"([^"]+)"/) ||
            html.match(/"uniqueId"\s*:\s*"([^"]+)"/);
          if (uidMatch?.[1]) {
            const uid = unescapeJsonString(uidMatch[1]).trim();
            if (uid && !isGenericAuthor(uid)) {
              author = uid.startsWith("@") ? uid : `@${uid}`;
            }
          }
        }
        if (!title) {
          const descMatch = html.match(
            /"itemStruct"\s*:\s*\{[\s\S]{0,600}?"desc"\s*:\s*"((?:\\.|[^"\\])*)"/,
          ) || html.match(/"desc"\s*:\s*"((?:\\.|[^"\\]){2,400})"/);
          if (descMatch?.[1]) {
            const cap = unescapeJsonString(descMatch[1])
              .replace(/\s+/g, " ")
              .trim();
            if (cap && !isGenericTitle(cap, "tiktok")) {
              title = cap;
            }
          }
        }
      }
    } catch (_) {}
  }

  const meta = author || title ? { author, title } : null;
  setCachedMeta(_tiktokMetaCache, cacheKey, meta);
  return meta;
}

async function fetchPixivMetadata(url, fetchImpl = scraperFetch) {
  if (!url || typeof url !== "string") return null;
  const idMatch = url.match(/artworks\/(\d+)/) || url.match(/illust_id=(\d+)/);
  if (!idMatch?.[1]) return null;
  const illustId = idMatch[1];

  const cached = getCachedMeta(_pixivMetaCache, illustId);
  if (cached !== undefined) return cached;

  let meta = null;
  try {
    const res = await fetchImpl(
      {
        url: `https://www.pixiv.net/ajax/illust/${illustId}?lang=en`,
        headers: { Referer: "https://www.pixiv.net/", Accept: "application/json" },
        rawResponse: true,
      },
      "Pixiv Meta",
    );
    let data = res?.data ?? res;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch (_) {
        data = null;
      }
    }
    const body = data && !data.error ? data.body : null;
    if (body && typeof body === "object") {
      const author = String(body.userName || body.userAccount || "").trim();
      const title = String(body.illustTitle || body.title || "").trim();
      if (author || title) {
        meta = { author, title };
      }
    }
  } catch (_) {}

  setCachedMeta(_pixivMetaCache, illustId, meta);
  return meta;
}

const MOBILE_SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 16_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Mobile/15E148 Safari/604.1";
const FB_CRAWLER_UA =
  "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)";

export async function fetchInstagramEmbedMetadata(
  url,
  fetchImpl = scraperFetch,
) {
  if (!url || typeof url !== "string") return null;
  let targetUrl = url.trim();
  let codeMatch = targetUrl.match(/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);

  // Resolve Instagram /share/ links to obtain canonical shortcode
  if (!codeMatch && /instagram\.com\/share\//i.test(targetUrl)) {
    try {
      const redir = await fetchImpl(
        {
          url: targetUrl,
          method: "GET",
          headers: { "User-Agent": MOBILE_SAFARI_UA },
          rawResponse: true,
        },
        "Instagram Share Redirect",
      );
      const finalUrl = redir?.headers?.location || redir?.url || "";
      if (finalUrl) {
        targetUrl = finalUrl;
        codeMatch = targetUrl.match(/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
      }
    } catch (_) {}
  }

  if (!codeMatch?.[1]) return null;
  const code = codeMatch[1];

  const cached = getCachedMeta(_instagramMetaCache, code);
  if (cached !== undefined) return cached;

  let author = "";
  let rawUsername = "";
  let title = "";

  // 1. Primary: /embed/captioned/ with Mobile Safari UA (Desktop Chrome UA receives an empty JS shell)
  try {
    const res = await fetchImpl(
      {
        url: `https://www.instagram.com/p/${code}/embed/captioned/`,
        headers: {
          "User-Agent": MOBILE_SAFARI_UA,
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
        },
        rawResponse: true,
      },
      "Instagram Embed Meta",
    );
    const html = typeof res?.data === "string" ? res.data : "";
    if (html) {
      const userMatch =
        html.match(/class="UsernameText"[^>]*>([^<]+)</i) ||
        html.match(/"username"\s*:\s*"([A-Za-z0-9._]+)"/);
      if (userMatch?.[1]) {
        const u = decodeHtmlBasic(userMatch[1]).trim();
        if (u && !isGenericAuthor(u)) {
          rawUsername = u.replace(/^@+/, "");
          author = `@${rawUsername}`;
        }
      }
      const capMatch =
        html.match(
          /class="Caption"[^>]*>([\s\S]*?)<div class="CaptionComments"/i,
        ) || html.match(/class="Caption"[^>]*>([\s\S]*?)<\/div>/i);
      if (capMatch?.[1]) {
        let cleaned = decodeHtmlBasic(
          capMatch[1]
            .replace(/<a[^>]*class="CaptionUsername"[^>]*>[\s\S]*?<\/a>/i, "")
            .replace(/<br\s*\/?>/gi, " ")
            .replace(/<[^>]+>/g, " "),
        )
          .replace(/\s+/g, " ")
          .trim();
        if (
          rawUsername &&
          cleaned.toLowerCase().startsWith(rawUsername.toLowerCase() + " ")
        ) {
          cleaned = cleaned.slice(rawUsername.length).trim();
        }
        if (cleaned && !isGenericTitle(cleaned, "instagram")) {
          title = cleaned;
        }
      }
    }
  } catch (_) {}

  // 2. Fallback: canonical /p/{code}/ with facebookexternalhit UA (exposes og:title, og:description & JSON username)
  if (!author || !title) {
    try {
      const res = await fetchImpl(
        {
          url: `https://www.instagram.com/p/${code}/`,
          headers: {
            "User-Agent": FB_CRAWLER_UA,
            Accept: "text/html,application/xhtml+xml",
            "Accept-Language": "en-US,en;q=0.9",
          },
          rawResponse: true,
        },
        "Instagram OG Meta",
      );
      const html = typeof res?.data === "string" ? res.data : "";
      if (html) {
        const ogTitleMatch =
          html.match(
            /<meta[^>]+(?:property|name)=["']og:title["'][^>]+content=["']([^"']+)["']/i,
          ) ||
          html.match(
            /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:title["']/i,
          );
        const ogDescMatch =
          html.match(
            /<meta[^>]+(?:property|name)=["']og:description["'][^>]+content=["']([^"']+)["']/i,
          ) ||
          html.match(
            /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:description["']/i,
          );

        const ogTitle = ogTitleMatch?.[1]
          ? decodeHtmlBasic(ogTitleMatch[1]).trim()
          : "";
        const ogDesc = ogDescMatch?.[1]
          ? decodeHtmlBasic(ogDescMatch[1]).trim()
          : "";

        if (!author) {
          const jsonUser = html.match(/"username"\s*:\s*"([A-Za-z0-9._]+)"/);
          const descUser = ogDesc.match(
            /(?:-|—)\s+([A-Za-z0-9._]+)\s+on\s+[A-Z][a-z]+\s+\d+/i,
          );
          const u = (jsonUser?.[1] || descUser?.[1] || "").trim();
          if (u && !isGenericAuthor(u)) {
            rawUsername = u.replace(/^@+/, "");
            author = `@${rawUsername}`;
          }
        }

        if (!title) {
          let cap = "";
          const fromOgTitle = ogTitle.match(
            /on Instagram:\s*["“]([\s\S]*?)["”]?\s*$/i,
          );
          if (fromOgTitle?.[1]) {
            cap = fromOgTitle[1].replace(/["”]+$/, "").trim();
          } else {
            const fromOgDesc = ogDesc.match(
              /:\s*["“]([\s\S]*?)["”]?\s*\.?\s*$/,
            );
            if (fromOgDesc?.[1]) {
              cap = fromOgDesc[1].replace(/["”]+$/, "").trim();
            }
          }
          if (cap && !isGenericTitle(cap, "instagram")) {
            title = cap;
          }
        }
      }
    } catch (_) {}
  }

  const meta = author || title ? { author, title } : null;
  setCachedMeta(_instagramMetaCache, code, meta);
  return meta;
}

async function fetchBandcampMetaAuthor(url, fetchImpl = scraperFetch) {
  if (!url || typeof url !== "string") return "";
  try {
    const res = await fetchImpl(
      {
        url,
        headers: { Accept: "text/html,application/xhtml+xml" },
        rawResponse: true,
      },
      "Bandcamp Meta",
    );
    const html = typeof res?.data === "string" ? res.data : "";
    if (!html) return "";
    const metaTitle =
      html.match(/<meta\s+name="title"\s+content="([^"]+)"/i) ||
      html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i);
    if (metaTitle?.[1]) {
      const decoded = decodeHtmlBasic(metaTitle[1]);
      const byIdx = decoded.lastIndexOf(", by ");
      if (byIdx !== -1) {
        const artist = decoded.slice(byIdx + 5).trim();
        if (artist && !isGenericAuthor(artist)) return artist;
      }
    }
  } catch (_) {}
  return "";
}

async function resolveRedditShortMetadata(url, fetchImpl = scraperFetch) {
  if (!url || typeof url !== "string") return null;
  if (!/(?:redd\.it\/|reddit\.com\/r\/[^/]+\/s\/)/i.test(url)) return null;
  try {
    const res = await fetchImpl(
      { url, method: "GET", rawResponse: true },
      "Reddit Redirect",
    );
    const finalUrl = res?.headers?.location || res?.url || "";
    if (!finalUrl) return null;
    const author = extractAuthorFromUrl(finalUrl, "reddit");
    let title = "";
    const slugMatch = finalUrl.match(/comments\/[^/]+\/([^/?#]+)/i);
    if (slugMatch?.[1]) {
      try {
        title = decodeURIComponent(slugMatch[1].replace(/_/g, " ")).trim();
      } catch (_) {
        title = slugMatch[1].replace(/_/g, " ").trim();
      }
    }
    return author || title ? { author, title } : null;
  } catch (_) {
    return null;
  }
}

async function fetchYouTubeOEmbedAuthor(url, fetchImpl = scraperFetch) {
  if (!url || typeof url !== "string") return "";
  try {
    const oeRes = await fetchImpl(
      {
        url: `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`,
        rawResponse: true,
      },
      "YouTube oEmbed",
    );
    let oeData = oeRes?.data ?? oeRes;
    if (typeof oeData === "string") {
      try {
        oeData = JSON.parse(oeData);
      } catch (_) {
        oeData = null;
      }
    }
    if (oeData && typeof oeData === "object") {
      const handleMatch = String(oeData.author_url || "").match(
        /\/@([^/?#]+)/,
      );
      if (handleMatch?.[1]) return `@${handleMatch[1]}`;
      if (oeData.author_name) return String(oeData.author_name).trim();
    }
  } catch (_) {}
  return "";
}

export async function enrichScrapeAuthor(
  res,
  url,
  platform,
  { fetchImpl = scraperFetch } = {},
) {
  if (!res?.status || !res?.result) return res;

  const targetUrl = res.result.sourceUrl || url;
  const needAuthor = isGenericAuthor(res.result.author);
  const needTitle = isGenericTitle(res.result.title, platform);

  if (!needAuthor && !needTitle) return res;

  let derivedAuthor = needAuthor
    ? extractAuthorFromUrl(targetUrl, platform) ||
      extractAuthorFromTitle(res.result.title, platform)
    : "";
  let derivedTitle = "";

  if (platform === "tiktok" && (needAuthor && !derivedAuthor || needTitle)) {
    const ttMeta = await fetchTikTokMetadata(targetUrl, fetchImpl);
    if (ttMeta) {
      if (needAuthor && !derivedAuthor && ttMeta.author) {
        derivedAuthor = ttMeta.author;
      }
      if (needTitle && ttMeta.title) {
        derivedTitle = ttMeta.title;
      }
    }
  } else if (platform === "youtube" && needAuthor && !derivedAuthor) {
    derivedAuthor = await fetchYouTubeOEmbedAuthor(targetUrl, fetchImpl);
  } else if (platform === "pixiv" && (needAuthor && !derivedAuthor || needTitle)) {
    const pxMeta = await fetchPixivMetadata(targetUrl, fetchImpl);
    if (pxMeta) {
      if (needAuthor && !derivedAuthor && pxMeta.author) {
        derivedAuthor = pxMeta.author;
      }
      if (needTitle && pxMeta.title) {
        derivedTitle = pxMeta.title;
      }
    }
  } else if (platform === "instagram" && (needAuthor && !derivedAuthor || needTitle)) {
    const igMeta = await fetchInstagramEmbedMetadata(targetUrl, fetchImpl);
    if (igMeta) {
      if (needAuthor && !derivedAuthor && igMeta.author) {
        derivedAuthor = igMeta.author;
      }
      if (needTitle && igMeta.title) {
        derivedTitle = igMeta.title;
      }
    }
  } else if (platform === "bandcamp" && needAuthor && !derivedAuthor) {
    derivedAuthor = await fetchBandcampMetaAuthor(targetUrl, fetchImpl);
  } else if (platform === "reddit" && (needAuthor && !derivedAuthor || needTitle)) {
    const rdMeta = await resolveRedditShortMetadata(targetUrl, fetchImpl);
    if (rdMeta) {
      if (needAuthor && !derivedAuthor && rdMeta.author) {
        derivedAuthor = rdMeta.author;
      }
      if (needTitle && rdMeta.title) {
        derivedTitle = rdMeta.title;
      }
    }
  }

  if (needAuthor && derivedAuthor && !isGenericAuthor(derivedAuthor)) {
    res.result.author = derivedAuthor;
  }
  if (needTitle && derivedTitle && !isGenericTitle(derivedTitle, platform)) {
    res.result.title = derivedTitle;
  }

  return res;
}

export const enrichScrapeMetadata = enrichScrapeAuthor;

function rememberScrapeResult(res) {
  if (res?.status && res?.result && typeof window !== "undefined") {
    window.__moriLastScrapeResult = res.result;
  }
  return res;
}

export function extractTweetId(url) {
  if (!url || typeof url !== "string") return null;
  const match = url.match(/status(?:es)?\/(\d+)/i);
  return match ? match[1] : null;
}

export function toTwitterOrigImageUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return rawUrl;
  if (rawUrl.includes("pbs.twimg.com")) {
    try {
      const u = new URL(rawUrl);
      u.searchParams.set("name", "orig");
      return u.toString();
    } catch (_) {}
  }
  return rawUrl;
}

export async function resolveTwitterShortUrl(url, fetchImpl = scraperFetch) {
  if (!url || typeof url !== "string") return url;
  if (!/(?:^|[/.])t\.co\/[a-z0-9]+/i.test(url)) return url;
  try {
    const res = await fetchImpl(
      { url, method: "GET", rawResponse: true },
      "Twitter Short URL",
    );
    const direct = res?.headers?.location || res?.url || "";
    if (direct && extractTweetId(direct)) return direct;
    const html = typeof res?.data === "string" ? res.data : "";
    if (html) {
      const m =
        html.match(/URL=(https?:\/\/[^"'\s>]+)/i) ||
        html.match(/location\.replace\(["'](https?:\/\/[^"']+)["']\)/i);
      if (m?.[1] && extractTweetId(m[1])) return m[1];
    }
  } catch (_) {}
  return url;
}

async function fetchFxTwitterTweet(tweetId, fetchImpl = scraperFetch) {
  if (!tweetId) return null;
  const cached = getCachedMeta(_fxTwitterCache, tweetId);
  if (cached !== undefined) {
    return cached;
  }
  try {
    const res = await fetchImpl(
      {
        url: `https://api.fxtwitter.com/status/${tweetId}`,
        rawResponse: true,
      },
      "FxTwitter Direct",
    );
    let data = res?.data ?? res;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch (_) {
        data = null;
      }
    }
    const tweet = data?.tweet || null;
    if (tweet) {
      setCachedMeta(_fxTwitterCache, tweetId, tweet);
    }
    return tweet;
  } catch (err) {
    console.warn("[Mori] FxTwitter lookup warning:", err);
    return null;
  }
}

export function buildFxTwitterPayload(tweet, originalUrl, tweetId) {
  if (!tweet) return null;
  const mediaObj = tweet.media || tweet.quote?.media || null;
  const rawList =
    Array.isArray(mediaObj?.all) && mediaObj.all.length > 0
      ? mediaObj.all
      : [
          ...(Array.isArray(mediaObj?.photos) ? mediaObj.photos : []),
          ...(Array.isArray(mediaObj?.videos) ? mediaObj.videos : []),
        ];

  if (rawList.length === 0) return null;

  const downloads = [];
  const photoItems = [];
  const seenUrls = new Set();
  let photoCount = 0;
  let videoCount = 0;

  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const itemType = String(item.type || "").toLowerCase();

    if (
      itemType === "photo" ||
      (!itemType && item.url && item.url.includes("pbs.twimg.com"))
    ) {
      if (!item.url) continue;
      const origUrl = toTwitterOrigImageUrl(item.url);
      if (seenUrls.has(origUrl)) continue;
      seenUrls.add(origUrl);
      const photoEntry = {
        type: "PHOTO",
        url: origUrl,
        thumbnail: item.url,
        isMirror: false,
      };
      downloads.push(photoEntry);
      photoItems.push(photoEntry);
      photoCount++;
    } else if (itemType === "video" || itemType === "gif") {
      videoCount++;
      const variants = Array.isArray(item.variants)
        ? item.variants
            .filter(
              (v) =>
                v &&
                v.url &&
                (!v.content_type || v.content_type.includes("video/mp4")),
            )
            .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))
        : [];

      if (variants.length > 0) {
        let addedForVideo = 0;
        for (const v of variants) {
          if (seenUrls.has(v.url)) continue;
          seenUrls.add(v.url);
          const resMatch = v.url.match(/\/vid\/(?:avc1\/)?(\d+x\d+)\//i);
          const label = resMatch
            ? resMatch[1].toLowerCase()
            : itemType === "gif"
              ? "GIF (MP4)"
              : addedForVideo === 0
                ? "HD"
                : "SD";
          downloads.push({
            type: label,
            url: v.url,
            thumbnail: item.thumbnail_url || null,
            isMirror: addedForVideo > 0,
          });
          addedForVideo++;
        }
      } else if (item.url && !seenUrls.has(item.url)) {
        seenUrls.add(item.url);
        downloads.push({
          type: itemType === "gif" ? "GIF (MP4)" : "MP4",
          url: item.url,
          thumbnail: item.thumbnail_url || null,
          isMirror: false,
        });
      }
    }
  }

  if (downloads.length === 0) return null;

  const cleanText = String(tweet.text || "")
    .replace(/https:\/\/t\.co\/\S+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const handle = tweet.author?.screen_name
    ? `@${tweet.author.screen_name}`
    : "";
  const authorName = tweet.author?.name || "";
  const rawTitle =
    cleanText ||
    (authorName && handle
      ? `${authorName} (${handle})`
      : handle
        ? `${handle} - Tweet`
        : `Tweet (${tweetId})`);
  const title =
    rawTitle.length > 180 ? rawTitle.substring(0, 177) + "..." : rawTitle;
  const thumbnail =
    downloads[0]?.thumbnail ||
    downloads[0]?.url ||
    tweet.media?.mosaic?.formats?.jpeg ||
    null;

  return {
    photoCount,
    videoCount,
    photoItems,
    caption: cleanText,
    authorName,
    author: handle || authorName,
    response: {
      status: true,
      result: {
        title,
        author: handle || authorName,
        thumbnail,
        downloads,
        sourceUrl: originalUrl,
      },
    },
  };
}

async function fetchBundleText() {
  const urls = [
    "js/scrapers/bundle.js",
    "/js/scrapers/bundle.js",
    "./js/scrapers/bundle.js",
    "file:///android_asset/public/js/scrapers/bundle.js",
  ];
  for (const u of urls) {
    try {
      const res = await fetch(u);
      if (res.ok) return res.text();
    } catch (_) {}
  }
  // XHR fallback (Android WebView edge cases)
  if (typeof XMLHttpRequest !== "undefined") {
    for (const u of urls) {
      const text = await new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open("GET", u, true);
        xhr.onload = () => (xhr.status === 200 || (xhr.status === 0 && xhr.responseText)) ? resolve(xhr.responseText) : resolve(null);
        xhr.onerror = () => resolve(null);
        xhr.send();
      });
      if (text) return text;
    }
  }
  throw new Error("[Mori] Could not load scrapers/bundle.js");
}

async function loadCoreScrapers() {
  if (_corePromise) return _corePromise;
  _corePromise = (async () => {
    try {
      const scriptText = await fetchBundleText();
      const fn = new Function(
        scriptText +
          "\nreturn typeof __MoriCoreScrapers !== 'undefined' ? __MoriCoreScrapers : (typeof window !== 'undefined' ? window.__MoriCoreScrapers : null);"
      );
      const mod = fn();

      if (!mod) throw new Error("[Mori] Failed to instantiate core scraper modules.");

      window.__MoriCoreScrapers = mod;
      return mod;
    } catch (e) {
      console.error("[Mori] Fatal init error:", e);
      if (typeof window.showFatalErrorModal === "function") {
        window.showFatalErrorModal(e.message || String(e));
      }
      throw e;
    }
  })();
  return _corePromise;
}

export async function scrapeTikTokViaTikWM(url, fetchImpl = scraperFetch) {
  if (!url || typeof url !== "string") return null;
  const cleanUrl = url.trim();
  const normUrl = (u) => {
    if (!u || typeof u !== "string") return "";
    const trimmed = u.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      return trimmed;
    }
    if (trimmed.startsWith("//")) return `https:${trimmed}`;
    if (trimmed.startsWith("/")) return `https://www.tikwm.com${trimmed}`;
    return trimmed;
  };

  try {
    const res = await fetchImpl(
      {
        url: `https://www.tikwm.com/api/?hd=1&url=${encodeURIComponent(cleanUrl)}`,
        headers: { Accept: "application/json" },
        rawResponse: true,
      },
      "TikWM Scraper",
    );
    let data = res?.data ?? res;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch (_) {
        data = null;
      }
    }
    if (!data || data.code !== 0 || !data.data) return null;
    const d = data.data;

    const uid = d.author?.unique_id || d.author?.nickname || "";
    const author =
      uid && !isGenericAuthor(uid)
        ? String(uid).startsWith("@")
          ? String(uid).trim()
          : `@${String(uid).trim()}`
        : extractAuthorFromUrl(cleanUrl, "tiktok") || "TikTok User";

    const rawTitle = String(d.title || "").replace(/\s+/g, " ").trim();
    const title =
      rawTitle && !isGenericTitle(rawTitle, "tiktok")
        ? rawTitle
        : "TikTok Content";

    const thumbnail = normUrl(d.cover || d.origin_cover || d.ai_dynamic_cover);
    const downloads = [];

    if (Array.isArray(d.images) && d.images.length > 0) {
      d.images.forEach((img) => {
        const imgUrl = normUrl(img);
        if (imgUrl) {
          downloads.push({
            type: "PHOTO",
            url: imgUrl,
            thumbnail: imgUrl,
            isMirror: false,
          });
        }
      });
    } else {
      const hdUrl = normUrl(d.hdplay);
      const sdUrl = normUrl(d.play);
      const hdSize = Number(d.hd_size) > 0 ? Number(d.hd_size) : 0;
      const sdSize = Number(d.size) > 0 ? Number(d.size) : 0;

      if (hdUrl) {
        downloads.push({
          type: "1080p",
          url: hdUrl,
          isMirror: false,
          ...(hdSize > 0 ? { size: hdSize } : {}),
        });
      }
      if (sdUrl && sdUrl !== hdUrl) {
        downloads.push({
          type: "720p",
          url: sdUrl,
          isMirror: false,
          ...(sdSize > 0 ? { size: sdSize } : {}),
        });
      }
    }

    const musicUrl = normUrl(d.music);
    if (musicUrl) {
      downloads.push({
        type: "MP3",
        url: musicUrl,
        isMirror: false,
      });
    }

    if (downloads.length === 0) return null;

    // Seed metadata cache to avoid redundant lookups
    setCachedMeta(_tiktokMetaCache, cleanUrl, {
      author: !isGenericAuthor(author) ? author : "",
      title: !isGenericTitle(title, "tiktok") ? title : "",
    });

    return {
      status: true,
      result: {
        title,
        author,
        thumbnail,
        downloads,
        sourceUrl: cleanUrl,
      },
    };
  } catch (_) {
    return null;
  }
}

export async function scrapeTikTok(url, ...rest) {
  const selected = _selectedTikTokSource;
  if (selected === "tiktokio") {
    _selectedTikTokSource = null;
    // Server 1: Use TikWM directly (tiktokio.com/api/v1/tk/html is currently broken)
    const tikwmRes = await scrapeTikTokViaTikWM(url);
    if (tikwmRes?.status) {
      return rememberScrapeResult(tikwmRes);
    }
    // Automatic fallback to TikDownloader if TikWM fails
    const coreMod = await loadCoreScrapers();
    coreMod.setTikTokSource("tikdownloader");
    const fallbackRes = await coreMod.scrapeTikTok(url, ...rest);
    return rememberScrapeResult(
      await enrichScrapeAuthor(fallbackRes, url, "tiktok"),
    );
  }

  if (selected === "tikdownloader") {
    _selectedTikTokSource = null;
    const coreMod = await loadCoreScrapers();
    coreMod.setTikTokSource("tikdownloader");
    const res = await coreMod.scrapeTikTok(url, ...rest);
    if (res?.status) {
      return rememberScrapeResult(await enrichScrapeAuthor(res, url, "tiktok"));
    }
    // Graceful fallback to TikWM if TikDownloader fails/rate-limits
    const tikwmFallback = await scrapeTikTokViaTikWM(url);
    if (tikwmFallback?.status) {
      return rememberScrapeResult(tikwmFallback);
    }
    return res;
  }

  const res = await (await loadCoreScrapers()).scrapeTikTok(url, ...rest);
  return rememberScrapeResult(await enrichScrapeAuthor(res, url, "tiktok"));
}

export function setTikTokSource(source, ...rest) {
  _selectedTikTokSource = source ?? null;
  loadCoreScrapers().then((m) => m.setTikTokSource(source, ...rest));
}

export async function scrapeYouTube(url, ...rest) {
  const res = await (await loadCoreScrapers()).scrapeYouTube(url, ...rest);
  return rememberScrapeResult(await enrichScrapeAuthor(res, url, "youtube"));
}
export function setYouTubeSource(...args) { loadCoreScrapers().then((m) => m.setYouTubeSource(...args)); }

export async function scrapeInstagram(url, ...rest) {
  const res = await (await loadCoreScrapers()).scrapeInstagram(url, ...rest);
  return rememberScrapeResult(await enrichScrapeAuthor(res, url, "instagram"));
}
export function setInstagramSource(...args) { loadCoreScrapers().then((m) => m.setInstagramSource(...args)); }

export function setTwitterSource(source, ...rest) {
  _selectedTwitterSource = source ?? null;
  loadCoreScrapers().then((m) => m.setTwitterSource(source, ...rest));
}

export async function scrapeTwitter(url, ...rest) {
  const targetUrl = await resolveTwitterShortUrl(url);
  const tweetId = extractTweetId(targetUrl);
  const selectedSource = _selectedTwitterSource;

  // Detect photo-only tweets via FxTwitter directly so users don't get prompted to pick
  // between video-only TVD / SaveTWT servers or wait for them to fail in preset/batch/share modes.
  if (tweetId) {
    const tweet = await fetchFxTwitterTweet(tweetId);
    const fx = buildFxTwitterPayload(tweet, targetUrl, tweetId);
    if (fx && fx.photoCount > 0 && fx.videoCount === 0) {
      _selectedTwitterSource = null;
      return rememberScrapeResult(fx.response);
    }
  }

  const c = await loadCoreScrapers();
  if (selectedSource) {
    c.setTwitterSource(selectedSource);
    _selectedTwitterSource = null;
  } else {
    c.setTwitterSource(null);
  }

  let res = await c.scrapeTwitter(targetUrl, ...rest);

  // If caller still needs to prompt the user for video server selection, pass through
  if (res && res.requireSource) {
    return res;
  }

  if (
    res &&
    res.status &&
    Array.isArray(res.result?.downloads) &&
    res.result.downloads.length > 0
  ) {
    // Enrich mixed photo+video tweets (TVD/SaveTWT drop photos when video is present),
    // upgrade any low-res pbs.twimg.com photo URLs to name=orig, and ensure clean caption & author handle.
    if (tweetId) {
      const tweet = await fetchFxTwitterTweet(tweetId);
      const fx = buildFxTwitterPayload(tweet, targetUrl, tweetId);
      if (fx) {
        if (isGenericAuthor(res.result.author) && fx.author) {
          res.result.author = fx.author;
        }
        if (fx.caption) {
          const curTitle = String(res.result.title || "").trim();
          const hasAuthorPrefix =
            fx.authorName &&
            curTitle
              .toLowerCase()
              .startsWith(`${fx.authorName.toLowerCase()} - `);
          if (isGenericTitle(curTitle, "twitter") || hasAuthorPrefix) {
            res.result.title =
              fx.caption.length > 180
                ? fx.caption.substring(0, 177) + "..."
                : fx.caption;
          }
        } else if (isGenericTitle(res.result.title, "twitter") && fx.response?.result?.title) {
          res.result.title = fx.response.result.title;
        }
        if (fx.photoItems.length > 0) {
          const existingByBase = new Map();
          for (const d of res.result.downloads) {
            const base = String(d?.url || "").split("?")[0].toLowerCase();
            if (base && !existingByBase.has(base)) {
              existingByBase.set(base, d);
            }
          }
          for (const photo of fx.photoItems) {
            const base = photo.url.split("?")[0].toLowerCase();
            const existing = existingByBase.get(base);
            if (!existing) {
              existingByBase.set(base, photo);
              res.result.downloads.push(photo);
            } else if (
              typeof existing.url === "string" &&
              existing.url.includes("pbs.twimg.com") &&
              !/[?&]name=orig\b/i.test(existing.url)
            ) {
              existing.url = photo.url;
            }
          }
        }
      }
    }
    return rememberScrapeResult(await enrichScrapeAuthor(res, targetUrl, "twitter"));
  }

  // Fallback to FxTwitter Direct when TVD/SaveTWT fail on videos/GIFs.
  if (tweetId) {
    const tweet = await fetchFxTwitterTweet(tweetId);
    const fx = buildFxTwitterPayload(tweet, targetUrl, tweetId);
    if (fx?.response?.status) {
      return rememberScrapeResult(fx.response);
    }
  }

  return res;
}

export async function scrapeSpotify(url, ...rest) {
  const res = await (await loadCoreScrapers()).scrapeSpotify(url, ...rest);
  return rememberScrapeResult(await enrichScrapeAuthor(res, url, "spotify"));
}
export function setSpotifySource(...args) { loadCoreScrapers().then((m) => m.setSpotifySource(...args)); }

export async function scrapeBilibili(url, ...rest) {
  const res = await (await loadCoreScrapers()).scrapeBilibili(url, ...rest);
  return rememberScrapeResult(await enrichScrapeAuthor(res, url, "bilibili"));
}
export async function scrapePixiv(url, ...rest) {
  const res = await (await loadCoreScrapers()).scrapePixiv(url, ...rest);
  return rememberScrapeResult(await enrichScrapeAuthor(res, url, "pixiv"));
}
export async function scrapeRedNote(url, ...rest) {
  const res = await (await loadCoreScrapers()).scrapeRedNote(url, ...rest);
  return rememberScrapeResult(await enrichScrapeAuthor(res, url, "rednote"));
}

export async function scrapeDouyin(url, ...rest) {
  const originalUrl = url;
  let targetUrl = url;

  if (typeof url === "string" && (url.includes("v.douyin.com") || url.includes("/share/slides/"))) {
    try {
      let resolvedUrl = url;
      if (url.includes("v.douyin.com")) {
        const fetchRes = await scraperFetch(
          {
            url,
            method: "GET",
            headers: {
              "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 16_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Mobile/15E148 Safari/604.1",
              Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            },
            rawResponse: true,
          },
          "Douyin Resolver"
        );
        if (fetchRes?.url) resolvedUrl = fetchRes.url;
      }
      const slidesMatch = resolvedUrl.match(new RegExp("share/slides/([0-9]{15,22})", "i"));
      if (slidesMatch?.[1]) {
        targetUrl = "https://www.iesdouyin.com/share/video/" + slidesMatch[1] + "/";
      } else if (resolvedUrl && resolvedUrl !== url) {
        targetUrl = resolvedUrl;
      }
    } catch (e) {
      console.warn("[Mori] Douyin resolver warning:", e);
    }
  }

  const c = await loadCoreScrapers();
  let res;
  try {
    res = await c.scrapeDouyin(targetUrl, ...rest);
    if (!res || !res.status) {
      await new Promise((r) => setTimeout(r, 400));
      res = await c.scrapeDouyin(targetUrl, ...rest);
    }
  } catch (err) {
    await new Promise((r) => setTimeout(r, 400));
    res = await c.scrapeDouyin(targetUrl, ...rest);
  }

  if (res) {
    if (res.result) res.result.sourceUrl = originalUrl;
    if (res.data) res.data.sourceUrl = originalUrl;
    res.sourceUrl = originalUrl;
  }
  return rememberScrapeResult(await enrichScrapeAuthor(res, originalUrl, "douyin"));
}

export async function scrapeThreads(url, ...rest) {
  const res = await (await loadCoreScrapers()).scrapeThreads(url, ...rest);
  return rememberScrapeResult(await enrichScrapeAuthor(res, url, "threads"));
}
export async function scrapePinterest(url, ...rest) {
  const res = await (await loadCoreScrapers()).scrapePinterest(url, ...rest);
  return rememberScrapeResult(await enrichScrapeAuthor(res, url, "pinterest"));
}
export async function scrapeAppleMusic(url, ...rest) {
  const res = await (await loadCoreScrapers()).scrapeAppleMusic(url, ...rest);
  return rememberScrapeResult(await enrichScrapeAuthor(res, url, "applemusic"));
}
export async function scrapeFacebook(url, ...rest) {
  const res = await (await loadCoreScrapers()).scrapeFacebook(url, ...rest);
  return rememberScrapeResult(await enrichScrapeAuthor(res, url, "facebook"));
}
export async function scrapeBandcamp(url, ...rest) {
  const res = await (await loadCoreScrapers()).scrapeBandcamp(url, ...rest);
  return rememberScrapeResult(await enrichScrapeAuthor(res, url, "bandcamp"));
}
export async function scrapeReddit(url, ...rest) {
  const res = await (await loadCoreScrapers()).scrapeReddit(url, ...rest);
  return rememberScrapeResult(await enrichScrapeAuthor(res, url, "reddit"));
}
export async function scrapeTeraBox(url, ...rest) {
  const res = await (await loadCoreScrapers()).scrapeTeraBox(url, ...rest);
  return rememberScrapeResult(await enrichScrapeAuthor(res, url, "terabox"));
}
