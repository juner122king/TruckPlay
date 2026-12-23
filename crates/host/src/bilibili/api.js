// WestPlay Bilibili Engine: Bilibili Web APIs, auth status, cloud heartbeat, and stream resolvers.
(() => {
  if (!location.hostname.includes("bilibili.com") || window.top !== window)
    return;

  const ns = window.__wpBili;
  if (!ns) return;
  const {
    post,
    apiFetch,
    apiFetchWbi,
    cleanText,
    formatPic,
    formatCount,
    parseDuration,
    formatPubdate,
    getCookie,
    updateWbiKeys,
    mapArchiveVideo,
    mapSearchVideo,
    mapLiveRoom,
    mapMovieItem,
    mapMyBangumiItem,
    mapFavoriteFolder,
    mapBangumiEpisode,
    mapHistoryItem,
    mapWatchLaterItem,
    mapFavItem,
  } = ns;

  let lastSignedIn = null;
  let lastProfileKey = "";
  let currentProfile = null;
  let isCheckingNav = false;
  let checkedNavUid = undefined;
  let navBackoffTimer = null;
  let navBackoffAttempt = 0;
  const NAV_BACKOFF_MS = [2000, 4000, 8000, 16000, 30000];

  // Short-lived cache of favorite folders so switching folders doesn't re-fetch metadata every time
  let favFoldersCache = { uid: "", fetchedAt: 0, folders: [] };
  const FAV_FOLDERS_TTL_MS = 60 * 1000;

  const clearNavBackoff = () => {
    if (navBackoffTimer !== null) {
      clearTimeout(navBackoffTimer);
      navBackoffTimer = null;
    }
  };

  const scheduleNavRetry = () => {
    if (navBackoffTimer !== null || navBackoffAttempt >= NAV_BACKOFF_MS.length)
      return;
    const delay = NAV_BACKOFF_MS[navBackoffAttempt++];
    navBackoffTimer = setTimeout(() => {
      navBackoffTimer = null;
      void checkStatus(true);
    }, delay);
  };

  const checkStatus = async (force = false) => {
    const cookieUid = getCookie("DedeUserID");
    const cookieSignedIn = Boolean(cookieUid);
    if (cookieSignedIn && lastSignedIn !== true) {
      lastSignedIn = true;
      post({
        type: "state",
        state: {
          signedIn: true,
          playing: Boolean(ns.isPlaying),
          mid: cookieUid || undefined,
          ...(currentProfile || {}),
        },
      });
    }

    const needFetch =
      force || checkedNavUid === undefined || cookieUid !== checkedNavUid;
    if (!needFetch || isCheckingNav) return;
    isCheckingNav = true;
    clearNavBackoff();
    let fetchOk = false;
    try {
      const res = await apiFetch(
        "https://api.bilibili.com/x/web-interface/nav",
      );
      if (res.ok) {
        const data = await res.json();
        fetchOk = true;
        checkedNavUid = cookieUid;
        navBackoffAttempt = 0;
        if (data?.data?.wbi_img) {
          updateWbiKeys(data.data.wbi_img);
        }
        const signedIn = Boolean(data?.data?.isLogin);
        if (signedIn && data?.data) {
          const mid = data.data.mid ? String(data.data.mid) : cookieUid || null;
          const name = cleanText(data.data.uname || "") || null;
          const avatar = formatPic(data.data.face, "avatar") || null;
          currentProfile = { mid, name, avatar };
        } else {
          currentProfile = null;
          favFoldersCache = { uid: "", fetchedAt: 0, folders: [] };
        }
        ns.profile = currentProfile;
        const profileKey = currentProfile
          ? `${currentProfile.mid || ""}|${currentProfile.name || ""}|${currentProfile.avatar || ""}`
          : "";
        if (signedIn !== lastSignedIn || profileKey !== lastProfileKey) {
          lastSignedIn = signedIn;
          lastProfileKey = profileKey;
          post({
            type: "state",
            state: {
              signedIn,
              playing: Boolean(ns.isPlaying),
              ...(currentProfile || {}),
            },
          });
        }
      }
    } catch {
      // Retry with exponential backoff below
    } finally {
      isCheckingNav = false;
    }
    if (!fetchOk) scheduleNavRetry();
  };
  ns.checkStatus = checkStatus;
  ns.resetNavBackoff = () => {
    navBackoffAttempt = 0;
  };

  let dynamicOffset = "";

  const fetchVodRecommend = async (page, freshIdxInput) => {
    const freshIdx = (freshIdxInput ? freshIdxInput * 10 : 0) + page;
    let data = await apiFetchWbi(
      "https://api.bilibili.com/x/web-interface/wbi/index/top/feed/rcmd",
      { ps: 20, fresh_idx: freshIdx, fresh_type: 4 },
    ).catch(() => null);
    if (!data || data.code !== 0 || !Array.isArray(data?.data?.item)) {
      const res = await apiFetch(
        `https://api.bilibili.com/x/web-interface/index/top/feed/rcmd?ps=20&fresh_idx=${freshIdx}`,
      );
      data = await res.json();
    }
    const list = (data?.data?.item || []).filter((v) => v && v.bvid);
    return list.map(mapArchiveVideo);
  };

  const fetchPopular = async (page, freshIdxInput) => {
    const pn = page + (freshIdxInput ? freshIdxInput % 5 : 0);
    const res = await apiFetch(
      `https://api.bilibili.com/x/web-interface/popular?ps=20&pn=${pn}`,
    );
    const data = await res.json();
    const list = (data?.data?.list || []).filter((v) => v && v.bvid);
    return list.map(mapArchiveVideo);
  };

  const searchTypeFetch = async (params) => {
    let data = await apiFetchWbi(
      "https://api.bilibili.com/x/web-interface/wbi/search/type",
      params,
    ).catch(() => null);
    if (!data || data.code !== 0) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null) qs.set(k, String(v));
      }
      const res = await apiFetch(
        `https://api.bilibili.com/x/web-interface/search/type?${qs.toString()}`,
      );
      data = await res.json();
    }
    return data;
  };

  const fetchFavoriteFolders = async (mid, force = false) => {
    const uid = String(mid || "");
    if (
      !force &&
      favFoldersCache.uid === uid &&
      favFoldersCache.folders.length > 0 &&
      Date.now() - favFoldersCache.fetchedAt < FAV_FOLDERS_TTL_MS
    ) {
      return favFoldersCache.folders;
    }

    const [createdRes, collectedRes] = await Promise.all([
      apiFetch(
        `https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=${encodeURIComponent(uid)}`,
      )
        .then((r) => r.json())
        .catch(() => null),
      apiFetch(
        `https://api.bilibili.com/x/v3/fav/folder/collected/list?pn=1&ps=40&up_mid=${encodeURIComponent(uid)}&platform=web`,
      )
        .then((r) => r.json())
        .catch(() => null),
    ]);

    const createdList = Array.isArray(createdRes?.data?.list)
      ? createdRes.data.list.map((f) => mapFavoriteFolder(f, false))
      : [];
    const collectedList = Array.isArray(collectedRes?.data?.list)
      ? collectedRes.data.list
          .filter((f) => f && f.id && f.state !== 1)
          .map((f) => mapFavoriteFolder(f, true))
      : [];

    const seen = new Set();
    const folders = [];
    for (const folder of [...createdList, ...collectedList]) {
      if (!folder.id || seen.has(folder.id)) continue;
      seen.add(folder.id);
      folders.push(folder);
    }

    if (folders.length > 0) {
      favFoldersCache = { uid, fetchedAt: Date.now(), folders };
    }
    return folders;
  };

  const handleAsk = async (id, question) => {
    try {
      if (!question || typeof question !== "object") return;

      if (question.ask === "search") {
        const query = question.query || "";
        const page = question.page || 1;
        if (question.filter === "users") {
          const data = await searchTypeFetch({
            search_type: "bili_user",
            keyword: query,
            page,
          });
          const list = data?.data?.result || [];
          const channels = list.map((u) => ({
            mid: String(u.mid),
            name: cleanText(u.uname),
            avatar: formatPic(u.upic, "avatar"),
            sign: cleanText(u.usign),
            fans: formatCount(u.fans),
            videos: formatCount(u.videos),
          }));
          post({
            type: "answer",
            answer: { id, channels, hasMore: list.length >= 20 },
          });
        } else if (question.filter === "bangumi") {
          const [bgmData, ftData] = await Promise.all([
            searchTypeFetch({
              search_type: "media_bangumi",
              keyword: query,
              page,
            }).catch(() => null),
            searchTypeFetch({
              search_type: "media_ft",
              keyword: query,
              page,
            }).catch(() => null),
          ]);
          const bgmList = Array.isArray(bgmData?.data?.result)
            ? bgmData.data.result
            : [];
          const ftList = Array.isArray(ftData?.data?.result)
            ? ftData.data.result
            : [];
          const seen = new Set();
          const movies = [];
          for (const raw of [...bgmList, ...ftList]) {
            const mapped = mapMovieItem(raw);
            if (!mapped.seasonId || seen.has(mapped.seasonId)) continue;
            seen.add(mapped.seasonId);
            movies.push(mapped);
          }
          const hasMore = bgmList.length >= 20 || ftList.length >= 20;
          post({
            type: "answer",
            answer: { id, movies, hasMore },
          });
        } else if (question.filter === "live") {
          const data = await searchTypeFetch({
            search_type: "live_room",
            keyword: query,
            page,
          });
          const rawResult = data?.data?.result;
          const list = Array.isArray(rawResult)
            ? rawResult
            : Array.isArray(rawResult?.live_room)
              ? rawResult.live_room
              : [];
          const liveRooms = list
            .map((r) => mapLiveRoom(r, false))
            .filter((r) => r.roomId > 0);
          post({
            type: "answer",
            answer: { id, liveRooms, hasMore: list.length >= 20 },
          });
        } else {
          const order = question.order || "totalrank";
          const data = await searchTypeFetch({
            search_type: "video",
            keyword: query,
            page,
            order,
          });
          const list = (data?.data?.result || []).filter((v) => v && v.bvid);
          const videos = list.map(mapSearchVideo);
          post({
            type: "answer",
            answer: { id, videos, hasMore: list.length >= 20 },
          });
        }
        return;
      }

      if (question.ask === "suggest") {
        const term = question.query || "";
        const res = await apiFetch(
          `https://s.search.bilibili.com/main/suggest?term=${encodeURIComponent(term)}`,
        );
        const data = await res.json();
        const tags = data?.result?.tag || [];
        const suggestions = tags.map((t) => t.value).filter(Boolean);
        post({ type: "answer", answer: { id, suggestions } });
        return;
      }

      if (question.ask === "hotSearch") {
        let hotSearches = [];
        try {
          const data = await apiFetchWbi(
            "https://api.bilibili.com/x/web-interface/wbi/search/square",
            { limit: 10 },
          );
          const list = data?.data?.trending?.list || [];
          hotSearches = list
            .map((item) => ({
              keyword: cleanText(item.keyword || item.show_name || ""),
              showName: cleanText(item.show_name || item.keyword || ""),
              isHot:
                item.icon?.includes("hot") ||
                item.heat_score > 0 ||
                item.word_type === 4,
              isNew: item.icon?.includes("new") || item.word_type === 5,
            }))
            .filter((item) => item.keyword);
        } catch {}
        if (hotSearches.length === 0) {
          try {
            const res = await apiFetch(
              "https://s.search.bilibili.com/main/hotword",
            );
            const data = await res.json();
            const list = data?.list || [];
            hotSearches = list
              .slice(0, 10)
              .map((item, idx) => ({
                keyword: cleanText(item.keyword || item.show_name || ""),
                showName: cleanText(item.show_name || item.keyword || ""),
                isHot: idx < 3 || item.status === "hot",
                isNew: item.status === "new",
              }))
              .filter((item) => item.keyword);
          } catch {}
        }
        post({ type: "answer", answer: { id, hotSearches } });
        return;
      }

      if (question.ask === "popular") {
        const page = question.page || 1;
        const videos = await fetchPopular(page, question.freshIdx);
        post({
          type: "answer",
          answer: { id, videos, hasMore: videos.length >= 20 },
        });
        return;
      }

      if (question.ask === "recommend") {
        const page = question.page || 1;
        const videos = await fetchVodRecommend(page, question.freshIdx);
        post({
          type: "answer",
          answer: { id, videos, hasMore: videos.length >= 20 },
        });
        return;
      }

      if (question.ask === "feed") {
        const which = question.which || "recommend";
        const page = question.page || 1;
        if (which === "dynamic") {
          if (page === 1) dynamicOffset = "";
          const offsetParam = dynamicOffset
            ? `&offset=${encodeURIComponent(dynamicOffset)}`
            : "";
          const url = `https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/all?timezone_offset=-480&type=video&features=itemOpusStyle,listOnlyfans,opusBigCover,onlyfansVote,decorationCard,onlyfansAssetsV2,forwardListHidden,ugcDelete${offsetParam}`;
          const res = await apiFetch(url);
          const data = await res.json();
          if (data?.code !== 0) {
            post({
              type: "answer",
              answer: {
                id,
                failed: true,
                error:
                  data?.code === -101
                    ? "账号未登录或登录已过期"
                    : data?.message || "获取关注动态失败",
                videos: [],
                dynamics: [],
              },
            });
            return;
          }
          const items = data?.data?.items || [];
          if (data?.data?.offset) {
            dynamicOffset = String(data.data.offset);
          }
          const dynamics = items
            .map((it) => {
              if (!it) return null;
              const arc =
                it.modules?.module_dynamic?.major?.archive ||
                it.modules?.module_dynamic?.major?.pgc ||
                it.orig?.modules?.module_dynamic?.major?.archive ||
                it.orig?.modules?.module_dynamic?.major?.pgc;
              if (!arc) return null;
              const bvid = String(
                arc.bvid ||
                  (arc.epid ? `ep${arc.epid}` : arc.aid ? `av${arc.aid}` : ""),
              );
              if (!bvid) return null;
              const author = it.modules?.module_author || {};
              let pubTime = "";
              if (
                typeof author.pub_time === "string" &&
                author.pub_time.trim()
              ) {
                pubTime = cleanText(author.pub_time);
              } else if (
                typeof author.pub_ts === "number" &&
                author.pub_ts > 0
              ) {
                pubTime = formatPubdate(author.pub_ts);
              }
              const video = {
                bvid,
                title: cleanText(arc.title) || "视频",
                author:
                  cleanText(
                    it.orig
                      ? it.orig.modules?.module_author?.name ||
                          author.name ||
                          "UP主"
                      : author.name || "UP主",
                  ) || "UP主",
                mid: String(
                  arc.author?.mid ||
                    it.orig?.modules?.module_author?.mid ||
                    author.mid ||
                    "",
                ),
                artwork: formatPic(arc.cover, "thumb"),
                duration: parseDuration(arc.duration_text),
                playCount: formatCount(arc.stat?.play),
                pubdate: String(pubTime || arc.badge?.text || ""),
              };
              return {
                id: String(it.id_str || it.basic?.id_str || bvid),
                author: {
                  mid: String(author.mid || ""),
                  name: cleanText(author.name || "UP主") || "UP主",
                  avatar: formatPic(author.face, "avatar"),
                  pubTime: String(pubTime || ""),
                  pubAction: cleanText(author.pub_action || "投稿了视频"),
                },
                video,
              };
            })
            .filter(Boolean);
          const videos = dynamics.map((d) => d.video).filter(Boolean);
          post({
            type: "answer",
            answer: {
              id,
              dynamics,
              videos,
              hasMore: Boolean(data?.data?.has_more),
            },
          });
          return;
        }
        if (which === "popular") {
          const videos = await fetchPopular(page, question.freshIdx);
          post({
            type: "answer",
            answer: { id, videos, hasMore: videos.length >= 20 },
          });
          return;
        }
        const videos = await fetchVodRecommend(page, question.freshIdx);
        post({
          type: "answer",
          answer: { id, videos, hasMore: videos.length >= 20 },
        });
        return;
      }

      if (question.ask === "history") {
        const params = new URLSearchParams({ type: "archive", ps: "20" });
        if (question.cursorMax) params.set("max", String(question.cursorMax));
        if (question.cursorViewAt)
          params.set("view_at", String(question.cursorViewAt));
        if (question.cursorBusiness)
          params.set("business", String(question.cursorBusiness));
        const res = await apiFetch(
          `https://api.bilibili.com/x/web-interface/history/cursor?${params.toString()}`,
        );
        const data = await res.json();
        if (data?.code !== 0) {
          post({
            type: "answer",
            answer: {
              id,
              failed: true,
              error:
                data?.code === -101
                  ? "账号未登录或登录已过期"
                  : data?.message || "获取观看历史失败",
            },
          });
          return;
        }
        const list = (data?.data?.list || []).filter(
          (it) =>
            it && (it.history?.bvid || it.history?.oid || it.history?.epid),
        );
        const videos = list.map(mapHistoryItem).filter((v) => v.bvid);
        const cur = data?.data?.cursor;
        const historyCursor =
          cur && cur.max
            ? {
                max: Number(cur.max) || 0,
                viewAt: Number(cur.view_at) || 0,
                business: String(cur.business || "archive"),
              }
            : null;
        post({
          type: "answer",
          answer: {
            id,
            videos,
            historyCursor,
            hasMore: Boolean(historyCursor && list.length >= 20),
          },
        });
        return;
      }

      if (question.ask === "watchLater") {
        const res = await apiFetch(
          "https://api.bilibili.com/x/v2/history/toview/web",
        );
        const data = await res.json();
        if (data?.code !== 0) {
          post({
            type: "answer",
            answer: {
              id,
              failed: true,
              error:
                data?.code === -101
                  ? "账号未登录或登录已过期"
                  : data?.message || "获取稍后再看失败",
            },
          });
          return;
        }
        const list = data?.data?.list || [];
        const videos = list.map(mapWatchLaterItem).filter((v) => v.bvid);
        post({
          type: "answer",
          answer: { id, videos, hasMore: false },
        });
        return;
      }

      if (question.ask === "favorites") {
        const page = question.page || 1;
        const mid = currentProfile?.mid || getCookie("DedeUserID");
        if (!mid) {
          post({
            type: "answer",
            answer: { id, failed: true, error: "账号未登录" },
          });
          return;
        }
        const folders = await fetchFavoriteFolders(
          mid,
          page === 1 && !question.mediaId,
        );
        let mediaId = question.mediaId;
        if (!mediaId) {
          mediaId = folders[0]?.id;
          if (!mediaId) {
            post({
              type: "answer",
              answer: { id, folders: [], videos: [], hasMore: false },
            });
            return;
          }
        }
        const folderMeta = folders.find((f) => f.id === Number(mediaId));
        const isSeason =
          Boolean(question.isSeason) || folderMeta?.folderType === 21;

        let res;
        let data;
        if (isSeason) {
          res = await apiFetch(
            `https://api.bilibili.com/x/space/fav/season/list?season_id=${mediaId}&pn=${page}&ps=20`,
          );
          data = await res.json();
        } else {
          res = await apiFetch(
            `https://api.bilibili.com/x/v3/fav/resource/list?media_id=${mediaId}&pn=${page}&ps=20&platform=web`,
          );
          data = await res.json();
        }
        if (data?.code !== 0) {
          post({
            type: "answer",
            answer: {
              id,
              failed: true,
              error: data?.message || "获取收藏内容失败",
            },
          });
          return;
        }
        const medias = (data?.data?.medias || []).filter(
          (m) => m && m.attr !== 9 && (m.bvid || m.id),
        );
        const videos = medias.map(mapFavItem).filter((v) => v.bvid);
        const hasMore = isSeason
          ? page * 20 < Number(data?.data?.info?.media_count || 0)
          : Boolean(data?.data?.has_more);
        post({
          type: "answer",
          answer: {
            id,
            folders: page === 1 ? folders : undefined,
            videos,
            mediaId: Number(mediaId),
            hasMore,
          },
        });
        return;
      }

      if (question.ask === "myBangumi") {
        const page = question.page || 1;
        const followType = question.followType ?? 0;
        const mid = currentProfile?.mid || getCookie("DedeUserID");
        if (!mid) {
          post({
            type: "answer",
            answer: { id, failed: true, error: "账号未登录" },
          });
          return;
        }
        const fetchFollow = async (typeNum) => {
          const r = await apiFetch(
            `https://api.bilibili.com/x/space/bangumi/follow/list?type=${typeNum}&follow_status=0&pn=${page}&ps=20&vmid=${encodeURIComponent(mid)}`,
          );
          return r.json();
        };

        if (followType === 1 || followType === 2) {
          const data = await fetchFollow(followType);
          if (data?.code !== 0) {
            post({
              type: "answer",
              answer: {
                id,
                failed: true,
                error:
                  data?.code === -101
                    ? "账号未登录或登录已过期"
                    : data?.message || "获取追番追剧失败",
              },
            });
            return;
          }
          const list = data?.data?.list || [];
          const total = Number(data?.data?.total || 0);
          const movies = list.map(mapMyBangumiItem).filter((m) => m.seasonId);
          post({
            type: "answer",
            answer: { id, movies, total, hasMore: page * 20 < total },
          });
          return;
        }

        const [animeRes, cinemaRes] = await Promise.all([
          fetchFollow(1).catch(() => null),
          fetchFollow(2).catch(() => null),
        ]);
        if (
          (!animeRes || animeRes.code !== 0) &&
          (!cinemaRes || cinemaRes.code !== 0)
        ) {
          const errCode = animeRes?.code ?? cinemaRes?.code;
          post({
            type: "answer",
            answer: {
              id,
              failed: true,
              error:
                errCode === -101
                  ? "账号未登录或登录已过期"
                  : animeRes?.message ||
                    cinemaRes?.message ||
                    "获取追番追剧失败",
            },
          });
          return;
        }
        const listA = Array.isArray(animeRes?.data?.list)
          ? animeRes.data.list
          : [];
        const listB = Array.isArray(cinemaRes?.data?.list)
          ? cinemaRes.data.list
          : [];
        const totalA = Number(animeRes?.data?.total || 0);
        const totalB = Number(cinemaRes?.data?.total || 0);
        const merged = [];
        const seen = new Set();
        const maxLen = Math.max(listA.length, listB.length);
        for (let i = 0; i < maxLen; i++) {
          for (const raw of [listA[i], listB[i]]) {
            if (!raw) continue;
            const mapped = mapMyBangumiItem(raw);
            if (!mapped.seasonId || seen.has(mapped.seasonId)) continue;
            seen.add(mapped.seasonId);
            merged.push(mapped);
          }
        }
        post({
          type: "answer",
          answer: {
            id,
            movies: merged,
            total: totalA + totalB,
            hasMore: page * 20 < totalA || page * 20 < totalB,
          },
        });
        return;
      }

      if (question.ask === "channel") {
        const mid = question.mid;
        const page = question.page || 1;
        const order = question.order === "click" ? "click" : "pubdate";
        const [cardRes, statRes] = await Promise.all([
          apiFetch(
            `https://api.bilibili.com/x/web-interface/card?mid=${mid}&photo=true`,
          )
            .then((r) => r.json())
            .catch(() => null),
          apiFetch(`https://api.bilibili.com/x/relation/stat?vmid=${mid}`)
            .then((r) => r.json())
            .catch(() => null),
        ]);
        const cardData = cardRes?.data?.card || {};
        const spaceData = cardRes?.data?.space || {};
        const statData = statRes?.data || {};
        const channelName = cleanText(cardData.name || "");
        const channel = {
          mid: String(mid),
          name: channelName || "UP主",
          avatar: formatPic(cardData.face, "avatar"),
          banner: formatPic(spaceData.s_img || spaceData.l_img, "banner"),
          sign: cleanText(cardData.sign),
          fans: formatCount(cardData.fans || statData.follower || 0),
          videos: formatCount(cardRes?.data?.archive_count || 0),
          subscribed:
            cardRes?.data?.following !== undefined
              ? Boolean(cardRes.data.following)
              : null,
        };

        let vlist = [];
        let totalCount = cardRes?.data?.archive_count || 0;
        try {
          const arcRes = await apiFetchWbi(
            "https://api.bilibili.com/x/space/wbi/arc/search",
            { mid: String(mid), ps: 20, pn: page, order },
          );
          if (arcRes?.code === 0 && arcRes?.data?.list?.vlist) {
            vlist = arcRes.data.list.vlist;
            if (arcRes.data.page?.count) totalCount = arcRes.data.page.count;
          }
        } catch {}

        if (
          vlist.length === 0 &&
          page === 1 &&
          channelName &&
          channelName !== "UP主"
        ) {
          try {
            const searchRes = await apiFetch(
              `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(channelName)}&page=1&order=${encodeURIComponent(order === "click" ? "click" : "pubdate")}`,
            ).then((r) => r.json());
            const items = searchRes?.data?.result || [];
            const matched = items.filter(
              (v) =>
                cleanText(v.author) === channelName ||
                String(v.mid) === String(mid),
            );
            vlist = matched.length > 0 ? matched : items.slice(0, 10);
          } catch {}
        }

        if (totalCount && (!channel.videos || channel.videos === "0")) {
          channel.videos = formatCount(totalCount);
        }

        const videos = vlist.map((v) => ({
          bvid: v.bvid,
          title: cleanText(v.title),
          author: channel.name,
          mid: String(mid),
          artwork: formatPic(v.pic, "thumb"),
          duration:
            typeof v.length === "string"
              ? parseDuration(v.length)
              : parseDuration(v.duration),
          playCount: formatCount(v.play || v.stat?.view),
          pubdate: formatPubdate(v.created || v.pubdate),
        }));

        post({
          type: "answer",
          answer: { id, channel, videos, hasMore: vlist.length >= 20 },
        });
        return;
      }

      if (question.ask === "playlist") {
        const res = await apiFetch(
          `https://api.bilibili.com/x/player/pagelist?${idQueryParam(question.bvid)}`,
        );
        const data = await res.json();
        const pages = (data?.data || []).map((p) => ({
          cid: p.cid,
          page: p.page,
          part: cleanText(p.part) || `第${p.page}集`,
          duration: p.duration || 0,
        }));
        post({ type: "answer", answer: { id, pages } });
        return;
      }

      if (question.ask === "bangumiDetail") {
        const query = question.epId
          ? `ep_id=${question.epId}`
          : `season_id=${question.seasonId}`;
        const res = await apiFetch(
          `https://api.bilibili.com/pgc/view/web/season?${query}`,
        );
        const data = await res.json();
        const result = data?.result;
        const episodes = (result?.episodes || []).map(mapBangumiEpisode);
        post({
          type: "answer",
          answer: {
            id,
            episodes,
            total: episodes.length,
            failed: data?.code !== 0 && episodes.length === 0,
            error: data?.message,
          },
        });
        return;
      }

      if (question.ask === "related") {
        const res = await apiFetch(
          `https://api.bilibili.com/x/web-interface/archive/related?${idQueryParam(question.bvid)}`,
        );
        const data = await res.json();
        const videos = (data?.data || [])
          .filter((v) => v && v.bvid)
          .map(mapArchiveVideo);
        post({ type: "answer", answer: { id, videos } });
        return;
      }

      if (question.ask === "subscribe") {
        const csrf = getCookie("bili_jct");
        const act = question.on ? 1 : 2;
        const res = await apiFetch(
          "https://api.bilibili.com/x/relation/modify",
          {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: `fid=${encodeURIComponent(question.mid)}&act=${act}&re_src=11&csrf=${encodeURIComponent(csrf)}`,
          },
        );
        const data = await res.json();
        post({
          type: "answer",
          answer: { id, failed: data?.code !== 0, error: data?.message },
        });
        return;
      }

      if (question.ask === "live") {
        const page = question.page || 1;
        const parentAreaId =
          question.parentAreaId ?? question.parent_area_id ?? 0;
        let followingLiveRooms = [];
        let liveRooms = [];
        let hasMore = false;

        if (page === 1) {
          try {
            const followRes = await apiFetch(
              "https://api.live.bilibili.com/xlive/web-ucenter/v1/xfetter/GetWebList?hit_ab=false",
            );
            const followData = await followRes.json();
            followingLiveRooms = (followData?.data?.rooms || []).map((r) =>
              mapLiveRoom(r, true),
            );
          } catch {}
        }

        try {
          const areaParam =
            parentAreaId > 0 ? `parent_area_id=${parentAreaId}&` : "";
          const areaRes = await apiFetch(
            `https://api.live.bilibili.com/room/v3/area/getRoomList?platform=web&${areaParam}sort_type=online&page=${page}&page_size=20`,
          );
          const areaData = await areaRes.json();
          let list = areaData?.data?.list || [];
          if (list.length === 0 && page === 1) {
            const fallbackKeywords = {
              6: "单机游戏",
              2: "英雄联盟",
              3: "王者荣耀",
              9: "虚拟主播",
              1: "唱歌",
              5: "电台",
            };
            const kw =
              fallbackKeywords[parentAreaId] ||
              (parentAreaId === 0 ? "热门" : "驾驶");
            const searchRes = await apiFetch(
              `https://api.bilibili.com/x/web-interface/search/type?search_type=live&keyword=${encodeURIComponent(kw)}&page=1`,
            )
              .then((r) => r.json())
              .catch(() => null);
            const sList =
              searchRes?.data?.result?.live_room ||
              searchRes?.data?.result ||
              [];
            if (Array.isArray(sList)) list = sList;
          }
          liveRooms = list.map((r) => mapLiveRoom(r, false));
          hasMore = list.length >= 20;
        } catch {}

        post({
          type: "answer",
          answer: {
            id,
            followingLiveRooms: page === 1 ? followingLiveRooms : undefined,
            liveRooms,
            hasMore,
          },
        });
        return;
      }

      if (question.ask === "movie") {
        const page = question.page || 1;
        const seasonType = question.seasonType ?? question.season_type ?? 2;
        const order = question.order ?? 3;
        const pageSize = 20;
        const url = `https://api.bilibili.com/pgc/season/index/result?season_version=-1&is_finish=-1&copyright=-1&season_status=-1&year=-1&style_id=-1&order=${order}&st=${seasonType}&sort=0&page=${page}&season_type=${seasonType}&pagesize=${pageSize}&type=1`;
        const res = await apiFetch(url);
        const data = await res.json();
        const list = data?.data?.list || [];
        const total = data?.data?.total || 0;
        const movies = list.map(mapMovieItem);
        post({
          type: "answer",
          answer: { id, movies, hasMore: page * pageSize < total },
        });
      }
    } catch (err) {
      post({
        type: "answer",
        answer: { id, failed: true, error: String(err) },
      });
    }
  };
  ns.handleAsk = handleAsk;

  const idQueryParam = (bvid) =>
    /^av\d+$/i.test(String(bvid || ""))
      ? "aid=" + encodeURIComponent(String(bvid).slice(2))
      : "bvid=" + encodeURIComponent(String(bvid || ""));

  // Stream & metadata resolvers for pure MSE/HLS engine
  ns.fetchVodView = async (bvid) => {
    const res = await apiFetch(
      `https://api.bilibili.com/x/web-interface/view?${idQueryParam(bvid)}`,
    );
    return res.json();
  };

  ns.fetchVodPlayUrl = async (bvid, cid, qn) => {
    const isAv = /^av\d+$/i.test(String(bvid || ""));
    const aidNum = isAv ? Number(String(bvid).slice(2)) : 0;
    const wbiParams = isAv
      ? { avid: aidNum, cid, qn, fnval: 4048, fnver: 0, fourk: 1 }
      : { bvid, cid, qn, fnval: 4048, fnver: 0, fourk: 1 };
    const data = await apiFetchWbi(
      "https://api.bilibili.com/x/player/wbi/playurl",
      wbiParams,
    ).catch(() => null);
    if (data && data.code === 0 && data.data) return data;
    const fallbackIdParam = isAv
      ? `avid=${encodeURIComponent(aidNum)}`
      : `bvid=${encodeURIComponent(bvid)}`;
    const res = await apiFetch(
      `https://api.bilibili.com/x/player/playurl?${fallbackIdParam}&cid=${cid}&qn=${qn}&fnval=4048&fnver=0&fourk=1`,
    );
    return res.json();
  };

  ns.fetchBangumiSeason = async (seasonId, epId) => {
    const q = epId ? `ep_id=${epId}` : `season_id=${seasonId}`;
    const res = await apiFetch(
      `https://api.bilibili.com/pgc/view/web/season?${q}`,
    );
    return res.json();
  };

  ns.fetchBangumiPlayUrl = async (epId, cid, qn) => {
    const res = await apiFetch(
      `https://api.bilibili.com/pgc/player/web/v2/playurl?ep_id=${epId}&cid=${cid}&qn=${qn}&fnval=4048&fnver=0&fourk=1`,
    );
    return res.json();
  };

  ns.fetchLiveRoomInfo = async (roomId) => {
    const res = await apiFetch(
      `https://api.live.bilibili.com/xlive/web-room/v1/index/getInfoByRoom?room_id=${roomId}`,
    );
    return res.json();
  };

  ns.fetchLivePlayInfo = async (roomId, qn) => {
    const res = await apiFetch(
      `https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?room_id=${roomId}&protocol=0,1&format=0,1,2&codec=0,1&qn=${qn}&platform=web&ptype=8`,
    );
    return res.json();
  };

  // Cloud watch-history progress heartbeat (only when signed in)
  ns.reportHeartbeat = async (payload) => {
    const csrf = getCookie("bili_jct");
    if (!csrf || !payload) return;
    const params = new URLSearchParams();
    if (payload.aid) params.set("aid", String(payload.aid));
    if (
      payload.bvid &&
      !payload.bvid.startsWith("ep") &&
      !payload.bvid.startsWith("ss")
    ) {
      params.set("bvid", String(payload.bvid));
    }
    if (payload.cid) params.set("cid", String(payload.cid));
    if (payload.epid) params.set("epid", String(payload.epid));
    if (payload.sid) params.set("sid", String(payload.sid));
    params.set("played_time", String(Math.round(payload.playedTime ?? 0)));
    params.set(
      "realtime",
      String(Math.max(0, Math.round(payload.realtime ?? 0))),
    );
    params.set("play_type", String(payload.playType ?? 0));
    params.set("type", String(payload.type ?? 3));
    if (payload.subType) params.set("sub_type", String(payload.subType));
    params.set("csrf", csrf);
    try {
      await apiFetch(
        "https://api.bilibili.com/x/click-interface/web/heartbeat",
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: params.toString(),
        },
      );
    } catch {
      // Never disrupt playback on heartbeat failure
    }
  };
})();
