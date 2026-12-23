// WestPlay Bilibili Engine: Pure native MSE fMP4 DASH (video+audio & true audio-only) + MP4 + hls.js Live player.
(() => {
  if (!location.hostname.includes("bilibili.com") || window.top !== window)
    return;

  const ns = window.__wpBili;
  if (!ns) return;
  const { post, diag } = ns;

  const BUFFER_AHEAD_SEC = 28;
  const BACK_KEEP_SEC = 25;
  const HEARTBEAT_INTERVAL_MS = 15000;
  const DEFAULT_VOD_QUALITIES = [
    { quality: 116, label: "1080P 60帧" },
    { quality: 80, label: "1080P 高清" },
    { quality: 64, label: "720P 高清" },
    { quality: 32, label: "480P 清晰" },
    { quality: 16, label: "360P 流畅" },
  ];

  // Ensure blank-shell fullscreen video CSS
  const blankStyle = document.createElement("style");
  blankStyle.id = "westplay-bilibili-mse-style";
  blankStyle.textContent = `
    html, body {
      background: #000 !important;
      overflow: hidden !important;
      margin: 0 !important;
      padding: 0 !important;
      width: 100% !important;
      height: 100% !important;
    }
    #wp-bilibili-video {
      display: block !important;
      position: fixed !important;
      inset: 0 !important;
      left: 0 !important;
      top: 0 !important;
      width: 100% !important;
      height: 100% !important;
      max-width: none !important;
      max-height: none !important;
      background: #000 !important;
      object-fit: contain !important;
      z-index: 10 !important;
    }
    html.westplay-crop #wp-bilibili-video {
      object-fit: cover !important;
    }
  `;

  function ensureBlankStyle() {
    const parent = document.head || document.documentElement;
    if (parent && !document.getElementById(blankStyle.id)) {
      parent.appendChild(blankStyle);
    }
  }

  function delayAbortable(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener?.("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener?.("abort", onAbort, { once: true });
    });
  }

  // ISO BMFF sidx parser
  function readUint64(view, offset) {
    const hi = view.getUint32(offset);
    const lo = view.getUint32(offset + 4);
    return hi * 4294967296 + lo;
  }

  function parseRangeStr(rangeStr) {
    if (!rangeStr || typeof rangeStr !== "string") return null;
    const parts = rangeStr.split("-").map(Number);
    if (parts.length !== 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1]))
      return null;
    return { start: parts[0], end: parts[1] };
  }

  function parseSidx(buffer, indexRangeStart) {
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);
    let offset = 0;
    while (offset + 8 <= bytes.length) {
      let boxSize = view.getUint32(offset);
      const boxType = String.fromCharCode(
        bytes[offset + 4],
        bytes[offset + 5],
        bytes[offset + 6],
        bytes[offset + 7],
      );
      let headerSize = 8;
      if (boxSize === 1 && offset + 16 <= bytes.length) {
        boxSize = readUint64(view, offset + 8);
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = bytes.length - offset;
      }
      if (boxSize < headerSize || offset + boxSize > bytes.length) break;

      if (boxType === "sidx") {
        const version = bytes[offset + headerSize];
        const timescale = view.getUint32(offset + headerSize + 8);
        if (!timescale) return null;

        let pos = offset + headerSize + 12;
        let earliestPresentationTime;
        let firstOffset;
        if (version === 0) {
          earliestPresentationTime = view.getUint32(pos);
          firstOffset = view.getUint32(pos + 4);
          pos += 8;
        } else {
          earliestPresentationTime = readUint64(view, pos);
          firstOffset = readUint64(view, pos + 8);
          pos += 16;
        }
        pos += 2; // reserved
        const refCount = view.getUint16(pos);
        pos += 2;

        const sidxEndInFile = indexRangeStart + offset + boxSize;
        let byteCursor = sidxEndInFile + firstOffset;
        let timeCursor = earliestPresentationTime;
        const segments = [];
        for (let i = 0; i < refCount && pos + 12 <= offset + boxSize; i++) {
          const word0 = view.getUint32(pos);
          const refSize = word0 & 0x7fffffff;
          const subsegDuration = view.getUint32(pos + 4);
          pos += 12;
          const startTime = timeCursor / timescale;
          const duration = subsegDuration / timescale;
          segments.push({
            start: byteCursor,
            end: byteCursor + refSize - 1,
            startTime,
            duration,
          });
          byteCursor += refSize;
          timeCursor += subsegDuration;
        }
        return segments;
      }
      offset += boxSize;
    }
    return null;
  }

  function findSegmentIndex(segments, timeSec) {
    if (!segments || segments.length === 0) return 0;
    let lo = 0;
    let hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segments[mid].startTime <= timeSec) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  function trackUrls(track) {
    const urls = [];
    if (track.baseUrl) urls.push(track.baseUrl);
    if (track.base_url) urls.push(track.base_url);
    if (Array.isArray(track.backupUrl)) urls.push(...track.backupUrl);
    if (Array.isArray(track.backup_url)) urls.push(...track.backup_url);
    return urls.filter((u, i, arr) => u && arr.indexOf(u) === i);
  }

  async function fetchRange(urls, start, end, signal) {
    let lastErr = null;
    for (let round = 0; round < 2; round++) {
      if (round > 0) {
        await delayAbortable(250, signal);
      }
      for (const url of urls) {
        try {
          const res = await fetch(url, {
            headers: { Range: `bytes=${start}-${end}` },
            signal,
          });
          if (res.ok || res.status === 206) {
            return await res.arrayBuffer();
          }
          const httpErr = new Error(`HTTP ${res.status}`);
          httpErr.status = res.status;
          lastErr = httpErr;
        } catch (err) {
          if (signal?.aborted || err?.name === "AbortError") throw err;
          lastErr = err;
        }
      }
    }
    throw lastErr || new Error("All CDN URLs failed");
  }

  function pickDashTracks(dash, targetQuality, audioOnly = false) {
    const videos = Array.isArray(dash?.video) ? dash.video : [];
    const audios = Array.isArray(dash?.audio) ? dash.audio : [];

    const audioCodecRank = (a) =>
      String(a.codecs || "").startsWith("mp4a") ? 0 : 1;
    const supportedAudios = audios
      .filter((a) => {
        const mime = `${a.mimeType || a.mime_type || "audio/mp4"}; codecs="${a.codecs}"`;
        return (
          typeof MediaSource !== "undefined" &&
          MediaSource.isTypeSupported(mime)
        );
      })
      .sort((a, b) => {
        const rankDiff = audioCodecRank(a) - audioCodecRank(b);
        if (rankDiff !== 0) return rankDiff;
        return (b.id || 0) - (a.id || 0);
      });

    if (audioOnly && supportedAudios.length > 0) {
      return {
        video: null,
        audio: supportedAudios[0],
      };
    }

    const supportedVideos = videos.filter((v) => {
      const mime = `${v.mimeType || v.mime_type || "video/mp4"}; codecs="${v.codecs}"`;
      return (
        typeof MediaSource !== "undefined" && MediaSource.isTypeSupported(mime)
      );
    });
    if (supportedVideos.length === 0) return null;

    // Prefer AVC (codecid 7) at requested quality, then HEVC (12) / AV1 (13)
    const codecRank = (c) => (c === 7 ? 0 : c === 12 ? 1 : 2);
    const byQuality = supportedVideos.slice().sort((a, b) => {
      const aExact = a.id === targetQuality ? 0 : 1;
      const bExact = b.id === targetQuality ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      const aUnder = a.id <= targetQuality ? 0 : 1;
      const bUnder = b.id <= targetQuality ? 0 : 1;
      if (aUnder !== bUnder) return aUnder - bUnder;
      if (a.id !== b.id) return b.id - a.id;
      return codecRank(a.codecid) - codecRank(b.codecid);
    });
    const video = byQuality[0];

    return {
      video,
      audio: supportedAudios[0] || null,
    };
  }

  function extractVodQualities(data) {
    const aq = data?.accept_quality;
    const ad = data?.accept_description;
    if (!Array.isArray(aq) || !Array.isArray(ad)) return DEFAULT_VOD_QUALITIES;
    const dashIds = new Set(
      (data?.dash?.video || [])
        .filter((v) => {
          const mime = `${v.mimeType || v.mime_type || "video/mp4"}; codecs="${v.codecs}"`;
          return (
            typeof MediaSource !== "undefined" &&
            MediaSource.isTypeSupported(mime)
          );
        })
        .map((v) => v.id),
    );
    const out = [];
    for (let i = 0; i < aq.length; i++) {
      const q = aq[i];
      if (dashIds.size > 0 && !dashIds.has(q)) continue;
      if (!out.some((x) => x.quality === q)) {
        out.push({ quality: q, label: ad[i] || `${q}P` });
      }
    }
    return out.length > 0 ? out : DEFAULT_VOD_QUALITIES;
  }

  function extractLiveQualities(playurl) {
    const list = playurl?.g_qn_desc;
    if (!Array.isArray(list) || list.length === 0) return null;
    return list
      .filter((item) => item && item.qn)
      .map((item) => ({
        quality: Number(item.qn),
        label: item.desc || String(item.qn),
      }))
      .sort((a, b) => b.quality - a.quality);
  }

  // Strictly select http_hls for hls.js so FLV http_stream URLs are never fed into hls.js
  function resolveLiveHlsUrl(playurl) {
    const streams = playurl?.stream || [];
    const hlsStream = streams.find((s) => s.protocol_name === "http_hls");
    if (!hlsStream) return null;
    const formats = hlsStream.format || [];
    const fmt =
      formats.find((f) => f.format_name === "fmp4") ||
      formats.find((f) => f.format_name === "ts") ||
      formats[0];
    if (!fmt) return null;
    const codecs = fmt.codec || [];
    const codec = codecs.find((c) => c.codec_name === "avc") || codecs[0];
    if (
      !codec ||
      !codec.base_url ||
      !Array.isArray(codec.url_info) ||
      codec.url_info.length === 0
    )
      return null;
    return codec.url_info.map(
      (info) => `${info.host}${codec.base_url}${info.extra || ""}`,
    );
  }

  function classifyApiError(code, msg, isBangumi = false) {
    const text = String(msg || "");
    if (code === -101) {
      return { code: "login_required", message: "请先扫码登录哔哩哔哩账号" };
    }
    if (code === -10403 || code === 62002 || code === 62004 || code === -404) {
      if (/会员|付费|试看|vip/i.test(text)) {
        return {
          code: "vip_required",
          message: "该内容需要大会员权限或仅支持试看",
        };
      }
      if (isBangumi || /地区|版权|区域/.test(text)) {
        return {
          code: "region_blocked",
          message: "该内容受地区或版权限制，暂不可播放",
        };
      }
      return {
        code: "unavailable",
        message: text || "该视频暂不可播放或已被删除",
      };
    }
    if (/会员|试看|付费/i.test(text)) {
      return {
        code: "vip_required",
        message: "该内容需要大会员权限或仅支持试看",
      };
    }
    return {
      code: "network",
      message: text || "视频流加载失败，请检查网络后重试",
    };
  }

  // Player controller instance for the blank shell
  const createMseController = () => {
    let videoEl = null;
    let currentSessionId = 0;
    let currentVideo = null;
    let currentAid = 0;
    let currentCid = 0;
    let currentSeasonType = 0;
    let currentPage = 1;
    let currentPages = [];
    let currentEpisodes = [];
    let currentEngine = "mse";
    let currentQualities = null;
    // Separate user preference from actual playing quality so low-res videos never overwrite user preference
    let preferredVodQuality = 64;
    let actualVodQuality = 64;
    let currentLiveQuality = 150;
    let currentRate = 1.0;
    let currentVolume = 100;
    let isAudioOnly = false;
    let wantedPlaying = false;
    let isPlaying = false;
    let isEnded = false;
    let isBuffering = false;
    let videoFramePainted = false;
    let lastKnownPosition = 0;
    let currentError = null;
    let lastPlaybackSentAt = 0;
    let sentQualitiesKey = "";
    let sentPagesKey = "";
    let sentEpisodesKey = "";
    let refreshedForSession = -1;

    let activeMs = null;
    let activeObjUrl = null;
    let activeAbort = null;
    let feedTimer = null;
    let hlsInstance = null;
    let trackStates = [];
    let playurlDataCache = null;

    // Cloud heartbeat tracking
    let lastHeartbeatAt = 0;
    let sessionPlayedBase = 0;

    const sound = window.westplayCabSound?.(() => videoEl, post);
    let soundTimer = null;

    function isLiveCurrent() {
      return Boolean(
        currentVideo &&
        (currentVideo.isLive ||
          currentVideo.roomId ||
          currentVideo.bvid?.startsWith("live:")),
      );
    }

    function sendHeartbeat(force = false, finished = false) {
      if (!currentVideo || isLiveCurrent() || !ns.reportHeartbeat) return;
      const now = Date.now();
      if (!force && now - lastHeartbeatAt < HEARTBEAT_INTERVAL_MS) return;
      const pos =
        videoEl &&
        videoEl.readyState > 0 &&
        Number.isFinite(videoEl.currentTime)
          ? videoEl.currentTime
          : lastKnownPosition;
      if (
        videoEl &&
        videoEl.readyState > 0 &&
        Number.isFinite(videoEl.currentTime)
      ) {
        lastKnownPosition = videoEl.currentTime;
      }
      if (!finished && pos < 2 && !force) return;
      const cid = currentCid || currentVideo.cid || 0;
      if (!cid && !currentVideo.epId) return;
      lastHeartbeatAt = now;
      const isBangumi = Boolean(currentVideo.epId || currentVideo.seasonId);
      const realtime = Math.max(0, Math.round(pos - sessionPlayedBase));
      void ns.reportHeartbeat({
        aid: currentAid || undefined,
        bvid: currentVideo.bvid || undefined,
        cid: cid || undefined,
        epid: currentVideo.epId || undefined,
        sid: currentVideo.seasonId || undefined,
        playedTime: finished ? -1 : Math.round(pos),
        realtime,
        playType: finished ? 4 : isPlaying ? 0 : 2,
        type: isBangumi ? 4 : 3,
        subType: isBangumi ? currentSeasonType || 1 : 0,
      });
    }

    function armVideoFrameReady(el, sessionId) {
      if (!el || isAudioOnly) return;
      if (typeof el.requestVideoFrameCallback === "function") {
        const onFrame = () => {
          if (sessionId !== currentSessionId || el !== videoEl || isAudioOnly)
            return;
          if (el.videoWidth > 0 && el.videoHeight > 0) {
            try {
              void el.offsetWidth;
            } catch {}
            const markReady = () => {
              if (
                sessionId !== currentSessionId ||
                el !== videoEl ||
                isAudioOnly
              )
                return;
              if (!videoFramePainted) {
                videoFramePainted = true;
                sendPlayback(true);
              }
            };
            if (typeof window.requestAnimationFrame === "function") {
              window.requestAnimationFrame(markReady);
            } else {
              markReady();
            }
          } else {
            el.requestVideoFrameCallback(onFrame);
          }
        };
        el.requestVideoFrameCallback(onFrame);
      }
    }

    function ensureVideoElement(crossOrigin) {
      ensureBlankStyle();
      let el = document.getElementById("wp-bilibili-video");
      if (
        el &&
        crossOrigin !== undefined &&
        el.getAttribute("data-co") !== String(crossOrigin)
      ) {
        el.pause();
        el.removeAttribute("src");
        el.load();
        el.remove();
        el = null;
      }
      if (!el) {
        el = document.createElement("video");
        el.id = "wp-bilibili-video";
        el.playsInline = true;
        // Provide explicit viewport dimensions before first metadata arrives so Chromium
        // never transiently lays out the initial video frame at native stream dimensions.
        try {
          el.width = window.innerWidth || 1280;
          el.height = window.innerHeight || 720;
        } catch {}
        if (crossOrigin) {
          el.crossOrigin = "anonymous";
          el.setAttribute("data-co", "true");
        } else {
          el.setAttribute("data-co", "false");
        }
        document.body.appendChild(el);
        if (!el.__wpHooked) {
          el.__wpHooked = true;
          hookVideoEvents(el);
        }
      }
      videoEl = el;
      try {
        el.volume = Math.max(0, Math.min(1, currentVolume / 100));
        el.playbackRate = currentRate;
      } catch {}
      sound?.tick();
      if (sound && !soundTimer) {
        soundTimer = setInterval(() => {
          if (videoEl && !videoEl.paused) sound.tick();
        }, 250);
      }
      return el;
    }

    function sendPlayback(force = true) {
      if (!currentVideo) return;
      const now = performance.now();
      if (
        !force &&
        now - lastPlaybackSentAt < 500 &&
        isPlaying &&
        !isEnded &&
        !currentError
      )
        return;
      lastPlaybackSentAt = now;

      const isLive = isLiveCurrent();
      const dur = isLive
        ? 0
        : videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 0
          ? videoEl.duration
          : currentVideo.duration || 0;
      const pos =
        videoEl &&
        videoEl.readyState > 0 &&
        Number.isFinite(videoEl.currentTime)
          ? videoEl.currentTime
          : lastKnownPosition;
      if (
        videoEl &&
        videoEl.readyState > 0 &&
        Number.isFinite(videoEl.currentTime)
      ) {
        lastKnownPosition = videoEl.currentTime;
      }
      const status = currentError
        ? "error"
        : isLive
          ? isPlaying
            ? "playing"
            : "paused"
          : isEnded
            ? "ended"
            : isPlaying
              ? "playing"
              : "paused";
      const hasVideoDims = Boolean(
        videoEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0,
      );
      const hasVisualFrame =
        isAudioOnly ||
        isEnded ||
        (hasVideoDims &&
          (videoFramePainted ||
            typeof videoEl?.requestVideoFrameCallback !== "function"));
      const ready = Boolean(
        !currentError &&
        videoEl &&
        videoEl.readyState >= 2 &&
        hasVisualFrame &&
        (videoEl.currentTime > 0 || !videoEl.paused || isEnded),
      );
      const key = `${currentVideo.bvid || ""}:${currentPage}:${currentVideo.epId || ""}`;
      const includeQualities = Boolean(
        currentQualities && sentQualitiesKey !== key,
      );
      if (includeQualities) sentQualitiesKey = key;

      const pagesKey =
        currentPages.length > 0 ? `${key}:${currentPages.length}` : "";
      const includePages = Boolean(pagesKey && pagesKey !== sentPagesKey);
      if (includePages) sentPagesKey = pagesKey;

      const epKey =
        currentEpisodes.length > 0 ? `${key}:${currentEpisodes.length}` : "";
      const includeEpisodes = Boolean(epKey && epKey !== sentEpisodesKey);
      if (includeEpisodes) sentEpisodesKey = epKey;

      post({
        type: "playback",
        playback: {
          bvid: currentVideo.bvid || null,
          title:
            currentVideo.title || (isLive ? "哔哩哔哩直播" : "哔哩哔哩视频"),
          artist: currentVideo.author || (isLive ? "主播" : "UP主"),
          mid: currentVideo.mid || null,
          artwork: currentVideo.artwork || null,
          duration: dur,
          position: pos,
          status,
          engine: currentEngine,
          error: currentError ? currentError.message : null,
          errorCode: currentError ? currentError.code : null,
          quality: isLive ? currentLiveQuality : actualVodQuality,
          ...(includeQualities ? { qualities: currentQualities } : {}),
          rate: currentRate,
          audioOnly: isAudioOnly,
          page: currentPage,
          ...(includePages ? { pages: currentPages } : {}),
          ...(includeEpisodes ? { episodes: currentEpisodes } : {}),
          isLive,
          roomId: currentVideo.roomId || undefined,
          seasonId: currentVideo.seasonId || undefined,
          epId: currentVideo.epId || undefined,
          ready,
          buffering: isBuffering,
        },
      });
    }

    function reportError(code, message) {
      teardownStream();
      isPlaying = false;
      isBuffering = false;
      wantedPlaying = false;
      ns.isPlaying = false;
      currentError = {
        code: String(code || "network"),
        message: String(message || "播放失败，请重试"),
      };
      diag(`playback error [${currentError.code}]: ${currentError.message}`);
      sendPlayback(true);
    }

    function hookVideoEvents(el) {
      el.addEventListener("play", () => {
        if (el !== videoEl) return;
        currentError = null;
        isPlaying = true;
        isEnded = false;
        ns.isPlaying = true;
        sound?.tick();
        sendPlayback(true);
      });
      el.addEventListener("loadedmetadata", () => {
        if (el !== videoEl) return;
        try {
          void el.offsetWidth;
        } catch {}
      });
      el.addEventListener("resize", () => {
        if (el !== videoEl) return;
        try {
          void el.offsetWidth;
        } catch {}
        if (
          !isAudioOnly &&
          el.videoWidth > 0 &&
          el.videoHeight > 0 &&
          typeof el.requestVideoFrameCallback !== "function"
        ) {
          videoFramePainted = true;
          sendPlayback(true);
        }
      });
      const markPausedFrameReady = () => {
        if (
          el !== videoEl ||
          isAudioOnly ||
          !el.paused ||
          el.readyState < 2 ||
          el.videoWidth <= 0 ||
          el.videoHeight <= 0 ||
          videoFramePainted
        ) {
          return;
        }
        const commit = () => {
          if (el !== videoEl || isAudioOnly || videoFramePainted) return;
          if (el.videoWidth > 0 && el.videoHeight > 0) {
            videoFramePainted = true;
            sendPlayback(true);
          }
        };
        if (typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(() =>
            window.requestAnimationFrame(commit),
          );
        } else {
          commit();
        }
      };
      el.addEventListener("loadeddata", () => {
        if (el !== videoEl) return;
        if (
          !isAudioOnly &&
          el.videoWidth > 0 &&
          el.videoHeight > 0 &&
          typeof el.requestVideoFrameCallback !== "function"
        ) {
          videoFramePainted = true;
        } else {
          markPausedFrameReady();
        }
        sendPlayback(true);
      });
      el.addEventListener("seeked", () => {
        if (el !== videoEl) return;
        markPausedFrameReady();
      });
      el.addEventListener("playing", () => {
        if (el !== videoEl) return;
        currentError = null;
        isPlaying = true;
        isEnded = false;
        isBuffering = false;
        if (
          !isAudioOnly &&
          el.videoWidth > 0 &&
          el.videoHeight > 0 &&
          typeof el.requestVideoFrameCallback !== "function"
        ) {
          videoFramePainted = true;
        }
        ns.isPlaying = true;
        sound?.tick();
        sendPlayback(true);
      });
      el.addEventListener("canplay", () => {
        if (el !== videoEl) return;
        isBuffering = false;
        sendPlayback(true);
      });
      el.addEventListener("waiting", () => {
        if (el !== videoEl) return;
        isBuffering = true;
        sendPlayback(true);
      });
      el.addEventListener("pause", () => {
        if (el !== videoEl) return;
        isPlaying = false;
        isBuffering = false;
        ns.isPlaying = false;
        if (!isEnded) sendHeartbeat(true, false);
        sendPlayback(true);
      });
      el.addEventListener("timeupdate", () => {
        if (el !== videoEl) return;
        if (!el.paused && !el.ended && !isPlaying) {
          isPlaying = true;
          ns.isPlaying = true;
        }
        if (!el.paused && el.readyState >= 2) isBuffering = false;
        const isLive = isLiveCurrent();
        if (
          !isLive &&
          el.duration > 0 &&
          el.currentTime >= el.duration - 0.35
        ) {
          if (!isEnded) {
            isEnded = true;
            isPlaying = false;
            wantedPlaying = false;
            ns.isPlaying = false;
            sendHeartbeat(true, true);
            sendPlayback(true);
          }
        } else if (isEnded && el.currentTime < el.duration - 1) {
          isEnded = false;
        }
        if (!isLive && isPlaying && !isEnded) {
          sendHeartbeat(false, false);
        }
        sendPlayback(false);
      });
      el.addEventListener("ended", () => {
        if (el !== videoEl || isLiveCurrent()) return;
        isPlaying = false;
        isEnded = true;
        wantedPlaying = false;
        ns.isPlaying = false;
        sendHeartbeat(true, true);
        sendPlayback(true);
      });
    }

    function teardownStream() {
      if (feedTimer) {
        clearInterval(feedTimer);
        feedTimer = null;
      }
      if (activeAbort) {
        try {
          activeAbort.abort();
        } catch {}
        activeAbort = null;
      }
      trackStates = [];
      playurlDataCache = null;
      if (hlsInstance) {
        try {
          hlsInstance.destroy();
        } catch {}
        hlsInstance = null;
      }
      if (activeMs) {
        try {
          if (activeMs.readyState === "open") activeMs.endOfStream();
        } catch {}
        activeMs = null;
      }
      if (activeObjUrl) {
        try {
          URL.revokeObjectURL(activeObjUrl);
        } catch {}
        activeObjUrl = null;
      }
      videoFramePainted = false;
      if (videoEl) {
        try {
          videoEl.pause();
          videoEl.removeAttribute("src");
          videoEl.load();
          videoEl.remove();
        } catch {}
        videoEl = null;
      }
    }

    async function refreshPlayUrlAndRecover(sessionId, resumeSeconds) {
      if (
        sessionId !== currentSessionId ||
        refreshedForSession === sessionId ||
        !currentVideo ||
        isLiveCurrent()
      ) {
        reportError("network", "视频流加载失败，请检查网络后重试");
        return;
      }
      refreshedForSession = sessionId;
      diag("Refreshing expired playurl and resuming playback");
      try {
        const isBangumi = Boolean(
          currentVideo.epId ||
          currentVideo.seasonId ||
          currentVideo.bvid?.startsWith("ss") ||
          currentVideo.bvid?.startsWith("ep"),
        );
        const playRes = isBangumi
          ? await ns.fetchBangumiPlayUrl(
              currentVideo.epId,
              currentCid || currentVideo.cid,
              preferredVodQuality,
            )
          : await ns.fetchVodPlayUrl(
              currentVideo.bvid,
              currentCid || currentVideo.cid,
              preferredVodQuality,
            );
        if (sessionId !== currentSessionId) return;
        const pData = isBangumi
          ? playRes?.result?.video_info || playRes?.result
          : playRes?.data;
        if (!playRes || playRes.code !== 0 || !pData) {
          const classified = classifyApiError(
            playRes?.code,
            playRes?.message,
            isBangumi,
          );
          reportError(classified.code, classified.message);
          return;
        }
        teardownStream();
        if (pData.dash) {
          await startDashPlayback(pData, resumeSeconds, sessionId);
          return;
        }
        if (Array.isArray(pData.durl) && pData.durl.length > 0) {
          await startMp4Playback(pData.durl, pData, resumeSeconds, sessionId);
          return;
        }
        reportError("unavailable", "暂无可用视频线路");
      } catch (err) {
        if (sessionId !== currentSessionId) return;
        diag(`refreshPlayUrl failed: ${err?.message || err}`);
        reportError("network", "视频流加载失败，请检查网络后重试");
      }
    }

    function appendNextSegment(st, sessionId, signal) {
      if (sessionId !== currentSessionId) return;
      if (st.busy || st.sb.updating) return;
      if (st.nextIdx >= st.segments.length) {
        const allDone = trackStates.every(
          (t) => t.nextIdx >= t.segments.length,
        );
        if (allDone && activeMs && activeMs.readyState === "open") {
          const anyUpdating = trackStates.some((t) => t.sb.updating);
          if (!anyUpdating) {
            try {
              activeMs.endOfStream();
            } catch {}
          }
        }
        return;
      }
      const curTime = videoEl?.currentTime || 0;
      const seg = st.segments[st.nextIdx];
      if (seg.startTime > curTime + BUFFER_AHEAD_SEC) return;

      st.busy = true;
      (async () => {
        try {
          // Evict old buffer to stay well below Chromium SourceBuffer memory quota
          if (
            curTime > BACK_KEEP_SEC + 5 &&
            st.sb.buffered.length > 0 &&
            st.sb.buffered.start(0) < curTime - BACK_KEEP_SEC
          ) {
            await waitUpdateEnd(st.sb, () =>
              st.sb.remove(0, curTime - BACK_KEEP_SEC),
            );
            if (sessionId !== currentSessionId) return;
          }
          const buf = await fetchRange(st.urls, seg.start, seg.end, signal);
          if (sessionId !== currentSessionId) return;
          try {
            await waitUpdateEnd(st.sb, () => st.sb.appendBuffer(buf));
          } catch (quotaErr) {
            if (quotaErr?.name === "QuotaExceededError") {
              const evictEnd = Math.max(0, (videoEl?.currentTime || 0) - 5);
              if (evictEnd > 0) {
                await waitUpdateEnd(st.sb, () => st.sb.remove(0, evictEnd));
              }
              await waitUpdateEnd(st.sb, () => st.sb.appendBuffer(buf));
            } else {
              throw quotaErr;
            }
          }
          st.nextIdx++;
          st.busy = false;
          appendNextSegment(st, sessionId, signal);
        } catch (err) {
          st.busy = false;
          if (signal.aborted || sessionId !== currentSessionId) return;
          diag(`DASH segment fetch error: ${err?.message || err}`);
          const pos = videoEl?.currentTime || 0;
          void refreshPlayUrlAndRecover(sessionId, pos);
        }
      })();
    }

    function waitIdle(sb) {
      if (!sb || !sb.updating) return Promise.resolve();
      return new Promise((resolve) => {
        sb.addEventListener("updateend", () => resolve(), { once: true });
      });
    }

    function waitUpdateEnd(sb, action) {
      return new Promise((resolve, reject) => {
        const finish = () => {
          sb.removeEventListener("updateend", onEnd);
          sb.removeEventListener("error", onErr);
          resolve();
        };
        const onEnd = () => finish();
        const onErr = (e) => {
          sb.removeEventListener("updateend", onEnd);
          sb.removeEventListener("error", onErr);
          reject(e);
        };
        sb.addEventListener("updateend", onEnd);
        sb.addEventListener("error", onErr);
        try {
          action();
        } catch (err) {
          sb.removeEventListener("updateend", onEnd);
          sb.removeEventListener("error", onErr);
          reject(err);
        }
      });
    }

    async function startDashPlayback(data, startSeconds, sessionId) {
      const picked = pickDashTracks(
        data.dash,
        preferredVodQuality,
        isAudioOnly,
      );
      if (!picked || (!picked.video && !picked.audio)) {
        reportError("decode", "当前视频编码暂不支持播放");
        return;
      }
      currentEngine = "mse";
      currentError = null;
      playurlDataCache = data;
      currentQualities = extractVodQualities(data);
      if (picked.video) {
        actualVodQuality = picked.video.id;
      } else {
        // Audio-only mode keeps reporting the user's preferred quality for display
        actualVodQuality = preferredVodQuality;
      }
      sentQualitiesKey = "";

      const el = ensureVideoElement(false);
      videoFramePainted = false;
      armVideoFrameReady(el, sessionId);
      const ms = new MediaSource();
      activeMs = ms;
      const objUrl = URL.createObjectURL(ms);
      activeObjUrl = objUrl;
      const controller = new AbortController();
      activeAbort = controller;

      el.src = objUrl;

      await new Promise((resolve, reject) => {
        const onOpen = () => {
          ms.removeEventListener("sourceopen", onOpen);
          resolve();
        };
        ms.addEventListener("sourceopen", onOpen);
        setTimeout(() => reject(new Error("sourceopen timeout")), 6000);
      });
      if (sessionId !== currentSessionId) return;

      if (data.dash.duration) {
        try {
          ms.duration = data.dash.duration;
        } catch {}
      }

      // CRITICAL for Chromium/WebView2 MSE: ALL addSourceBuffer() calls MUST happen
      // synchronously BEFORE any appendBuffer(initBuf) finishes, otherwise ChunkDemuxer
      // transitions to INITIALIZED and rejects later addSourceBuffer() with QuotaExceededError.
      const setupTrack = async ({ track, isVideo, mime, sb }) => {
        const sbBase = track.SegmentBase || track.segment_base;
        const initRange = parseRangeStr(
          sbBase?.Initialization || sbBase?.initialization,
        );
        const idxRange = parseRangeStr(
          sbBase?.indexRange || sbBase?.index_range,
        );
        const urls = trackUrls(track);
        if (!initRange || !idxRange || urls.length === 0) {
          throw new Error("missing_segment_base");
        }
        const [initBuf, idxBuf] = await Promise.all([
          fetchRange(urls, initRange.start, initRange.end, controller.signal),
          fetchRange(urls, idxRange.start, idxRange.end, controller.signal),
        ]);
        if (sessionId !== currentSessionId) return null;
        const segments = parseSidx(idxBuf, idxRange.start);
        if (!segments || segments.length === 0) {
          throw new Error("sidx_parse_failed");
        }
        await waitUpdateEnd(sb, () => sb.appendBuffer(initBuf));
        const resumeAt = startSeconds > 0 ? startSeconds : 0;
        return {
          isVideo,
          sb,
          mime,
          codecPrefix: (track.codecs || "").split(".")[0],
          urls,
          segments,
          nextIdx: findSegmentIndex(segments, resumeAt),
          busy: false,
        };
      };

      try {
        const pendingTracks = [];
        if (picked.video) {
          const mime = `${picked.video.mimeType || picked.video.mime_type || "video/mp4"}; codecs="${picked.video.codecs}"`;
          pendingTracks.push({
            track: picked.video,
            isVideo: true,
            mime,
            sb: ms.addSourceBuffer(mime),
          });
        }
        if (picked.audio) {
          const mime = `${picked.audio.mimeType || picked.audio.mime_type || "audio/mp4"}; codecs="${picked.audio.codecs}"`;
          pendingTracks.push({
            track: picked.audio,
            isVideo: false,
            mime,
            sb: ms.addSourceBuffer(mime),
          });
        }
        if (pendingTracks.length === 0) {
          reportError("decode", "当前视频轨道初始化失败");
          return;
        }
        const settled = await Promise.all(pendingTracks.map(setupTrack));
        if (sessionId !== currentSessionId) return;
        const nextStates = settled.filter(Boolean);
        if (nextStates.length === 0) {
          reportError("decode", "当前视频轨道初始化失败");
          return;
        }
        trackStates = nextStates;
        if (startSeconds > 0) {
          el.currentTime = startSeconds;
        }
        for (const st of trackStates) {
          appendNextSegment(st, sessionId, controller.signal);
        }
        feedTimer = setInterval(() => {
          if (sessionId !== currentSessionId || !activeAbort) return;
          const sig = activeAbort.signal;
          for (const st of trackStates) {
            appendNextSegment(st, sessionId, sig);
          }
        }, 500);
        if (wantedPlaying) {
          el.play().catch(() => {});
        }
        sendPlayback(true);
      } catch (err) {
        if (controller.signal.aborted || sessionId !== currentSessionId) return;
        diag(`DASH init error: ${err?.message || err}`);
        void refreshPlayUrlAndRecover(sessionId, startSeconds);
      }
    }

    async function startMp4Playback(durl, data, startSeconds, sessionId) {
      const urls = [];
      if (durl[0]?.url) urls.push(durl[0].url);
      if (Array.isArray(durl[0]?.backup_url)) urls.push(...durl[0].backup_url);
      if (urls.length === 0) {
        reportError("unavailable", "暂无可用视频线路");
        return;
      }
      currentEngine = "mp4";
      currentError = null;
      currentQualities = extractVodQualities(data);
      sentQualitiesKey = "";
      let urlIdx = 0;
      let retriedNoCors = false;
      const el = ensureVideoElement(true);
      videoFramePainted = false;
      armVideoFrameReady(el, sessionId);
      el.onerror = () => {
        if (sessionId !== currentSessionId) return;
        if (!retriedNoCors) {
          retriedNoCors = true;
          const noCo = ensureVideoElement(false);
          videoFramePainted = false;
          armVideoFrameReady(noCo, sessionId);
          noCo.onerror = el.onerror;
          noCo.src = urls[urlIdx];
          if (startSeconds > 0) noCo.currentTime = startSeconds;
          if (wantedPlaying) noCo.play().catch(() => {});
          return;
        }
        if (urlIdx + 1 < urls.length) {
          urlIdx++;
          const nextEl = ensureVideoElement(false);
          videoFramePainted = false;
          armVideoFrameReady(nextEl, sessionId);
          nextEl.onerror = el.onerror;
          nextEl.src = urls[urlIdx];
          if (startSeconds > 0) nextEl.currentTime = startSeconds;
          if (wantedPlaying) nextEl.play().catch(() => {});
          return;
        }
        reportError("network", "MP4 视频流播放失败，请重试");
      };
      el.src = urls[0];
      if (startSeconds > 0) {
        el.addEventListener(
          "loadedmetadata",
          () => {
            if (sessionId === currentSessionId) el.currentTime = startSeconds;
          },
          { once: true },
        );
      }
      if (wantedPlaying) el.play().catch(() => {});
      sendPlayback(true);
    }

    async function playVodOrBangumi(video, page, startSeconds, sessionId) {
      try {
        currentError = null;
        isBuffering = true;
        sessionPlayedBase = startSeconds || 0;
        lastHeartbeatAt = 0;
        sendPlayback(true);
        const isBangumi = Boolean(
          video.epId ||
          video.seasonId ||
          video.bvid?.startsWith("ss") ||
          video.bvid?.startsWith("ep"),
        );

        if (isBangumi) {
          let epId = video.epId;
          let seasonId = video.seasonId;
          if (!epId && video.bvid?.startsWith("ep"))
            epId = Number(video.bvid.slice(2));
          if (!seasonId && video.bvid?.startsWith("ss"))
            seasonId = Number(video.bvid.slice(2));

          const detail = await ns.fetchBangumiSeason(seasonId, epId);
          if (sessionId !== currentSessionId) return;
          const result = detail?.result;
          if (!result) {
            const classified = classifyApiError(
              detail?.code,
              detail?.message,
              true,
            );
            reportError(classified.code, classified.message);
            return;
          }
          currentSeasonType = Number(result.type || 1);
          const eps = (result.episodes || []).map(ns.mapBangumiEpisode);
          currentEpisodes = eps;
          const targetEp =
            eps.find((e) => e.epId === epId) ||
            eps.find((e) => !e.isPreview) ||
            eps[0];
          if (!targetEp) {
            reportError("unavailable", "暂无可播放剧集");
            return;
          }
          if (targetEp.isPreview) {
            reportError("vip_required", "该剧集需要大会员权限或仅支持试看");
            return;
          }
          epId = targetEp.epId;
          currentAid = Number(targetEp.aid || 0);
          currentCid = Number(targetEp.cid || 0);
          currentVideo = {
            ...video,
            epId,
            seasonId: result.season_id || seasonId,
            cid: targetEp.cid,
            title: targetEp.longTitle
              ? `${result.title || video.title} · ${targetEp.title} ${targetEp.longTitle}`
              : `${result.title || video.title} · ${targetEp.title}`,
            artwork:
              ns.formatPic(result.cover, "hd") ||
              targetEp.cover ||
              video.artwork,
            duration: targetEp.duration || video.duration,
          };
          const playRes = await ns.fetchBangumiPlayUrl(
            epId,
            targetEp.cid,
            preferredVodQuality,
          );
          if (sessionId !== currentSessionId) return;
          const pData = playRes?.result?.video_info || playRes?.result;
          if (!playRes || playRes.code !== 0) {
            const classified = classifyApiError(
              playRes?.code,
              playRes?.message,
              true,
            );
            reportError(classified.code, classified.message);
            return;
          }
          if (pData?.is_preview === 1) {
            reportError("vip_required", "该剧集需要大会员权限或仅支持试看");
            return;
          }
          if (pData?.dash) {
            await startDashPlayback(pData, startSeconds, sessionId);
            return;
          }
          if (Array.isArray(pData?.durl) && pData.durl.length > 0) {
            await startMp4Playback(pData.durl, pData, startSeconds, sessionId);
            return;
          }
          reportError("unavailable", "暂无可用播放线路");
          return;
        }

        // Standard VOD video
        const viewRes = await ns.fetchVodView(video.bvid);
        if (sessionId !== currentSessionId) return;
        const vData = viewRes?.data;
        if (!vData) {
          const classified = classifyApiError(
            viewRes?.code,
            viewRes?.message,
            false,
          );
          reportError(classified.code, classified.message);
          return;
        }
        const pages = (vData.pages || []).map((p) => ({
          cid: p.cid,
          page: p.page,
          part: ns.cleanText(p.part) || `第${p.page}集`,
          duration: p.duration || 0,
        }));
        currentPages = pages;
        const pageEntry = pages.find((p) => p.page === page) || pages[0];
        const cid = pageEntry?.cid || vData.cid || video.cid;
        if (!cid) {
          reportError("unavailable", "未找到视频流信息");
          return;
        }
        const realBvid = vData.bvid || video.bvid;
        currentAid = Number(vData.aid || 0);
        currentCid = Number(cid);
        currentVideo = {
          ...video,
          bvid: realBvid,
          cid,
          title: ns.cleanText(vData.title) || video.title,
          author: ns.cleanText(vData.owner?.name) || video.author,
          mid: vData.owner?.mid ? String(vData.owner.mid) : video.mid,
          artwork: ns.formatPic(vData.pic, "hd") || video.artwork,
          duration: pageEntry?.duration || vData.duration || video.duration,
        };

        const playRes = await ns.fetchVodPlayUrl(
          realBvid,
          cid,
          preferredVodQuality,
        );
        if (sessionId !== currentSessionId) return;
        const pData = playRes?.data;
        if (!playRes || playRes.code !== 0 || !pData) {
          const classified = classifyApiError(
            playRes?.code,
            playRes?.message,
            false,
          );
          reportError(classified.code, classified.message);
          return;
        }
        if (pData.dash) {
          await startDashPlayback(pData, startSeconds, sessionId);
          return;
        }
        if (Array.isArray(pData.durl) && pData.durl.length > 0) {
          await startMp4Playback(pData.durl, pData, startSeconds, sessionId);
          return;
        }
        reportError("unavailable", "暂无可用视频线路");
      } catch (err) {
        if (sessionId !== currentSessionId) return;
        diag(`playVodOrBangumi error: ${err?.message || err}`);
        reportError("network", "视频流加载失败，请检查网络后重试");
      }
    }

    async function playLiveRoom(video, sessionId) {
      try {
        currentError = null;
        isBuffering = true;
        const roomId = Number(
          video.roomId || String(video.bvid || "").replace("live:", ""),
        );
        if (!roomId) {
          reportError("unavailable", "无效的直播间地址");
          return;
        }
        currentVideo = {
          ...video,
          bvid: `live:${roomId}`,
          roomId,
          isLive: true,
        };
        sendPlayback(true);

        const [infoRes, playRes] = await Promise.all([
          ns.fetchLiveRoomInfo(roomId).catch(() => null),
          ns.fetchLivePlayInfo(roomId, currentLiveQuality),
        ]);
        if (sessionId !== currentSessionId) return;

        if (infoRes?.code === 0 && infoRes?.data) {
          const rInfo = infoRes.data.room_info;
          const aInfo = infoRes.data.anchor_info;
          currentVideo = {
            ...currentVideo,
            title: ns.cleanText(rInfo?.title) || currentVideo.title,
            author:
              ns.cleanText(aInfo?.base_info?.uname) || currentVideo.author,
            mid: aInfo?.base_info?.uid
              ? String(aInfo.base_info.uid)
              : currentVideo.mid,
            artwork: ns.formatPic(rInfo?.cover, "hd") || currentVideo.artwork,
          };
          if (
            typeof rInfo?.live_status === "number" &&
            rInfo.live_status !== 1
          ) {
            reportError("offline", "主播当前未开播");
            return;
          }
        }

        if (playRes?.code && playRes.code !== 0) {
          const classified = classifyApiError(
            playRes.code,
            playRes.message,
            false,
          );
          reportError(classified.code, classified.message);
          return;
        }

        const playurl = playRes?.data?.playurl_info?.playurl;
        const hlsUrls = resolveLiveHlsUrl(playurl);
        if (
          !hlsUrls ||
          hlsUrls.length === 0 ||
          !window.Hls ||
          !window.Hls.isSupported()
        ) {
          reportError("unavailable", "该直播间暂无可用的 HLS 播放线路");
          return;
        }

        currentEngine = "hls";
        currentQualities = extractLiveQualities(playurl);
        sentQualitiesKey = "";

        const el = ensureVideoElement(false);
        videoFramePainted = false;
        armVideoFrameReady(el, sessionId);
        const hls = new window.Hls({
          lowLatencyMode: true,
          enableWorker: false,
          backBufferLength: 15,
          maxBufferLength: 20,
        });
        hlsInstance = hls;
        let urlIndex = 0;
        let mediaRecoveries = 0;
        let networkRestarted = false;
        hls.on(window.Hls.Events.ERROR, (_evt, data) => {
          if (sessionId !== currentSessionId || !data?.fatal) return;
          if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
            if (!networkRestarted) {
              networkRestarted = true;
              hls.startLoad();
              return;
            }
            if (urlIndex + 1 < hlsUrls.length) {
              urlIndex++;
              networkRestarted = false;
              hls.loadSource(hlsUrls[urlIndex]);
              return;
            }
          }
          if (
            data.type === window.Hls.ErrorTypes.MEDIA_ERROR &&
            mediaRecoveries < 2
          ) {
            mediaRecoveries++;
            hls.recoverMediaError();
            return;
          }
          reportError("network", "直播线路连接中断，请点击刷新线路重试");
        });
        hls.loadSource(hlsUrls[0]);
        hls.attachMedia(el);
        if (wantedPlaying) {
          el.play().catch(() => {});
        }
        sendPlayback(true);
      } catch (err) {
        if (sessionId !== currentSessionId) return;
        diag(`playLiveRoom error: ${err?.message || err}`);
        reportError("network", "直播加载失败，请检查网络后重试");
      }
    }

    async function switchVodQuality(newQ) {
      preferredVodQuality = newQ;
      if (!videoEl || !currentVideo || isLiveCurrent()) return;
      if (isAudioOnly) {
        actualVodQuality = newQ;
        sendPlayback(true);
        return;
      }
      if (!playurlDataCache?.dash) {
        if (currentEngine === "mp4") {
          const pos = videoEl.currentTime || 0;
          const sid = ++currentSessionId;
          teardownStream();
          await playVodOrBangumi(currentVideo, currentPage, pos, sid);
        }
        return;
      }
      const picked = pickDashTracks(playurlDataCache.dash, newQ, false);
      if (!picked || !picked.video) return;
      actualVodQuality = picked.video.id;
      const vState = trackStates.find((t) => t.isVideo);
      if (!vState) return;

      const cachedData = playurlDataCache;
      const newPrefix = (picked.video.codecs || "").split(".")[0];
      if (
        newPrefix !== vState.codecPrefix ||
        !activeMs ||
        activeMs.readyState !== "open"
      ) {
        // Codec changed: cleanly restart at currentTime
        const pos = videoEl.currentTime || 0;
        const sid = ++currentSessionId;
        teardownStream();
        await startDashPlayback(cachedData, pos, sid);
        return;
      }

      // Same codec family: hot-swap video track seamlessly
      const sid = currentSessionId;
      if (activeAbort) {
        try {
          activeAbort.abort();
        } catch {}
      }
      const controller = new AbortController();
      activeAbort = controller;
      for (const st of trackStates) {
        if (!st.isVideo) st.busy = false;
      }
      try {
        const sbBase = picked.video.SegmentBase || picked.video.segment_base;
        const initRange = parseRangeStr(
          sbBase?.Initialization || sbBase?.initialization,
        );
        const idxRange = parseRangeStr(
          sbBase?.indexRange || sbBase?.index_range,
        );
        const urls = trackUrls(picked.video);
        const [initBuf, idxBuf] = await Promise.all([
          fetchRange(urls, initRange.start, initRange.end, controller.signal),
          fetchRange(urls, idxRange.start, idxRange.end, controller.signal),
        ]);
        if (sid !== currentSessionId) return;
        const segments = parseSidx(idxBuf, idxRange.start);
        if (!segments || segments.length === 0) return;

        await waitIdle(vState.sb);
        if (sid !== currentSessionId) return;
        const cur = videoEl.currentTime || 0;
        if (vState.sb.buffered.length > 0) {
          const endBuf = vState.sb.buffered.end(vState.sb.buffered.length - 1);
          if (endBuf > cur + 1.5) {
            await waitUpdateEnd(vState.sb, () =>
              vState.sb.remove(cur + 1.0, endBuf + 0.1),
            );
          }
        }
        await waitUpdateEnd(vState.sb, () => vState.sb.appendBuffer(initBuf));
        vState.urls = urls;
        vState.segments = segments;
        vState.nextIdx = findSegmentIndex(segments, cur);
        vState.busy = false;
        for (const st of trackStates) {
          appendNextSegment(st, sid, controller.signal);
        }
        sendPlayback(true);
      } catch (err) {
        if (controller.signal.aborted || sid !== currentSessionId) return;
        diag(
          `quality hot-swap failed, restarting stream: ${err?.message || err}`,
        );
        const pos = videoEl.currentTime || 0;
        const nextSid = ++currentSessionId;
        teardownStream();
        await startDashPlayback(cachedData, pos, nextSid);
      }
    }

    async function applyAudioOnly(on) {
      const next = Boolean(on);
      if (isAudioOnly === next) {
        sendPlayback(true);
        return;
      }
      isAudioOnly = next;
      if (
        !currentVideo ||
        isLiveCurrent() ||
        currentError ||
        !playurlDataCache?.dash
      ) {
        sendPlayback(true);
        return;
      }
      const cachedData = playurlDataCache;
      const pos =
        videoEl && Number.isFinite(videoEl.currentTime)
          ? videoEl.currentTime
          : lastKnownPosition;
      lastKnownPosition = pos;
      const sid = ++currentSessionId;
      isBuffering = true;
      teardownStream();
      sendPlayback(true);
      await startDashPlayback(cachedData, pos, sid);
    }

    return {
      handleCommand(cmd) {
        const { action } = cmd;
        if (action === "cab") {
          sound?.apply?.(cmd);
          return;
        }
        if (action === "crop") {
          document.documentElement.classList.toggle(
            "westplay-crop",
            Boolean(cmd.on),
          );
          return;
        }
        if (action === "audioOnly") {
          void applyAudioOnly(cmd.on);
          return;
        }
        if (action === "volume") {
          if (typeof cmd.percent === "number") {
            currentVolume = cmd.percent;
            if (videoEl) {
              videoEl.volume = Math.max(0, Math.min(1, currentVolume / 100));
            }
          }
          return;
        }
        if (action === "rate") {
          if (typeof cmd.rate === "number") {
            currentRate = cmd.rate;
            if (videoEl) videoEl.playbackRate = currentRate;
            sendPlayback(true);
          }
          return;
        }
        if (action === "quality") {
          if (typeof cmd.quality === "number") {
            if (cmd.isLive) {
              currentLiveQuality = cmd.quality;
              if (isLiveCurrent()) {
                const sid = ++currentSessionId;
                teardownStream();
                void playLiveRoom(currentVideo, sid);
              }
            } else {
              void switchVodQuality(cmd.quality);
            }
          }
          return;
        }
        if (action === "play") {
          wantedPlaying = true;
          isEnded = false;
          currentError = null;
          ns.isPlaying = true;
          if (cmd.page) currentPage = cmd.page;
          if (cmd.video) {
            sendHeartbeat(true, false);
            const sid = ++currentSessionId;
            teardownStream();
            currentAid = 0;
            currentCid = cmd.video.cid || 0;
            currentSeasonType = 0;
            currentPages = [];
            currentEpisodes = [];
            currentQualities = null;
            sentQualitiesKey = "";
            sentPagesKey = "";
            sentEpisodesKey = "";
            currentVideo = cmd.video;
            const startSeconds =
              typeof cmd.startSeconds === "number" && cmd.startSeconds > 0
                ? cmd.startSeconds
                : 0;
            lastKnownPosition = startSeconds;
            if (
              cmd.video.isLive ||
              cmd.video.roomId ||
              cmd.video.bvid?.startsWith("live:")
            ) {
              void playLiveRoom(cmd.video, sid);
            } else {
              void playVodOrBangumi(cmd.video, currentPage, startSeconds, sid);
            }
          } else {
            if (videoEl) {
              videoEl.play().catch(() => {});
            }
            sendPlayback(true);
          }
          return;
        }
        if (action === "pause") {
          wantedPlaying = false;
          isPlaying = false;
          ns.isPlaying = false;
          if (videoEl) {
            try {
              videoEl.pause();
            } catch {}
          }
          sendHeartbeat(true, false);
          sendPlayback(true);
          return;
        }
        if (action === "seek") {
          isEnded = false;
          if (videoEl && typeof cmd.seconds === "number") {
            const target = Math.max(0, cmd.seconds);
            lastKnownPosition = target;
            videoEl.currentTime = target;
            if (trackStates.length > 0) {
              if (activeAbort) {
                try {
                  activeAbort.abort();
                } catch {}
              }
              const controller = new AbortController();
              activeAbort = controller;
              const sid = currentSessionId;
              for (const st of trackStates) {
                st.busy = false;
                let bufferedEnd = null;
                for (let i = 0; i < st.sb.buffered.length; i++) {
                  if (
                    target >= st.sb.buffered.start(i) &&
                    target <= st.sb.buffered.end(i)
                  ) {
                    bufferedEnd = st.sb.buffered.end(i);
                    break;
                  }
                }
                st.nextIdx = findSegmentIndex(
                  st.segments,
                  bufferedEnd !== null ? bufferedEnd : target,
                );
                void waitIdle(st.sb).then(() => {
                  appendNextSegment(st, sid, controller.signal);
                });
              }
            }
            if (wantedPlaying) videoEl.play().catch(() => {});
            sendHeartbeat(true, false);
            sendPlayback(true);
          }
          return;
        }
        if (action === "stop") {
          sendHeartbeat(true, false);
          ++currentSessionId;
          wantedPlaying = false;
          isPlaying = false;
          isEnded = false;
          currentError = null;
          ns.isPlaying = false;
          currentVideo = null;
          currentAid = 0;
          currentCid = 0;
          currentPages = [];
          currentEpisodes = [];
          currentQualities = null;
          lastKnownPosition = 0;
          teardownStream();
          post({ type: "playback", playback: null });
        }
      },
    };
  };

  ns.createMseController = createMseController;
})();
