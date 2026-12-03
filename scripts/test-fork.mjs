import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  resolveExtension,
  sanitizeAuthor,
  sanitizeTitle,
  detectPlatform,
  detectPlatformFolder,
  generateFileName,
  previewFileName,
  resolveUniqueFileName,
  releaseReservedFileName,
} from "../public/js/downloader/filename.js";
import {
  HISTORY_FILTER_I18N,
  classifyHistoryRecord,
  filterHistoryItems,
} from "../public/js/ui/historyFilter.js";
import { SUPPORTED_LANGS, translations } from "../public/js/i18n/index.js";

const root = process.cwd();

function withMockLocalStorage(initial, fn) {
  const store = new Map(Object.entries(initial || {}));
  const prev = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
  try {
    return fn(store);
  } finally {
    if (prev === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prev;
  }
}

test("filename.js: resolveExtension handles Twitter ?format=png/webp and GIF (MP4)", () => {
  assert.equal(
    resolveExtension("PHOTO", "https://pbs.twimg.com/media/abc?format=png&name=orig"),
    "png",
  );
  assert.equal(
    resolveExtension("PHOTO", "https://pbs.twimg.com/media/abc?format=webp&name=orig"),
    "webp",
  );
  assert.equal(
    resolveExtension("PHOTO", "https://pbs.twimg.com/media/abc?format=jpg&name=orig"),
    "jpg",
  );
  assert.equal(
    resolveExtension("GIF (MP4)", "https://video.twimg.com/tweet_video/abc.mp4"),
    "mp4",
  );
});

test("filename.js: sanitizeAuthor and sanitizeTitle preserve slide suffix and avoid duplicate author", () => {
  assert.equal(sanitizeAuthor("UserOne"), "@UserOne");
  assert.equal(sanitizeAuthor("@already"), "@already");
  assert.equal(sanitizeAuthor("TikTok User"), "");
  assert.equal(sanitizeAuthor("Creator"), "");

  assert.equal(
    sanitizeTitle("Cool photo #viral_1", "PHOTO", "UserOne"),
    "Cool photo_1 (@UserOne)",
  );
  assert.equal(
    sanitizeTitle("Cool photo_2", "PHOTO", "UserOne"),
    "Cool photo_2 (@UserOne)",
  );
  assert.equal(
    sanitizeTitle("Post (@userone)_3", "PHOTO", "UserOne"),
    "Post (@userone)_3",
  );
  assert.equal(sanitizeTitle("Clip", "1080p", "TikTok User"), "Clip");
});

test("filename.js: detectPlatform and detectPlatformFolder recognize Twitter mirror domains", () => {
  for (const url of [
    "https://fxtwitter.com/a/status/123",
    "https://vxtwitter.com/a/status/123",
    "https://fixupx.com/a/status/123",
  ]) {
    assert.equal(detectPlatform(url, ""), "Twitter");
    assert.equal(detectPlatformFolder(url, ""), "Twitter");
  }
});

test("filename.js: generateFileName supports {author} token without duplicating author and preserves upstream #21 presets", () => {
  withMockLocalStorage(
    { mori_filename: "custom", mori_filename_custom: "{author}_{title}" },
    () => {
      const sanitized = sanitizeTitle("Cool photo_2", "PHOTO", "UserOne");
      const name = generateFileName(
        sanitized,
        "jpg",
        "https://x.com/UserOne/status/123",
        "https://pbs.twimg.com/media/abc?format=jpg&name=orig",
        "PHOTO",
        "UserOne",
      );
      assert.equal(name, "@UserOne_Cool photo_2.jpg");
    },
  );

  withMockLocalStorage(
    { mori_filename: "custom", mori_filename_custom: "{platform}_{author}_{title}" },
    () => {
      const sanitized = sanitizeTitle("Clip", "1080p", "");
      const name = generateFileName(
        sanitized,
        "mp4",
        "https://tiktok.com/@x/video/1",
        "https://cdn.example/v.mp4",
        "1080p",
        "",
      );
      assert.equal(name, "TikTok_Clip.mp4");
    },
  );

  withMockLocalStorage({ mori_filename: "platform_quality_number" }, () => {
    const name = generateFileName(
      "Clip (@creator)",
      "mp4",
      "https://www.tiktok.com/@a/video/1",
      "https://cdn.example/v.mp4",
      "1080p",
      "creator",
    );
    assert.equal(name, "TikTok_1080p_001.mp4");
  });

  withMockLocalStorage({ mori_filename: "title" }, () => {
    const sanitized = sanitizeTitle("Sunset_1", "PHOTO", "@artist");
    const name = generateFileName(
      sanitized,
      "png",
      "https://fxtwitter.com/artist/status/99",
      "https://pbs.twimg.com/media/x?format=png&name=orig",
      "PHOTO",
      "@artist",
    );
    assert.equal(name, "Sunset_1 (@artist).png");
  });
});

test("historyFilter.js: classifies records accurately and filters full dataset across pagination boundaries", () => {
  assert.deepEqual(
    classifyHistoryRecord({
      title: "My spotify video review",
      url: "https://youtube.com/watch?v=1",
      favorite: true,
    }),
    { fav: true, cat: "video" },
  );
  assert.deepEqual(
    classifyHistoryRecord({
      title: "Track",
      url: "https://open.spotify.com/track/123",
    }),
    { fav: false, cat: "audio" },
  );
  assert.deepEqual(
    classifyHistoryRecord({
      title: "Gallery (PDF)",
      url: "mori-tool://pdf-gallery/123/doc.pdf",
      localFiles: [{ type: "PDF", path: "Download/Mori/doc.pdf" }],
    }),
    { fav: false, cat: "doc" },
  );

  // Build 60 items (> BATCH_SIZE=25) and verify search/chips find item at index 55
  const items = Array.from({ length: 60 }, (_, i) => ({
    title: i === 55 ? "Rare Pixiv Illustration" : `Video Item ${i}`,
    author: i === 55 ? "@rareartist" : "@user",
    url: i === 55 ? "https://www.pixiv.net/artworks/999" : `https://tiktok.com/@u/video/${i}`,
    favorite: i === 55 || i === 2,
    timestamp: Date.now() - i * 1000,
  }));

  const searchHits = filterHistoryItems(items, { tab: "all", query: "rareartist" });
  assert.equal(searchHits.length, 1);
  assert.equal(searchHits[0].title, "Rare Pixiv Illustration");

  const docHits = filterHistoryItems(items, { tab: "doc", query: "" });
  assert.equal(docHits.length, 1);
  assert.equal(docHits[0].title, "Rare Pixiv Illustration");

  const favHits = filterHistoryItems(items, { tab: "fav", query: "" });
  assert.equal(favHits.length, 2);

  for (const lang of SUPPORTED_LANGS) {
    assert.ok(HISTORY_FILTER_I18N[lang], `Expected HISTORY_FILTER_I18N to include locale '${lang}'`);
    assert.ok(HISTORY_FILTER_I18N[lang].searchPlaceholder);
  }
});

test("ui.js: filters history before pagination in renderHistory", () => {
  const src = fs.readFileSync(path.join(root, "public/js/ui.js"), "utf8");
  const filterPos = src.indexOf("const filteredHistory = filterHistoryItems(");
  const batchPos = src.indexOf("const renderBatch = () =>");
  assert.ok(filterPos > 0, "Expected filterHistoryItems call in ui.js");
  assert.ok(batchPos > filterPos, "Expected filtering to occur BEFORE renderBatch pagination");
  assert.ok(
    src.includes("Math.min(renderedIndex + BATCH_SIZE, filteredHistory.length)"),
    "Expected renderBatch to paginate filteredHistory",
  );
});

test("settings/storage.js: backup blocks PIN/lock keys, allows internal resolver URIs, and supports 10 locales incl. es", () => {
  const src = fs.readFileSync(
    path.join(root, "public/js/modules/settings/storage.js"),
    "utf8",
  );
  for (const key of [
    "mori_pin",
    "mori_privacy_lock",
    "mori_lock_type",
    "mori_gallery_thumbs",
    "mori_patched_scraper_bin",
    "mori_active_scraper_version",
  ]) {
    assert.ok(src.includes(`"${key}"`), `Expected ${key} in BACKUP_BLOCKED_KEYS`);
  }
  for (const scheme of [
    "spotidown_resolve:",
    "soundloaders_resolve:",
    "youtube_resolve:",
    "ytmp3gg_resolve:",
    "applemusic_resolve:",
    "mori-tool://",
  ]) {
    assert.ok(src.includes(`"${scheme}"`), `Expected ${scheme} in isValidBackupUrl`);
  }
  assert.ok(src.includes("es: {"), "Expected Spanish (es) translations in BACKUP_I18N");
});

test("downloader/storage.js & downloadBubble.js: size probe guard and bounded cache", () => {
  const dlStorage = fs.readFileSync(
    path.join(root, "public/js/downloader/storage.js"),
    "utf8",
  );
  assert.ok(
    dlStorage.includes("if (nativeHeadStatus > 0) return 0;"),
    "Expected nativeHeadStatus > 0 guard before fetch Range GET fallback",
  );

  const bubble = fs.readFileSync(
    path.join(root, "public/js/ui/downloadBubble.js"),
    "utf8",
  );
  assert.ok(
    bubble.includes("const MAX_PROBE_CACHE = 100;"),
    "Expected probedSizeCache cap of 100 entries",
  );
  assert.ok(
    bubble.includes("setProbedSizeCache("),
    "Expected setProbedSizeCache eviction helper",
  );
});

test("scrapers/index.js, result.js, share.js, batchManager.js, core.js: FxTwitter, XSS escape, and clean v4.6.1 base", () => {
  const scrapersIdx = fs.readFileSync(
    path.join(root, "public/js/scrapers/index.js"),
    "utf8",
  );
  assert.ok(
    scrapersIdx.includes("fx.photoCount > 0 && fx.videoCount === 0"),
    "Expected photo-only tweet short-circuit in scrapeTwitter",
  );
  assert.ok(scrapersIdx.includes('"GIF (MP4)"'), "Expected GIF (MP4) label");
  assert.ok(scrapersIdx.includes('"name", "orig"'), "Expected pbs.twimg.com name=orig upgrade");
  assert.ok(
    !scrapersIdx.includes("mori_patched_scraper_bin"),
    "OTA scraper patching must not be re-introduced on v4.6.1 base",
  );
  assert.ok(
    !fs.existsSync(path.join(root, "public/js/modules/updateScrapers.js")),
    "Legacy OTA updateScrapers.js must not exist",
  );

  const resultSrc = fs.readFileSync(path.join(root, "public/js/ui/result.js"), "utf8");
  assert.ok(
    resultSrc.includes("let cleanPath = dl.rawUri || dl.rawPath || dl.url"),
    "Expected cleanPath definition before audio.onerror fallback",
  );
  assert.ok(resultSrc.includes("const isVideoUrl ="), "Expected isVideoUrl check before isImage");
  assert.ok(resultSrc.includes("const targetIndices ="), "Expected targetIndices filtering for Download All");

  const shareSrc = fs.readFileSync(path.join(root, "public/js/share.js"), "utf8");
  assert.ok(shareSrc.includes("fxtwitter.com"));
  assert.ok(shareSrc.includes("vxtwitter.com"));
  assert.ok(shareSrc.includes("fixupx.com"));
  assert.ok(shareSrc.includes("const escapeHtml ="));

  const batchSrc = fs.readFileSync(path.join(root, "public/js/modules/batchManager.js"), "utf8");
  assert.ok(batchSrc.includes("fixupx.com"));

  const coreSrc = fs.readFileSync(path.join(root, "public/js/modules/core.js"), "utf8");
  assert.ok(coreSrc.includes('export const APP_VERSION = "4.6.1";'));
  assert.ok(coreSrc.includes('export const GITHUB_REPO = "ahmad-rafi-stack/Mori";'));
});

test("filename.js: smart hashtag fallback, Unicode/NFKC, leading dot & duplicate author prevention", () => {
  // Mixed caption + hashtags: strip hashtags
  assert.equal(
    sanitizeTitle("Jalan-jalan ke Bandung #fyp #viral", "1080p", "@traveler"),
    "Jalan-jalan ke Bandung (@traveler)",
  );
  // Hashtag-only caption: keep words without "#" instead of collapsing to Mori_Media
  assert.equal(
    sanitizeTitle("#fyp #lucu #bandung", "720p", "@creator_id"),
    "fyp lucu bandung (@creator_id)",
  );
  assert.equal(
    sanitizeTitle("#fyp #viral", "720p", "TikTok User"),
    "fyp viral",
  );
  // Full Unicode + NFKC normalization (Vietnamese, Russian, Arabic, Thai, fancy math font)
  assert.equal(
    sanitizeTitle("Hôm nay trời đẹp quá", "720p", "@vn_user"),
    "Hôm nay trời đẹp quá (@vn_user)",
  );
  assert.equal(
    sanitizeTitle("Привет мир", "720p", "@ru_user"),
    "Привет мир (@ru_user)",
  );
  assert.equal(
    sanitizeTitle("مرحبا بالعالم", "720p", "@ar_user"),
    "مرحبا بالعالم (@ar_user)",
  );
  assert.equal(
    sanitizeTitle("สวัสดีครับ", "720p", "@th_user"),
    "สวัสดีครับ (@th_user)",
  );
  assert.equal(
    sanitizeTitle("✨ 𝓚𝓪𝓲 ✨ Vlog", "720p", "@kai"),
    "Kai Vlog (@kai)",
  );
  // Leading dots stripped to avoid hidden files on iOS/Unix
  assert.equal(sanitizeTitle("...secret clip", "720p", ""), "secret clip");
  // Threads-style leading "@author: caption" does not duplicate author
  assert.equal(
    sanitizeTitle("@alice: Morning coffee time", "PHOTO", "@alice"),
    "Morning coffee time (@alice)",
  );
  // Long title with trailing "(@author)" beyond maxLen never produces half-cut "(@aut (@author)"
  const longWithTag = `${"A".repeat(52)} (@longhandle)`;
  const resLong = sanitizeTitle(longWithTag, "720p", "@longhandle");
  assert.ok(resLong.endsWith(" (@longhandle)"), `Unexpected: ${resLong}`);
  assert.equal(
    (resLong.match(/@longhandle/g) || []).length,
    1,
    `Author duplicated in: ${resLong}`,
  );
});

test("filename.js: author-title preset and side-effect-free previewFileName", () => {
  withMockLocalStorage({ mori_filename: "author-title" }, () => {
    const sanitized = sanitizeTitle("Sunset vibes", "1080p", "@ahmad");
    const name = generateFileName(
      sanitized,
      "mp4",
      "https://vt.tiktok.com/abc/",
      "https://cdn.example/v.mp4",
      "1080p",
      "@ahmad",
    );
    assert.equal(name, "@ahmad - Sunset vibes.mp4");
  });

  withMockLocalStorage({ mori_counter_tiktok: "7" }, (store) => {
    const p1 = previewFileName("title", "");
    assert.equal(p1, "Jalan-jalan ke Bandung (@username).mp4");
    const p2 = previewFileName("author-title", "");
    assert.equal(p2, "@username - Jalan-jalan ke Bandung.mp4");
    const p3 = previewFileName("platform_quality_number", "");
    assert.equal(p3, "TikTok_1080p_001.mp4");
    const p4 = previewFileName("custom", "{author}_{title}");
    assert.equal(p4, "@username_Jalan-jalan ke Bandung.mp4");
    // Counter must remain untouched by previewFileName
    assert.equal(store.get("mori_counter_tiktok"), "7");
  });
});

test("scrapers/index.js: cross-platform metadata & author enrichment (TikTok, Twitter, Pixiv, IG, Threads, Bandcamp, Reddit)", async () => {
  const prevDoc = globalThis.document;
  if (!globalThis.document) {
    globalThis.document = {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    };
  }

  try {
    const scrapers = await import("../public/js/scrapers/index.js");

    // Generic title detection
    assert.equal(scrapers.isGenericTitle("TikTok Content", "tiktok"), true);
    assert.equal(scrapers.isGenericTitle("Tweet (12345)", "twitter"), true);
    assert.equal(scrapers.isGenericTitle("Instagram Reel (Cx123)", "instagram"), true);
    assert.equal(scrapers.isGenericTitle("Jalan-jalan sore", "tiktok"), false);

    // Zero-network URL & title author extraction
    assert.equal(
      scrapers.extractAuthorFromUrl("https://artistname.bandcamp.com/track/song", "bandcamp"),
      "artistname",
    );
    assert.equal(
      scrapers.extractAuthorFromUrl("https://www.bandcamp.com/discover", "bandcamp"),
      "",
    );
    assert.equal(
      scrapers.extractAuthorFromTitle("@johndoe: Hello Threads!", "threads"),
      "@johndoe",
    );
    assert.equal(
      scrapers.extractAuthorFromTitle("LoFi Channel - Chill Mix (Playlist)", "youtube"),
      "LoFi Channel",
    );

    // TikTok short link enrichment via mocked TikWM response
    const ttRes = {
      status: true,
      result: {
        title: "TikTok Content",
        author: "TikTok User",
        downloads: [{ type: "1080p", url: "https://cdn.example/v.mp4" }],
        sourceUrl: "https://vt.tiktok.com/ZSTestShort1/",
      },
    };
    await scrapers.enrichScrapeAuthor(ttRes, "https://vt.tiktok.com/ZSTestShort1/", "tiktok", {
      fetchImpl: async (opts) => {
        if (opts.url.includes("tikwm.com")) {
          return {
            status: 200,
            data: {
              code: 0,
              data: {
                title: "Liburan seru ke Bali #fyp",
                author: { unique_id: "bali_vlogger", nickname: "Bali Vlogger" },
              },
            },
          };
        }
        return { status: 404, data: "" };
      },
    });
    assert.equal(ttRes.result.author, "@bali_vlogger");
    assert.equal(ttRes.result.title, "Liburan seru ke Bali #fyp");

    // TikTok fallback to HTML rehydration when TikWM fails
    const ttHtmlRes = {
      status: true,
      result: {
        title: "TikTok Content",
        author: "Unknown",
        downloads: [{ type: "720p", url: "https://cdn.example/v2.mp4" }],
        sourceUrl: "https://vt.tiktok.com/ZSTestHtml2/",
      },
    };
    await scrapers.enrichScrapeAuthor(ttHtmlRes, "https://vt.tiktok.com/ZSTestHtml2/", "tiktok", {
      fetchImpl: async (opts) => {
        if (opts.url.includes("tikwm.com")) throw new Error("rate limited");
        return {
          status: 200,
          url: "https://www.tiktok.com/@/video/999",
          data: '{"itemStruct":{"desc":"Resep nasi goreng mantap","author":{"uniqueId":"chef_indo"}}}',
        };
      },
    });
    assert.equal(ttHtmlRes.result.author, "@chef_indo");
    assert.equal(ttHtmlRes.result.title, "Resep nasi goreng mantap");

    // Pixiv Ajax author enrichment
    const pxRes = {
      status: true,
      result: {
        title: "Sunset Art",
        downloads: [{ type: "PHOTO", url: "https://pixiv.re/123456.jpg" }],
        sourceUrl: "https://www.pixiv.net/en/artworks/123456",
      },
    };
    await scrapers.enrichScrapeAuthor(pxRes, "https://www.pixiv.net/en/artworks/123456", "pixiv", {
      fetchImpl: async () => ({
        status: 200,
        data: { error: false, body: { userName: "sakura_art", illustTitle: "Sunset Art" } },
      }),
    });
    assert.equal(pxRes.result.author, "sakura_art");

    // Instagram embed fallback enrichment
    const igRes = {
      status: true,
      result: {
        title: "Instagram Reel (AbC123)",
        downloads: [{ type: "MP4", url: "https://cdn.example/ig.mp4" }],
        sourceUrl: "https://www.instagram.com/reel/AbC123/",
      },
    };
    await scrapers.enrichScrapeAuthor(igRes, "https://www.instagram.com/reel/AbC123/", "instagram", {
      fetchImpl: async () => ({
        status: 200,
        data: '<span class="UsernameText">ig_creator</span><div class="Caption"><a class="CaptionUsername">ig_creator</a>Sunset in Jakarta!<div class="CaptionComments">',
      }),
    });
    assert.equal(igRes.result.author, "@ig_creator");
    assert.equal(igRes.result.title, "Sunset in Jakarta!");

    // Twitter t.co short URL resolution & buildFxTwitterPayload caption propagation
    const expandedTw = await scrapers.resolveTwitterShortUrl("https://t.co/abc123", async () => ({
      status: 200,
      url: "https://x.com/elonmusk/status/1585341984679469056",
      data: "",
    }));
    assert.equal(expandedTw, "https://x.com/elonmusk/status/1585341984679469056");

    const fxPayload = scrapers.buildFxTwitterPayload(
      {
        text: "Entering Twitter HQ! https://t.co/xyz",
        author: { name: "Elon Musk", screen_name: "elonmusk" },
        media: { photos: [{ type: "photo", url: "https://pbs.twimg.com/media/abc.jpg" }] },
      },
      expandedTw,
      "1585341984679469056",
    );
    assert.equal(fxPayload.caption, "Entering Twitter HQ!");
    assert.equal(fxPayload.author, "@elonmusk");
    assert.equal(fxPayload.response.result.title, "Entering Twitter HQ!");
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test("iOS AppDelegate.swift, PDF export, and all 10 locales include filename improvements", () => {
  const swiftSrc = fs.readFileSync(
    path.join(root, "ios/App/App/AppDelegate.swift"),
    "utf8",
  );
  assert.ok(
    swiftSrc.includes("PHAssetCreationRequest.forAsset()"),
    "Expected PHAssetCreationRequest in AppDelegate.swift",
  );
  assert.ok(
    swiftSrc.includes("options.originalFilename = fileUrl.lastPathComponent"),
    "Expected originalFilename preservation in AppDelegate.swift",
  );
  assert.ok(
    swiftSrc.includes("options.shouldMoveFile = false"),
    "Expected shouldMoveFile = false so Files copy is preserved on iOS",
  );

  const resultSrc = fs.readFileSync(path.join(root, "public/js/ui/result.js"), "utf8");
  assert.ok(
    resultSrc.includes('const directoriesToTry = ["EXTERNAL_STORAGE", "DOCUMENTS", "EXTERNAL"]'),
    "Expected multi-directory fallback including DOCUMENTS for iOS PDF export",
  );

  for (const lang of SUPPORTED_LANGS) {
    assert.ok(
      translations[lang]?.["filename-author-title"],
      `Missing filename-author-title in locale '${lang}'`,
    );
    assert.ok(
      translations[lang]?.["filename-preview-label"],
      `Missing filename-preview-label in locale '${lang}'`,
    );
  }
});

test("filename.js: parallel resolveUniqueFileName prevents filename race conditions", async () => {
  const mockFs = {
    stat: async () => {
      // Simulate async delay so concurrent callers would race without mutex + reservation
      await new Promise((r) => setTimeout(r, 5));
      return null;
    },
  };
  const dir = "Download/Mori/TikTok";
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => "rename", setItem: () => {} };
  try {
    const [r1, r2, r3] = await Promise.all([
      resolveUniqueFileName(dir, "TikTok Content.mp4", "mp4", ["EXTERNAL_STORAGE"], mockFs, null),
      resolveUniqueFileName(dir, "TikTok Content.mp4", "mp4", ["EXTERNAL_STORAGE"], mockFs, null),
      resolveUniqueFileName(dir, "TikTok Content.mp4", "mp4", ["EXTERNAL_STORAGE"], mockFs, null),
    ]);
    assert.deepEqual(
      [r1.fileName, r2.fileName, r3.fileName],
      ["TikTok Content.mp4", "TikTok Content_1.mp4", "TikTok Content_2.mp4"],
    );
    releaseReservedFileName(dir, r1.fileName);
    releaseReservedFileName(dir, r2.fileName);
    releaseReservedFileName(dir, r3.fileName);

    const r4 = await resolveUniqueFileName(dir, "TikTok Content.mp4", "mp4", ["EXTERNAL_STORAGE"], mockFs, null);
    assert.equal(r4.fileName, "TikTok Content.mp4");
    releaseReservedFileName(dir, r4.fileName);
  } finally {
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
  }
});

test("bug fixes: Gallery lock, batchManager youtu.be, resultModal AbortController, storage retry, base64, update XSS/semver, history URL match", async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevStorage = globalThis.localStorage;
  if (!globalThis.localStorage) {
    globalThis.localStorage = {
      getItem: (k) => (k === "mori_auto_update" ? "false" : null),
      setItem: () => {},
      removeItem: () => {},
    };
  }
  if (!globalThis.document) {
    const mkEl = () => ({
      style: {},
      classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
      addEventListener: () => {},
      removeEventListener: () => {},
      appendChild: () => {},
      setAttribute: () => {},
      querySelector: () => null,
      querySelectorAll: () => [],
      dataset: {},
    });
    globalThis.document = {
      readyState: "loading",
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      createElement: mkEl,
      head: { appendChild: () => {} },
      body: { appendChild: () => {} },
      documentElement: { setAttribute: () => {}, lang: "en" },
    };
  }
  if (!globalThis.window) {
    globalThis.window = {
      location: { pathname: "/" },
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => {},
      Capacitor: null,
    };
  }

  try {
    // 1. Privacy Lock Gallery re-lock on background
    const intentsSrc = fs.readFileSync(path.join(root, "public/js/modules/intents.js"), "utf8");
    assert.ok(intentsSrc.includes("setGalleryUnlocked(false)"), "Expected setGalleryUnlocked(false) on background in intents.js");

    // 2. batchManager.js: youtu.be & scheme-less URLs
    const { isBatchPlaylistOrAlbumUrl } = await import("../public/js/modules/batchManager.js");
    assert.equal(isBatchPlaylistOrAlbumUrl("https://youtu.be/dQw4w9WgXcQ"), false);
    assert.equal(isBatchPlaylistOrAlbumUrl("youtu.be/dQw4w9WgXcQ"), false);
    assert.equal(isBatchPlaylistOrAlbumUrl("youtube.com/playlist?list=PL123"), true);
    assert.equal(isBatchPlaylistOrAlbumUrl("https://www.youtube.com/playlist?list=PL123"), true);
    assert.equal(isBatchPlaylistOrAlbumUrl("https://open.spotify.com/album/abc"), true);
    assert.equal(isBatchPlaylistOrAlbumUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123"), false);

    // 3. resultModal.js: AbortController listener cleanup
    const modalSrc = fs.readFileSync(path.join(root, "public/js/ui/resultModal.js"), "utf8");
    assert.ok(modalSrc.includes("modalEventAbortController = new AbortController()"), "Expected AbortController in showModal");
    assert.ok(modalSrc.includes("cleanupModalListeners()"), "Expected cleanupModalListeners calls");
    assert.ok(modalSrc.includes("{ capture: true, signal: modalSignal }"), "Expected AbortSignal passed to capture listeners");

    // 4. storage.js: resolveMaxDownloadAttempts guard & lazy mkdir
    const { resolveMaxDownloadAttempts } = await import("../public/js/downloader/storage.js");
    withMockLocalStorage({ mori_auto_retry: "true", mori_max_retry: "0" }, () => {
      assert.equal(resolveMaxDownloadAttempts(), 3);
    });
    withMockLocalStorage({ mori_auto_retry: "true", mori_max_retry: "NaN" }, () => {
      assert.equal(resolveMaxDownloadAttempts(), 3);
    });
    withMockLocalStorage({ mori_auto_retry: "true", mori_max_retry: "-5" }, () => {
      assert.equal(resolveMaxDownloadAttempts(), 3);
    });
    withMockLocalStorage({ mori_auto_retry: "true", mori_max_retry: "5" }, () => {
      assert.equal(resolveMaxDownloadAttempts(), 5);
    });
    withMockLocalStorage({ mori_auto_retry: "false", mori_max_retry: "5" }, () => {
      assert.equal(resolveMaxDownloadAttempts(), 1);
    });
    const nativeDlSrc = fs.readFileSync(path.join(root, "public/js/ui/nativeDownload.js"), "utf8");
    assert.ok(!nativeDlSrc.includes("Filesystem.mkdir("), "Expected eager 3-dir mkdir removed from nativeDownload.js");
    assert.ok(nativeDlSrc.includes("releaseReservedFileName(reservedFullPath, reservedFileName)"), "Expected reservation release in nativeDownload.js finally");

    // 5. download.js: chunked uint8ToBase64 matches Buffer.toString('base64') for >64KB buffers
    const { uint8ToBase64 } = await import("../public/js/modules/download.js");
    const bigBytes = new Uint8Array(70000);
    for (let i = 0; i < bigBytes.length; i++) bigBytes[i] = (i * 31) & 0xff;
    assert.equal(uint8ToBase64(bigBytes), Buffer.from(bigBytes).toString("base64"));

    // 6. update.js: XSS escaping in formatChangelog & semver prerelease comparison
    const { isNewerVersion, formatChangelog } = await import("../public/js/modules/update.js");
    assert.equal(isNewerVersion("4.6.2", "4.6.2-beta.1"), true);
    assert.equal(isNewerVersion("4.6.2-beta.1", "4.6.2"), false);
    assert.equal(isNewerVersion("4.6.2-beta.2", "4.6.2-beta.1"), true);
    assert.equal(isNewerVersion("4.6.2-rc.1", "4.6.2-beta.9"), true);
    assert.equal(isNewerVersion("v4.7.0", "4.6.1"), true);
    assert.equal(isNewerVersion("4.6.1", "4.6.1"), false);

    const xssHtml = formatChangelog(
      '- **<script>alert(1)</script>**: <img src=x onerror="alert(2)">',
      '4.7.0"><svg onload=alert(3)>',
      "2026-11-28T00:00:00Z",
    );
    assert.ok(!xssHtml.includes("<script>"), "Expected <script> escaped in changelog HTML");
    assert.ok(!xssHtml.includes("<img "), "Expected <img> escaped in changelog HTML");
    assert.ok(!xssHtml.includes("<svg "), "Expected <svg> escaped in version tag HTML");
    assert.ok(xssHtml.includes("&lt;script&gt;"), "Expected escaped HTML entities present");

    // 7. history.js: strict normalized URL matching (no substring false positive)
    const { isHistoryUrlMatch } = await import("../public/js/modules/history.js");
    const histEntry = {
      url: "https://x.com/user/status/123",
      sourceUrl: "https://x.com/user/status/123/",
    };
    assert.equal(isHistoryUrlMatch(histEntry, "https://x.com/user/status/123"), true);
    assert.equal(isHistoryUrlMatch(histEntry, "http://X.COM/user/status/123/?s=20"), true);
    assert.equal(isHistoryUrlMatch(histEntry, "https://x.com/user/status/1234"), false);
    assert.equal(isHistoryUrlMatch(histEntry, "https://x.com/user/status/12"), false);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
  }
});

test("Stage 3: TikWM Server 1 scraper returns HD/SD/MP3 with exact byte sizes and handles photo slideshows", async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  if (!globalThis.document) globalThis.document = { getElementById: () => null, querySelectorAll: () => [] };
  if (!globalThis.window) globalThis.window = { location: { pathname: "/" } };
  try {
    const { scrapeTikTokViaTikWM } = await import("../public/js/scrapers/index.js");

    // 1. Video with hdplay, play, music, and exact sizes
    const vidRes = await scrapeTikTokViaTikWM("https://vt.tiktok.com/ZTestVid/", async () => ({
      data: {
        code: 0,
        data: {
          title: "Join trend doja #fyp",
          author: { unique_id: "creator_id" },
          cover: "https://cdn.example.com/cover.jpg",
          hdplay: "https://cdn.example.com/hd.mp4",
          play: "https://cdn.example.com/sd.mp4",
          music: "https://cdn.example.com/audio.mp3",
          hd_size: 4500000,
          size: 1200000,
        },
      },
    }));
    assert.equal(vidRes?.status, true);
    assert.equal(vidRes.result.author, "@creator_id");
    assert.equal(vidRes.result.title, "Join trend doja #fyp");
    assert.equal(vidRes.result.downloads.length, 3);
    assert.equal(vidRes.result.downloads[0].type, "1080p");
    assert.equal(vidRes.result.downloads[0].size, 4500000);
    assert.equal(vidRes.result.downloads[1].type, "720p");
    assert.equal(vidRes.result.downloads[1].size, 1200000);
    assert.equal(vidRes.result.downloads[2].type, "MP3");

    // 2. Slideshow photo post
    const photoRes = await scrapeTikTokViaTikWM("https://vt.tiktok.com/ZTestPhoto/", async () => ({
      data: {
        code: 0,
        data: {
          title: "Photo dump",
          author: { unique_id: "photog" },
          images: ["https://cdn.example.com/1.jpg", "https://cdn.example.com/2.jpg"],
          music: "https://cdn.example.com/bg.mp3",
        },
      },
    }));
    assert.equal(photoRes?.status, true);
    assert.equal(photoRes.result.downloads.filter((d) => d.type === "PHOTO").length, 2);
    assert.equal(photoRes.result.downloads.filter((d) => d.type === "MP3").length, 1);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

test("Stage 3: Instagram metadata uses Mobile Safari embed UA and facebookexternalhit fallback", async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  if (!globalThis.document) globalThis.document = { getElementById: () => null, querySelectorAll: () => [] };
  if (!globalThis.window) globalThis.window = { location: { pathname: "/" } };
  try {
    const { fetchInstagramEmbedMetadata } = await import("../public/js/scrapers/index.js");

    // 1. Mobile Safari embed HTML with UsernameText + Caption (prefixed by username)
    let seenUa = "";
    const meta1 = await fetchInstagramEmbedMetadata(
      "https://www.instagram.com/reel/AbCd12345/",
      async (opts) => {
        seenUa = opts.headers?.["User-Agent"] || "";
        return {
          data: '<span class="UsernameText">world_record_egg</span><div class="Caption">world_record_egg Sunset in Bali<div class="CaptionComments"></div></div>',
        };
      },
    );
    assert.ok(seenUa.includes("iPhone"), "Expected Mobile Safari UA for embed/captioned");
    assert.equal(meta1?.author, "@world_record_egg");
    assert.equal(meta1?.title, "Sunset in Bali");

    // 2. Fallback to facebookexternalhit og:title / og:description when embed returns empty JS shell
    const meta2 = await fetchInstagramEmbedMetadata(
      "https://www.instagram.com/p/ZyXw98765/",
      async (opts) => {
        if (opts.url.includes("/embed/captioned/")) {
          return { data: "<html><body><!-- empty shell --></body></html>" };
        }
        return {
          data: '<meta property="og:title" content="Rafi on Instagram: &quot;Kopi pagi di Bandung&quot;" /><meta property="og:description" content="100 likes, 5 comments - rafi_dev on January 4, 2026: &quot;Kopi pagi di Bandung&quot;." />',
        };
      },
    );
    assert.equal(meta2?.author, "@rafi_dev");
    assert.equal(meta2?.title, "Kopi pagi di Bandung");
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

test("Stage 3: probeContentLength Range 0-0 fallback, Pixiv lightweight preview, mirror labels, and iOS parallel download", async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  if (!globalThis.document) globalThis.document = { getElementById: () => null, querySelectorAll: () => [] };
  if (!globalThis.window) globalThis.window = { location: { pathname: "/" } };
  try {
    // 1. probeContentLength falls back to Range bytes=0-0 when HEAD returns 405
    const { probeContentLength } = await import("../public/js/downloader/storage.js");
    const size = await probeContentLength(
      "https://cdn.example.com/video.mp4",
      { Referer: "https://tikdownloader.io/" },
      {
        httpClient: {
          request: async (opts) => {
            if (opts.method === "HEAD") return { status: 405, headers: {} };
            if (opts.method === "GET" && opts.headers?.Range === "bytes=0-0") {
              return {
                status: 206,
                headers: {
                  "Content-Type": "video/mp4",
                  "Content-Range": "bytes 0-0/4508876",
                },
              };
            }
            return { status: 500, headers: {} };
          },
        },
        fetchImpl: null,
      },
    );
    assert.equal(size, 4508876);

    // 2. Pixiv lightweight preview URL & mirror option label differentiation
    const { buildLightweightPreviewUrl, formatDownloadOptionLabel } = await import(
      "../public/js/ui/result.js"
    );
    const pxPreview = buildLightweightPreviewUrl("https://pixiv.re/100000000-1.jpg");
    assert.ok(pxPreview.includes("images.weserv.nl") && pxPreview.includes("w=900"));
    assert.equal(
      buildLightweightPreviewUrl("https://pixiv.re/100000000.gif"),
      "https://pixiv.re/100000000.gif",
    );
    assert.equal(
      buildLightweightPreviewUrl("https://cdn.example.com/photo.jpg"),
      "https://cdn.example.com/photo.jpg",
    );

    const ttDownloads = [
      { type: "1080p", isMirror: false },
      { type: "720p", isMirror: false },
      { type: "720p", isMirror: true },
      { type: "MP3", isMirror: false },
    ];
    assert.equal(formatDownloadOptionLabel(ttDownloads[1], 1, ttDownloads), "720p");
    assert.equal(formatDownloadOptionLabel(ttDownloads[2], 2, ttDownloads), "720p (Mirror)");

    // 3. Static checks for iOS parallel Range downloader & TeraBox m3u8 preview
    const swiftSrc = fs.readFileSync(
      path.join(root, "ios/App/App/AppDelegate.swift"),
      "utf8",
    );
    assert.ok(swiftSrc.includes("class MoriParallelDownloadJob"));
    assert.ok(swiftSrc.includes("downloadFileParallel"));
    assert.ok(swiftSrc.includes("cancelParallelDownload"));

    const resultSrc = fs.readFileSync(path.join(root, "public/js/ui/result.js"), "utf8");
    assert.ok(resultSrc.includes("const isTerabox ="));
    assert.ok(resultSrc.includes("lazyImg.removeAttribute(\"src\")"));
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

test("Stage 4: m3u8->mp4 extension, clickable center bigPlay, anti-FOUC index.html, scrub preview, and iOS HLS exporter", () => {
  // 1. resolveExtension maps .m3u8 streams to mp4
  assert.equal(resolveExtension("video", "https://cdn.terabox.com/live/stream.m3u8?token=abc"), "mp4");
  assert.equal(resolveExtension("Fast Stream (m3u8)", "https://cdn.terabox.com/master.m3u8"), "mp4");
  assert.equal(resolveExtension("", "https://cdn.example.com/playlist.m3u8"), "mp4");

  // 2. CSS: .mori-player-big-play.visible clickable & duplicate .play-toggle hidden for video
  const homeCss = fs.readFileSync(path.join(root, "public/css/home.css"), "utf8");
  assert.ok(
    /\.mori-player-big-play\.visible\s*\{[^}]*pointer-events:\s*auto/s.test(homeCss),
    "Expected .mori-player-big-play.visible to enable pointer-events: auto",
  );
  assert.ok(
    homeCss.includes(".mori-player-container:not(.is-audio) .play-toggle"),
    "Expected duplicate bottom play-toggle hidden on video players",
  );
  assert.ok(homeCss.includes(".mori-scrub-preview"), "Expected .mori-scrub-preview CSS");

  // 3. Anti-FOUC in index.html: inline theme script, critical .hidden CSS, and parallel stylesheet links
  const indexHtml = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  assert.ok(indexHtml.includes('localStorage.getItem("mori_theme")'), "Expected inline theme init in index.html");
  assert.ok(indexHtml.includes('href="css/variables.css"'), "Expected direct parallel css/variables.css link");
  assert.ok(indexHtml.includes('href="css/home.css"'), "Expected direct parallel css/home.css link");
  assert.ok(!indexHtml.includes('href="css/style.css"'), "Expected @import waterfall style.css link replaced");

  // 4. Seekbar scrub preview in player.js & native iOS HLS exporter in AppDelegate.swift
  const playerJs = fs.readFileSync(path.join(root, "public/js/components/player.js"), "utf8");
  assert.ok(playerJs.includes("mori-scrub-preview"), "Expected scrubPreview in player.js");
  assert.ok(playerJs.includes("ensureLocalScrubThumb"), "Expected local Gallery mini thumbnail scrub in player.js");

  const swiftSrc = fs.readFileSync(path.join(root, "ios/App/App/AppDelegate.swift"), "utf8");
  assert.ok(swiftSrc.includes("import AVFoundation"), "Expected AVFoundation import in AppDelegate.swift");
  assert.ok(swiftSrc.includes("class MoriHlsDownloadJob"), "Expected MoriHlsDownloadJob in AppDelegate.swift");
  assert.ok(swiftSrc.includes("downloadHlsToMp4"), "Expected downloadHlsToMp4 bridge in AppDelegate.swift");
});


