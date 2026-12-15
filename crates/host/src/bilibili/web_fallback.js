// WestPlay Bilibili Engine: Official web page fallback controller (for danmaku & protected streams).
(() => {
  if (!location.hostname.includes("bilibili.com") || window.top !== window)
    return;

  const ns = window.__wpBili;
  if (!ns) return;
  const { post, apiFetch, cleanText, formatPic } = ns;

  const createWebFallbackController = () => {
    const hookedMedia = new WeakSet();
    let currentMedia = null;
    let currentVideo = null;
    let currentPage = 1;
    let currentPages = [];
    let currentVodQuality = 64;
    let currentLiveQuality = 150;
    let currentRate = 1.0;
    let currentVolume = 100;
    let isDanmakuOn = false;
    let lastDanmakuSyncAt = 0;
    let pendingStartSeconds = 0;
    let wantedPlaying =
      location.pathname.includes("/video/") ||
      location.hostname.includes("live.bilibili.com") ||
      location.pathname.includes("/bangumi/play/");
    let isPlaying = wantedPlaying;
    let isEnded = false;
    let isBuffering = false;
    let lastPlaybackSentAt = 0;
    let sentQualitiesKey = "";
    let sentPagesKey = "";
    let lastFetchedRoomId = 0;

    const sound = window.westplayCabSound?.(() => currentMedia, post);
    setInterval(() => {
      if (currentMedia && !currentMedia.paused) sound?.tick();
    }, 250);

    // Full-bleed video + danmaku CSS
    const style = document.createElement("style");
    style.id = "westplay-bilibili-style";
    style.textContent = `
      html, body {
        background: #000 !important;
        overflow: hidden !important;
        margin: 0 !important;
        padding: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
      }
      body * {
        visibility: hidden !important;
      }
      #bilibili-player,
      .bpx-player-container,
      #live-player,
      #live-room-player,
      .live-player-mian,
      .web-player,
      .web-player-module,
      .web-player-inject-wrap,
      .web-player-video-wrap,
      .video-container,
      #player-ctnr,
      .live-room-player,
      .player-section,
      .live-player-mounter,
      .bpx-player-video-area,
      .bpx-player-video-perch,
      .bpx-player-video-wrap,
      video {
        visibility: visible !important;
      }
      #bilibili-player,
      .bpx-player-container,
      #live-player,
      #live-room-player,
      .live-player-mian,
      .web-player,
      .web-player-module,
      .web-player-inject-wrap,
      .web-player-video-wrap,
      .video-container,
      #player-ctnr,
      .live-room-player,
      .player-section,
      .live-player-mounter {
        position: fixed !important;
        inset: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        left: 0 !important;
        top: 0 !important;
        z-index: 2147483640 !important;
        background: transparent !important;
        overflow: hidden !important;
      }
      video {
        visibility: visible !important;
        position: fixed !important;
        inset: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        left: 0 !important;
        top: 0 !important;
        background: transparent !important;
        object-fit: contain !important;
        z-index: 2147483645 !important;
      }
      canvas {
        display: none !important;
        visibility: hidden !important;
      }
      html.westplay-crop video,
      html.westplay-crop canvas {
        object-fit: cover !important;
      }
      .bpx-player-dm-wrap,
      .bpx-player-row-dm-wrap,
      .bili-danmaku-x-container,
      .danmaku-wrap,
      .danmaku-canvas-box {
        display: none !important;
        visibility: hidden !important;
      }
      .video-cover,
      .web-player-mask,
      .player-mask,
      .live-cover,
      .bili-header,
      .bpx-player-control-wrap,
      .login-dialog-wrapper,
      .bili-mini-mask,
      .van-popover,
      .bpx-player-toast-wrap,
      .bili-guide-box,
      .bpx-player-state-paused,
      .bpx-player-loading-panel,
      .bpx-player-black-side,
      .bpx-player-ending-wrap,
      .bpx-player-shadow,
      .bpx-player-pop-wrap,
      .bpx-player-dialog-wrap,
      .bpx-player-cmd-dm-wrap,
      .bpx-player-electric-panel,
      .web-player-controller-wrap,
      .web-player-danmaku,
      .chat-history-panel,
      .gift-panel,
      .side-bar-cntr,
      .announcement-cntr,
      #aside-area-vm,
      #sidebar-vm,
      #gift-control-vm,
      .gift-control-section,
      #head-info-vm,
      .header-info-ctnr,
      .player-and-aside-area aside,
      .live-title,
      .rank-cntr,
      .web-player-ending-panel,
      .web-player-watermark,
      .live-sidebar,
      .room-player-aside,
      #web-player__bottom-bar__container {
        display: none !important;
        visibility: hidden !important;
        opacity: 0 !important;
        pointer-events: none !important;
      }
      html.westplay-danmaku-on .bpx-player-dm-wrap,
      html.westplay-danmaku-on .bpx-player-row-dm-wrap,
      html.westplay-danmaku-on .bili-danmaku-x-container,
      html.westplay-danmaku-on .web-player-danmaku,
      html.westplay-danmaku-on .danmaku-wrap,
      html.westplay-danmaku-on .danmaku-canvas-box {
        display: block !important;
        visibility: visible !important;
        opacity: 1 !important;
        position: fixed !important;
        inset: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        left: 0 !important;
        top: 0 !important;
        background: transparent !important;
        pointer-events: none !important;
        overflow: hidden !important;
        z-index: 2147483646 !important;
      }
      html.westplay-danmaku-on .bpx-player-dm-wrap *,
      html.westplay-danmaku-on .bpx-player-row-dm-wrap *,
      html.westplay-danmaku-on .bili-danmaku-x-container *,
      html.westplay-danmaku-on .web-player-danmaku *,
      html.westplay-danmaku-on .danmaku-wrap *,
      html.westplay-danmaku-on .danmaku-canvas-box * {
        visibility: visible !important;
        pointer-events: none !important;
      }
      html.westplay-danmaku-on .bpx-player-dm-wrap canvas,
      html.westplay-danmaku-on .bpx-player-row-dm-wrap canvas,
      html.westplay-danmaku-on .web-player-danmaku canvas,
      html.westplay-danmaku-on .danmaku-wrap canvas,
      html.westplay-danmaku-on .danmaku-canvas-box canvas {
        display: block !important;
        visibility: visible !important;
        opacity: 1 !important;
        position: fixed !important;
        inset: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        left: 0 !important;
        top: 0 !important;
        background: transparent !important;
        object-fit: contain !important;
        pointer-events: none !important;
        z-index: 2147483646 !important;
      }
      .bpx-player-dm-root,
      .bpx-player-sending-bar,
      .bpx-player-sending-area,
      .bpx-player-dm-hint,
      .bpx-player-dm-setting,
      .bpx-player-dm-switch,
      .bpx-player-dm-input,
      .bpx-player-dm-btn-send,
      .web-player-danmaku-input,
      .danmaku-sender {
        display: none !important;
        visibility: hidden !important;
        opacity: 0 !important;
        pointer-events: none !important;
      }
    `;

    const addStyle = () => {
      const parent = document.head || document.documentElement;
      if (parent && !document.getElementById(style.id)) {
        parent.appendChild(style);
      }
    };
    addStyle();
    document.addEventListener("DOMContentLoaded", addStyle);

    const isLiveRoute = () =>
      location.hostname.includes("live.bilibili.com") ||
      location.pathname.includes("/live/");

    const extractDomQualities = () => {
      if (isLiveRoute()) {
        const liveItems = Array.from(
          document.querySelectorAll(
            ".quality-it, .web-player-quality-item, [data-qn]",
          ),
        );
        const parsed = liveItems
          .map((el) => ({
            quality: Number(el.getAttribute("data-qn") || 0),
            label: cleanText(el.textContent),
          }))
          .filter((x) => x.quality > 0 && x.label);
        if (parsed.length > 0) return parsed;
        return [
          { quality: 10000, label: "原画 (超高清)" },
          { quality: 400, label: "蓝光 (高码率)" },
          { quality: 250, label: "超清 1080P" },
          { quality: 150, label: "高清 720P" },
          { quality: 80, label: "流畅 480P" },
        ];
      }
      const vodItems = Array.from(
        document.querySelectorAll(
          ".bpx-player-ctrl-quality-menu-item, .bpx-player-ctrl-quality-item",
        ),
      );
      const parsed = vodItems
        .map((el) => ({
          quality: Number(
            el.getAttribute("data-value") ||
              el.getAttribute("data-quality") ||
              0,
          ),
          label: cleanText(el.textContent),
        }))
        .filter((x) => x.quality > 0 && x.label);
      if (parsed.length > 0) return parsed;
      return [
        { quality: 116, label: "1080P 60帧" },
        { quality: 80, label: "1080P 高清" },
        { quality: 64, label: "720P 高清" },
        { quality: 32, label: "480P 清晰" },
        { quality: 16, label: "360P 流畅" },
      ];
    };

    const applyQuality = (targetQ, isLiveHint) => {
      const live = isLiveHint ?? isLiveRoute();
      if (live) {
        currentLiveQuality = targetQ;
        try {
          const items = Array.from(
            document.querySelectorAll(
              ".quality-it, .web-player-quality-item, [data-qn]",
            ),
          );
          const match = items.find(
            (el) => Number(el.getAttribute("data-qn")) === targetQ,
          );
          if (match && typeof match.click === "function") match.click();
        } catch {}
        return;
      }
      currentVodQuality = targetQ;
      try {
        const profile = JSON.parse(
          localStorage.getItem("bpx_player_profile") || "{}",
        );
        profile.media = profile.media || {};
        profile.media.quality = targetQ;
        localStorage.setItem("bpx_player_profile", JSON.stringify(profile));
      } catch {}
      try {
        if (typeof window.player?.requestQuality === "function") {
          window.player.requestQuality(targetQ);
          return;
        }
      } catch {}
      try {
        const items = Array.from(
          document.querySelectorAll(
            ".bpx-player-ctrl-quality-menu-item, .bpx-player-ctrl-quality-item",
          ),
        );
        const match = items.find((el) => {
          const val =
            el.getAttribute("data-value") || el.getAttribute("data-quality");
          return val && Number(val) === targetQ;
        });
        if (match && typeof match.click === "function") match.click();
      } catch {}
    };

    const syncDanmakuProfile = (on) => {
      try {
        const profile = JSON.parse(
          localStorage.getItem("bpx_player_profile") || "{}",
        );
        profile.dmSetting = profile.dmSetting || {};
        if (profile.dmSetting.status !== on) {
          profile.dmSetting.status = on;
          localStorage.setItem("bpx_player_profile", JSON.stringify(profile));
        }
      } catch {}
    };

    const syncDanmakuDomSwitch = (on, force = false) => {
      const now = Date.now();
      if (!force && now - lastDanmakuSyncAt < 800) return;
      try {
        const input = document.querySelector(
          '.bpx-player-dm-switch input[type="checkbox"], .bpx-player-dm-input, .bui-danmaku-switch-input',
        );
        if (
          input &&
          typeof input.checked === "boolean" &&
          input.checked !== on
        ) {
          lastDanmakuSyncAt = now;
          input.click();
          return;
        }
        if (isLiveRoute()) {
          const liveBtn = document.querySelector(
            '.web-player-controller-wrap .danmaku-control, .web-player-icon-danmaku, [data-title*="弹幕"]',
          );
          if (liveBtn) {
            const title =
              liveBtn.getAttribute("title") ||
              liveBtn.getAttribute("data-title") ||
              "";
            const ariaChecked = liveBtn.getAttribute("aria-checked");
            const isOff =
              ariaChecked === "false" ||
              liveBtn.classList.contains("disabled") ||
              liveBtn.classList.contains("off") ||
              title.includes("开启弹幕") ||
              title.includes("打开弹幕");
            const isOn =
              ariaChecked === "true" ||
              liveBtn.classList.contains("active") ||
              title.includes("关闭弹幕");
            if ((on && isOff) || (!on && isOn)) {
              lastDanmakuSyncAt = now;
              if (typeof liveBtn.click === "function") liveBtn.click();
            }
          }
        }
      } catch {}
    };

    const applyDanmaku = (on, forceSwitch = false) => {
      isDanmakuOn = Boolean(on);
      document.documentElement.classList.toggle(
        "westplay-danmaku-on",
        isDanmakuOn,
      );
      syncDanmakuProfile(isDanmakuOn);
      syncDanmakuDomSwitch(isDanmakuOn, forceSwitch);
    };

    const applyPendingSeek = (el) => {
      if (!pendingStartSeconds || pendingStartSeconds <= 0) return;
      if (isLiveRoute()) {
        pendingStartSeconds = 0;
        return;
      }
      if (el.readyState >= 1) {
        const target = pendingStartSeconds;
        pendingStartSeconds = 0;
        try {
          el.currentTime = target;
        } catch {}
      }
    };

    const sendPlayback = (force = true) => {
      if (!currentVideo) return;
      const now = performance.now();
      if (!force && now - lastPlaybackSentAt < 500 && isPlaying && !isEnded)
        return;
      lastPlaybackSentAt = now;

      const isLive = Boolean(currentVideo.isLive || isLiveRoute());
      const dur = isLive
        ? 0
        : currentMedia && Number.isFinite(currentMedia.duration)
          ? currentMedia.duration
          : currentVideo.duration || 0;
      const pos =
        currentMedia && Number.isFinite(currentMedia.currentTime)
          ? currentMedia.currentTime
          : 0;
      const status = isLive
        ? isPlaying
          ? "playing"
          : "paused"
        : isEnded
          ? "ended"
          : isPlaying
            ? "playing"
            : "paused";
      const ready = Boolean(
        currentMedia &&
        currentMedia.readyState >= 2 &&
        (currentMedia.currentTime > 0 || !currentMedia.paused || isEnded),
      );
      const bvidKey = `${currentVideo.bvid || ""}:${currentPage}`;
      const includeQualities = sentQualitiesKey !== bvidKey;
      if (includeQualities) sentQualitiesKey = bvidKey;

      const pagesKey =
        currentPages.length > 0 ? `${bvidKey}:${currentPages.length}` : "";
      const includePages = Boolean(pagesKey && pagesKey !== sentPagesKey);
      if (includePages) sentPagesKey = pagesKey;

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
          engine: "web",
          quality: isLive ? currentLiveQuality : currentVodQuality,
          ...(includeQualities ? { qualities: extractDomQualities() } : {}),
          rate:
            currentMedia && Number.isFinite(currentMedia.playbackRate)
              ? currentMedia.playbackRate
              : currentRate,
          danmaku: isDanmakuOn,
          page: currentPage,
          ...(includePages ? { pages: currentPages } : {}),
          isLive,
          roomId: currentVideo.roomId || undefined,
          seasonId: currentVideo.seasonId || undefined,
          epId: currentVideo.epId || undefined,
          ready,
          buffering: isBuffering,
        },
      });
    };

    const hookMedia = (el) => {
      if (!el || el === currentMedia) return;
      currentMedia = el;
      isBuffering = el.readyState < 2;
      sound?.tick();
      try {
        el.volume = Math.max(0, Math.min(1, currentVolume / 100));
        if (currentRate && currentRate !== 1.0) el.playbackRate = currentRate;
      } catch {}
      applyPendingSeek(el);
      if (!el.paused && !el.ended) {
        isPlaying = true;
        ns.isPlaying = true;
        isEnded = false;
        if (el.readyState >= 2) isBuffering = false;
        sendPlayback(true);
      }
      if (hookedMedia.has(el)) return;
      hookedMedia.add(el);
      el.addEventListener("loadedmetadata", () => {
        applyPendingSeek(el);
        try {
          el.volume = Math.max(0, Math.min(1, currentVolume / 100));
          if (currentRate !== 1.0) el.playbackRate = currentRate;
        } catch {}
      });
      el.addEventListener("play", () => {
        isPlaying = true;
        ns.isPlaying = true;
        isEnded = false;
        sound?.tick();
        sendPlayback(true);
      });
      el.addEventListener("playing", () => {
        isPlaying = true;
        ns.isPlaying = true;
        isEnded = false;
        isBuffering = false;
        sound?.tick();
        sendPlayback(true);
      });
      el.addEventListener("canplay", () => {
        isBuffering = false;
        sendPlayback(true);
      });
      el.addEventListener("waiting", () => {
        isBuffering = true;
        sendPlayback(true);
      });
      el.addEventListener("pause", () => {
        isPlaying = false;
        ns.isPlaying = false;
        isBuffering = false;
        sendPlayback(true);
      });
      el.addEventListener("timeupdate", () => {
        if (!el.paused && !el.ended && !isPlaying) {
          isPlaying = true;
          ns.isPlaying = true;
        }
        if (!el.paused && el.readyState >= 2) isBuffering = false;
        if (isLiveRoute() || currentVideo?.isLive) {
          sendPlayback(false);
          return;
        }
        if (el.duration > 0 && el.currentTime >= el.duration - 0.35) {
          if (!isEnded) {
            isEnded = true;
            isPlaying = false;
            ns.isPlaying = false;
            wantedPlaying = false;
            sendPlayback(true);
          }
        } else if (isEnded && el.currentTime < el.duration - 1) {
          isEnded = false;
        }
        sendPlayback(false);
      });
      el.addEventListener("ended", () => {
        if (isLiveRoute() || currentVideo?.isLive) return;
        isPlaying = false;
        ns.isPlaying = false;
        isEnded = true;
        wantedPlaying = false;
        sendPlayback(true);
      });
    };

    const ensurePlaying = () => {
      if (!wantedPlaying || isEnded) return;
      for (const v of document.querySelectorAll("video")) {
        hookMedia(v);
        if (v.paused) v.play().catch(() => {});
      }
      const playBtn = document.querySelector(
        ".bpx-player-ctrl-play, .web-player-controller-wrap .play-btn, .web-player-start-btn, .room-player-box .play-btn",
      );
      if (
        playBtn &&
        (playBtn.getAttribute("aria-label") === "播放" ||
          playBtn.classList.contains("paused") ||
          playBtn.classList.contains("web-player-start-btn"))
      ) {
        try {
          playBtn.click();
        } catch {}
      }
    };

    const fetchPagelist = async (bvid) => {
      if (!bvid) return;
      try {
        const res = await apiFetch(
          `https://api.bilibili.com/x/player/pagelist?bvid=${bvid}`,
        );
        const data = await res.json();
        if (Array.isArray(data?.data)) {
          currentPages = data.data.map((p) => ({
            cid: p.cid,
            page: p.page,
            part: cleanText(p.part) || `第${p.page}集`,
            duration: p.duration || 0,
          }));
          sendPlayback(true);
        }
      } catch {}
    };

    const fetchLiveRoomInfo = async (roomIdNum) => {
      if (!roomIdNum || roomIdNum === lastFetchedRoomId) return;
      lastFetchedRoomId = roomIdNum;
      try {
        const res = await apiFetch(
          `https://api.live.bilibili.com/xlive/web-room/v1/index/getInfoByRoom?room_id=${roomIdNum}`,
        );
        const json = await res.json();
        if (json?.code === 0 && json?.data && currentVideo) {
          const rInfo = json.data.room_info;
          const aInfo = json.data.anchor_info;
          let updated = false;
          if (
            rInfo?.title &&
            (!currentVideo.title || currentVideo.title === "哔哩哔哩直播")
          ) {
            currentVideo.title = cleanText(rInfo.title);
            updated = true;
          }
          if (
            aInfo?.base_info?.uname &&
            (!currentVideo.author || currentVideo.author === "主播")
          ) {
            currentVideo.author = cleanText(aInfo.base_info.uname);
            updated = true;
          }
          if (aInfo?.base_info?.uid && !currentVideo.mid) {
            currentVideo.mid = String(aInfo.base_info.uid);
            updated = true;
          }
          if (rInfo?.cover && !currentVideo.artwork) {
            currentVideo.artwork = formatPic(rInfo.cover);
            updated = true;
          }
          if (updated) sendPlayback(true);
        }
      } catch {}
    };

    const extractActiveInfo = () => {
      if (isLiveRoute()) {
        const match = location.pathname.match(/\/(\d+)/);
        const roomIdNum =
          (match ? parseInt(match[1], 10) : 0) || currentVideo?.roomId || 0;
        let title = "";
        let author = "";
        let artwork = null;
        let mid = "";
        try {
          const neptune = window.__NEPTUNE_IS_MY_WAIFU__;
          if (neptune?.roomInfoRes?.data) {
            const rInfo = neptune.roomInfoRes.data.room_info;
            const aInfo = neptune.roomInfoRes.data.anchor_info;
            if (rInfo?.title) title = cleanText(rInfo.title);
            if (rInfo?.cover) artwork = formatPic(rInfo.cover);
            if (aInfo?.base_info?.uname)
              author = cleanText(aInfo.base_info.uname);
            if (aInfo?.base_info?.uid) mid = String(aInfo.base_info.uid);
          }
        } catch {}
        if (!currentVideo) {
          currentVideo = {
            bvid: `live:${roomIdNum}`,
            roomId: roomIdNum,
            isLive: true,
            title: title || "哔哩哔哩直播",
            author: author || "主播",
            mid: mid || undefined,
            artwork,
            duration: 0,
          };
          sendPlayback(true);
        } else {
          let changed = false;
          if (
            title &&
            (!currentVideo.title || currentVideo.title === "哔哩哔哩直播")
          ) {
            currentVideo.title = title;
            changed = true;
          }
          if (
            author &&
            (!currentVideo.author || currentVideo.author === "主播")
          ) {
            currentVideo.author = author;
            changed = true;
          }
          if (mid && !currentVideo.mid) {
            currentVideo.mid = mid;
            changed = true;
          }
          if (artwork && !currentVideo.artwork) {
            currentVideo.artwork = artwork;
            changed = true;
          }
          if (changed) sendPlayback(true);
        }
        if (
          roomIdNum &&
          (!currentVideo.title ||
            currentVideo.title === "哔哩哔哩直播" ||
            !currentVideo.author ||
            currentVideo.author === "主播")
        ) {
          void fetchLiveRoomInfo(roomIdNum);
        }
        return;
      }

      if (location.pathname.includes("/bangumi/play/")) {
        const match = location.pathname.match(/\/bangumi\/play\/(ss\d+|ep\d+)/);
        const playId = match ? match[1] : "";
        let title = currentVideo?.title || "哔哩哔哩影视";
        let artwork = currentVideo?.artwork || null;
        let seasonId = currentVideo?.seasonId;
        let epId = currentVideo?.epId;
        try {
          const st = window.__INITIAL_STATE__;
          if (st?.mediaInfo?.title) title = cleanText(st.mediaInfo.title);
          if (st?.mediaInfo?.cover) artwork = formatPic(st.mediaInfo.cover);
          if (st?.mediaInfo?.season_id && !seasonId)
            seasonId = st.mediaInfo.season_id;
          if (st?.epInfo?.id && !epId) epId = st.epInfo.id;
        } catch {}
        if (!epId && playId.startsWith("ep")) epId = Number(playId.slice(2));
        if (!seasonId && playId.startsWith("ss"))
          seasonId = Number(playId.slice(2));

        const matchesExisting =
          currentVideo &&
          (currentVideo.bvid === playId ||
            (epId && currentVideo.epId === epId) ||
            (seasonId && currentVideo.seasonId === seasonId));

        if (!matchesExisting) {
          currentVideo = {
            bvid: playId,
            seasonId,
            epId,
            title,
            author: "哔哩哔哩影视",
            artwork,
            duration: currentMedia?.duration || 0,
          };
          sendPlayback(true);
        } else if (
          (title &&
            title !== "哔哩哔哩影视" &&
            (!currentVideo.title || currentVideo.title === "哔哩哔哩影视")) ||
          (artwork && !currentVideo.artwork) ||
          (seasonId && !currentVideo.seasonId) ||
          (epId && !currentVideo.epId)
        ) {
          currentVideo = {
            ...currentVideo,
            title:
              currentVideo.title && currentVideo.title !== "哔哩哔哩影视"
                ? currentVideo.title
                : title,
            artwork: currentVideo.artwork || artwork,
            seasonId: currentVideo.seasonId || seasonId,
            epId: currentVideo.epId || epId,
          };
          sendPlayback(true);
        }
        return;
      }

      if (!location.pathname.includes("/video/")) return;
      const bvid =
        location.pathname.split("/video/")[1]?.split("/")[0]?.split("?")[0] ||
        "";
      const pageParam = new URLSearchParams(location.search).get("p");
      if (pageParam) currentPage = parseInt(pageParam, 10) || 1;
      let title = "";
      let author = "";
      let artwork = null;
      let mid = "";
      try {
        const st = window.__INITIAL_STATE__;
        if (st?.videoData) {
          if (st.videoData.title) title = cleanText(st.videoData.title);
          if (st.videoData.owner?.name)
            author = cleanText(st.videoData.owner.name);
          if (st.videoData.owner?.mid) mid = String(st.videoData.owner.mid);
          if (st.videoData.pic) artwork = formatPic(st.videoData.pic);
        }
      } catch {}
      if (bvid && (!currentVideo || currentVideo.bvid !== bvid)) {
        currentVideo = {
          bvid,
          title: title || "哔哩哔哩视频",
          author: author || "UP主",
          mid: mid || undefined,
          artwork,
          duration: currentMedia?.duration || 0,
        };
        void fetchPagelist(bvid);
        sendPlayback(true);
      }
    };

    // Periodic DOM & media check while on official page
    setInterval(() => {
      if (!style.isConnected) addStyle();
      document.querySelectorAll("video, audio").forEach(hookMedia);
      extractActiveInfo();
      ensurePlaying();
      syncDanmakuDomSwitch(isDanmakuOn, false);
    }, 1500);

    return {
      handleCommand(cmd) {
        const { action } = cmd;
        if (action === "cab") {
          sound?.apply?.(cmd);
          return;
        }
        if (action === "syncMeta") {
          if (cmd.video) currentVideo = cmd.video;
          if (cmd.page) currentPage = cmd.page;
          if (typeof cmd.startSeconds === "number" && cmd.startSeconds > 0) {
            pendingStartSeconds = cmd.startSeconds;
            if (currentMedia) applyPendingSeek(currentMedia);
          }
          if (typeof cmd.wantedPlaying === "boolean") {
            wantedPlaying = cmd.wantedPlaying;
          }
          if (
            currentVideo?.bvid &&
            !currentVideo.isLive &&
            !currentVideo.bvid.startsWith("ss") &&
            !currentVideo.bvid.startsWith("ep")
          ) {
            void fetchPagelist(currentVideo.bvid);
          }
          sendPlayback(true);
          return;
        }
        if (action === "crop") {
          document.documentElement.classList.toggle(
            "westplay-crop",
            Boolean(cmd.on),
          );
          return;
        }
        if (action === "danmaku") {
          applyDanmaku(Boolean(cmd.on), true);
          sendPlayback(true);
          return;
        }
        if (action === "volume") {
          if (typeof cmd.percent === "number") {
            currentVolume = cmd.percent;
            if (currentMedia) {
              currentMedia.volume = Math.max(
                0,
                Math.min(1, currentVolume / 100),
              );
            }
          }
          return;
        }
        if (action === "rate") {
          if (typeof cmd.rate === "number") {
            currentRate = cmd.rate;
            if (currentMedia) currentMedia.playbackRate = currentRate;
            sendPlayback(true);
          }
          return;
        }
        if (action === "quality") {
          if (typeof cmd.quality === "number") {
            applyQuality(cmd.quality, cmd.isLive);
            sendPlayback(true);
          }
          return;
        }
        if (action === "play") {
          wantedPlaying = true;
          isPlaying = true;
          ns.isPlaying = true;
          isEnded = false;
          ensurePlaying();
          sendPlayback(true);
          return;
        }
        if (action === "pause") {
          wantedPlaying = false;
          isPlaying = false;
          ns.isPlaying = false;
          document.querySelectorAll("video, audio").forEach((el) => {
            try {
              el.pause();
            } catch {}
          });
          sendPlayback(true);
          return;
        }
        if (action === "seek") {
          isEnded = false;
          if (currentMedia && typeof cmd.seconds === "number") {
            currentMedia.currentTime = Math.max(0, cmd.seconds);
            if (wantedPlaying) currentMedia.play().catch(() => {});
            sendPlayback(true);
          }
        }
      },
    };
  };

  ns.createWebFallbackController = createWebFallbackController;
})();
