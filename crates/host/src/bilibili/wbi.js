// WestPlay Bilibili Engine: WBI signer, MD5, fetch helpers, thumbnail resizing, and unified item mappers.
(() => {
  if (!location.hostname.includes("bilibili.com") || window.top !== window)
    return;

  const ns = (window.__wpBili = window.__wpBili || {});
  const post = (msg) => window.chrome?.webview?.postMessage(msg);
  ns.post = post;
  ns.diag = (text) => post({ type: "diag", text: String(text || "") });

  const apiFetch = (url, options = {}) =>
    fetch(url, {
      ...options,
      credentials: "include",
    });
  ns.apiFetch = apiFetch;

  function cleanText(str) {
    if (!str || typeof str !== "string") return "";
    return str
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .trim();
  }
  ns.cleanText = cleanText;

  const PIC_SUFFIX = {
    thumb: "@480w_270h_1c.webp",
    poster: "@300w_400h_1c.webp",
    avatar: "@128w_128h_1c.webp",
    banner: "@960w_240h_1c.webp",
    hd: "@960w_540h_1c.webp",
  };

  function formatPic(pic, variant) {
    if (!pic || typeof pic !== "string") return null;
    let url = pic.trim();
    if (!url) return null;
    if (url.startsWith("//")) url = "https:" + url;
    else if (url.startsWith("http://")) url = "https://" + url.slice(7);
    const suffix = variant ? PIC_SUFFIX[variant] : null;
    if (
      suffix &&
      /hdslb\.com/i.test(url) &&
      !url.includes("@") &&
      !/\.gif(\?|$)/i.test(url) &&
      !/noface/i.test(url)
    ) {
      const qIdx = url.indexOf("?");
      url =
        qIdx >= 0
          ? `${url.slice(0, qIdx)}${suffix}${url.slice(qIdx)}`
          : `${url}${suffix}`;
    }
    return url;
  }
  ns.formatPic = formatPic;

  function formatCount(num) {
    if (num === undefined || num === null) return "";
    const n = Number(num);
    if (Number.isNaN(n)) return String(num);
    if (n >= 100000000) return (n / 100000000).toFixed(1) + "亿";
    if (n >= 10000) return (n / 10000).toFixed(1) + "万";
    return String(n);
  }
  ns.formatCount = formatCount;

  function parseDuration(str) {
    if (typeof str === "number") return Number.isFinite(str) ? str : 0;
    if (!str || typeof str !== "string") return 0;
    const parts = str.split(":").map(Number);
    if (parts.some((n) => Number.isNaN(n))) return 0;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 0;
  }
  ns.parseDuration = parseDuration;

  function formatPubdate(ts) {
    if (!ts) return "";
    const date = new Date(ts * 1000);
    const diff = (Date.now() - date.getTime()) / 1000;
    if (diff < 3600) return `${Math.max(1, Math.floor(diff / 60))}分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`;
    if (diff < 2592000) return `${Math.floor(diff / 86400)}天前`;
    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
  }
  ns.formatPubdate = formatPubdate;

  function getCookie(name) {
    const match = document.cookie.match(
      new RegExp("(^|;\\s*)(" + name + ")=([^;]*)"),
    );
    return match ? decodeURIComponent(match[3]) : "";
  }
  ns.getCookie = getCookie;

  // WBI Signer & pure JS MD5
  const mixinKeyEncTab = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
    33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
    61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
    36, 20, 34, 44, 52,
  ];

  const md5 = (string) => {
    const rotateLeft = (lValue, iShiftBits) =>
      (lValue << iShiftBits) | (lValue >>> (32 - iShiftBits));
    const addUnsigned = (lX, lY) => {
      const lX4 = lX & 0x40000000;
      const lY4 = lY & 0x40000000;
      const lX8 = lX & 0x80000000;
      const lY8 = lY & 0x80000000;
      const lResult = (lX & 0x3fffffff) + (lY & 0x3fffffff);
      if (lX4 & lY4) return lResult ^ 0x80000000 ^ lX8 ^ lY8;
      if (lX4 | lY4) {
        if (lResult & 0x40000000) return lResult ^ 0xc0000000 ^ lX8 ^ lY8;
        return lResult ^ 0x40000000 ^ lX8 ^ lY8;
      }
      return lResult ^ lX8 ^ lY8;
    };
    const F = (x, y, z) => (x & y) | (~x & z);
    const G = (x, y, z) => (x & z) | (y & ~z);
    const H = (x, y, z) => x ^ y ^ z;
    const I = (x, y, z) => y ^ (x | ~z);
    const FF = (a, b, c, d, x, s, ac) =>
      addUnsigned(
        rotateLeft(
          addUnsigned(a, addUnsigned(addUnsigned(F(b, c, d), x), ac)),
          s,
        ),
        b,
      );
    const GG = (a, b, c, d, x, s, ac) =>
      addUnsigned(
        rotateLeft(
          addUnsigned(a, addUnsigned(addUnsigned(G(b, c, d), x), ac)),
          s,
        ),
        b,
      );
    const HH = (a, b, c, d, x, s, ac) =>
      addUnsigned(
        rotateLeft(
          addUnsigned(a, addUnsigned(addUnsigned(H(b, c, d), x), ac)),
          s,
        ),
        b,
      );
    const II = (a, b, c, d, x, s, ac) =>
      addUnsigned(
        rotateLeft(
          addUnsigned(a, addUnsigned(addUnsigned(I(b, c, d), x), ac)),
          s,
        ),
        b,
      );
    const convertToWordArray = (str) => {
      let lWordCount;
      const lMessageLength = str.length;
      const lNumberOfWords_temp1 = lMessageLength + 8;
      const lNumberOfWords_temp2 =
        (lNumberOfWords_temp1 - (lNumberOfWords_temp1 % 64)) / 64;
      const lNumberOfWords = (lNumberOfWords_temp2 + 1) * 16;
      const lWordArray = new Array(lNumberOfWords).fill(0);
      let lBytePosition = 0;
      let lByteCount = 0;
      while (lByteCount < lMessageLength) {
        lWordCount = (lByteCount - (lByteCount % 4)) / 4;
        lBytePosition = (lByteCount % 4) * 8;
        lWordArray[lWordCount] |= str.charCodeAt(lByteCount) << lBytePosition;
        lByteCount++;
      }
      lWordCount = (lByteCount - (lByteCount % 4)) / 4;
      lBytePosition = (lByteCount % 4) * 8;
      lWordArray[lWordCount] |= 0x80 << lBytePosition;
      lWordArray[lNumberOfWords - 2] = lMessageLength << 3;
      lWordArray[lNumberOfWords - 1] = lMessageLength >>> 29;
      return lWordArray;
    };
    const wordToHex = (lValue) => {
      let out = "";
      for (let lCount = 0; lCount <= 3; lCount++) {
        const lByte = (lValue >>> (lCount * 8)) & 255;
        const temp = "0" + lByte.toString(16);
        out += temp.substr(temp.length - 2, 2);
      }
      return out;
    };
    const utf8Encode = (str) => {
      str = str.replace(/\r\n/g, "\n");
      let utftext = "";
      for (let n = 0; n < str.length; n++) {
        const c = str.charCodeAt(n);
        if (c < 128) {
          utftext += String.fromCharCode(c);
        } else if (c > 127 && c < 2048) {
          utftext += String.fromCharCode((c >> 6) | 192);
          utftext += String.fromCharCode((c & 63) | 128);
        } else {
          utftext += String.fromCharCode((c >> 12) | 224);
          utftext += String.fromCharCode(((c >> 6) & 63) | 128);
          utftext += String.fromCharCode((c & 63) | 128);
        }
      }
      return utftext;
    };

    const x = convertToWordArray(utf8Encode(string));
    let a = 0x67452301,
      b = 0xefcdab89,
      c = 0x98badcfe,
      d = 0x10325476;
    const S11 = 7,
      S12 = 12,
      S13 = 17,
      S14 = 22;
    const S21 = 5,
      S22 = 9,
      S23 = 14,
      S24 = 20;
    const S31 = 4,
      S32 = 11,
      S33 = 16,
      S34 = 23;
    const S41 = 6,
      S42 = 10,
      S43 = 15,
      S44 = 21;

    for (let k = 0; k < x.length; k += 16) {
      const AA = a,
        BB = b,
        CC = c,
        DD = d;
      a = FF(a, b, c, d, x[k + 0], S11, 0xd76aa478);
      d = FF(d, a, b, c, x[k + 1], S12, 0xe8c7b756);
      c = FF(c, d, a, b, x[k + 2], S13, 0x242070db);
      b = FF(b, c, d, a, x[k + 3], S14, 0xc1bdceee);
      a = FF(a, b, c, d, x[k + 4], S11, 0xf57c0faf);
      d = FF(d, a, b, c, x[k + 5], S12, 0x4787c62a);
      c = FF(c, d, a, b, x[k + 6], S13, 0xa8304613);
      b = FF(b, c, d, a, x[k + 7], S14, 0xfd469501);
      a = FF(a, b, c, d, x[k + 8], S11, 0x698098d8);
      d = FF(d, a, b, c, x[k + 9], S12, 0x8b44f7af);
      c = FF(c, d, a, b, x[k + 10], S13, 0xffff5bb1);
      b = FF(b, c, d, a, x[k + 11], S14, 0x895cd7be);
      a = FF(a, b, c, d, x[k + 12], S11, 0x6b901122);
      d = FF(d, a, b, c, x[k + 13], S12, 0xfd987193);
      c = FF(c, d, a, b, x[k + 14], S13, 0xa679438e);
      b = FF(b, c, d, a, x[k + 15], S14, 0x49b40821);
      a = GG(a, b, c, d, x[k + 1], S21, 0xf61e2562);
      d = GG(d, a, b, c, x[k + 6], S22, 0xc040b340);
      c = GG(c, d, a, b, x[k + 11], S23, 0x265e5a51);
      b = GG(b, c, d, a, x[k + 0], S24, 0xe9b6c7aa);
      a = GG(a, b, c, d, x[k + 5], S21, 0xd62f105d);
      d = GG(d, a, b, c, x[k + 10], S22, 0x2441453);
      c = GG(c, d, a, b, x[k + 15], S23, 0xd8a1e681);
      b = GG(b, c, d, a, x[k + 4], S24, 0xe7d3fbc8);
      a = GG(a, b, c, d, x[k + 9], S21, 0x21e1cde6);
      d = GG(d, a, b, c, x[k + 14], S22, 0xc33707d6);
      c = GG(c, d, a, b, x[k + 3], S23, 0xf4d50d87);
      b = GG(b, c, d, a, x[k + 8], S24, 0x455a14ed);
      a = GG(a, b, c, d, x[k + 13], S21, 0xa9e3e905);
      d = GG(d, a, b, c, x[k + 2], S22, 0xfcefa3f8);
      c = GG(c, d, a, b, x[k + 7], S23, 0x676f02d9);
      b = GG(b, c, d, a, x[k + 12], S24, 0x8d2a4c8a);
      a = HH(a, b, c, d, x[k + 5], S31, 0xfffa3942);
      d = HH(d, a, b, c, x[k + 8], S32, 0x8771f681);
      c = HH(c, d, a, b, x[k + 11], S33, 0x6d9d6122);
      b = HH(b, c, d, a, x[k + 14], S34, 0xfde5380c);
      a = HH(a, b, c, d, x[k + 1], S31, 0xa4beea44);
      d = HH(d, a, b, c, x[k + 4], S32, 0x4bdecfa9);
      c = HH(c, d, a, b, x[k + 7], S33, 0xf6bb4b60);
      b = HH(b, c, d, a, x[k + 10], S34, 0xbebfbc70);
      a = HH(a, b, c, d, x[k + 13], S31, 0x289b7ec6);
      d = HH(d, a, b, c, x[k + 0], S32, 0xeaa127fa);
      c = HH(c, d, a, b, x[k + 3], S33, 0xd4ef3085);
      b = HH(b, c, d, a, x[k + 6], S34, 0x4881d05);
      a = HH(a, b, c, d, x[k + 9], S31, 0xd9d4d039);
      d = HH(d, a, b, c, x[k + 12], S32, 0xe6db99e5);
      c = HH(c, d, a, b, x[k + 15], S33, 0x1fa27cf8);
      b = HH(b, c, d, a, x[k + 2], S34, 0xc4ac5665);
      a = II(a, b, c, d, x[k + 0], S41, 0xf4292244);
      d = II(d, a, b, c, x[k + 7], S42, 0x432aff97);
      c = II(c, d, a, b, x[k + 14], S43, 0xab9423a7);
      b = II(b, c, d, a, x[k + 5], S44, 0xfc93a039);
      a = II(a, b, c, d, x[k + 12], S41, 0x655b59c3);
      d = II(d, a, b, c, x[k + 3], S42, 0x8f0ccc92);
      c = II(c, d, a, b, x[k + 10], S43, 0xffeff47d);
      b = II(b, c, d, a, x[k + 1], S44, 0x85845dd1);
      a = II(a, b, c, d, x[k + 8], S41, 0x6fa87e4f);
      d = II(d, a, b, c, x[k + 15], S42, 0xfe2ce6e0);
      c = II(c, d, a, b, x[k + 6], S43, 0xa3014314);
      b = II(b, c, d, a, x[k + 13], S44, 0x4e0811a1);
      a = II(a, b, c, d, x[k + 4], S41, 0xf7537e82);
      d = II(d, a, b, c, x[k + 11], S42, 0xbd3af235);
      c = II(c, d, a, b, x[k + 2], S43, 0x2ad7d2bb);
      b = II(b, c, d, a, x[k + 9], S44, 0xeb86d391);
      a = addUnsigned(a, AA);
      b = addUnsigned(b, BB);
      c = addUnsigned(c, CC);
      d = addUnsigned(d, DD);
    }
    return (
      wordToHex(a) +
      wordToHex(b) +
      wordToHex(c) +
      wordToHex(d)
    ).toLowerCase();
  };

  const getKeyFromUrl = (url) => {
    if (!url || typeof url !== "string") return "";
    const parts = url.split("/");
    const file = parts[parts.length - 1];
    return file ? file.split(".")[0] : "";
  };

  let wbiImgKey = "";
  let wbiSubKey = "";
  let wbiFetchedAt = 0;
  const WBI_TTL_MS = 30 * 60 * 1000;

  const updateWbiKeys = (wbiImg) => {
    if (!wbiImg) return;
    const img = getKeyFromUrl(wbiImg.img_url);
    const sub = getKeyFromUrl(wbiImg.sub_url);
    if (img && sub) {
      wbiImgKey = img;
      wbiSubKey = sub;
      wbiFetchedAt = Date.now();
    }
  };
  ns.updateWbiKeys = updateWbiKeys;

  const invalidateWbiKeys = () => {
    wbiImgKey = "";
    wbiSubKey = "";
    wbiFetchedAt = 0;
  };
  ns.invalidateWbiKeys = invalidateWbiKeys;

  const getWbiKeys = async () => {
    if (wbiImgKey && wbiSubKey && Date.now() - wbiFetchedAt < WBI_TTL_MS) {
      return { imgKey: wbiImgKey, subKey: wbiSubKey };
    }
    try {
      const res = await apiFetch(
        "https://api.bilibili.com/x/web-interface/nav",
      );
      const data = await res.json();
      if (data?.data?.wbi_img) {
        updateWbiKeys(data.data.wbi_img);
      }
    } catch {}
    return { imgKey: wbiImgKey, subKey: wbiSubKey };
  };

  const getMixinKey = (orig) => {
    let temp = "";
    for (let i = 0; i < mixinKeyEncTab.length; i++) {
      temp += orig[mixinKeyEncTab[i]] || "";
    }
    return temp.slice(0, 32);
  };

  const signWbi = async (params) => {
    const { imgKey, subKey } = await getWbiKeys();
    if (!imgKey || !subKey) {
      return Object.entries(params)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join("&");
    }
    const mixinKey = getMixinKey(imgKey + subKey);
    const currTime = Math.round(Date.now() / 1000);
    const newParams = { ...params, wts: currTime };
    const sortedKeys = Object.keys(newParams).sort();
    const query = [];
    for (const k of sortedKeys) {
      if (newParams[k] === undefined || newParams[k] === null) continue;
      let v = String(newParams[k]);
      v = v.replace(/[!'()*]/g, "");
      query.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
    }
    const queryString = query.join("&");
    const w_rid = md5(queryString + mixinKey);
    return `${queryString}&w_rid=${w_rid}`;
  };
  ns.signWbi = signWbi;

  ns.apiFetchWbi = async (baseUrl, params, options = {}) => {
    let qs = await signWbi(params);
    let res = await apiFetch(`${baseUrl}?${qs}`, options);
    let json = await res.json();
    if (json && (json.code === -352 || json.code === -403)) {
      invalidateWbiKeys();
      qs = await signWbi(params);
      res = await apiFetch(`${baseUrl}?${qs}`, options);
      json = await res.json();
    }
    return json;
  };

  // Unified item mappers (resized WebP thumbnails for low VRAM & fast decode)
  ns.mapArchiveVideo = (v) => ({
    bvid: v.bvid || (v.aid ? `av${v.aid}` : ""),
    title: cleanText(v.title),
    author: cleanText(v.owner?.name || v.author || "UP主"),
    mid: v.owner?.mid ? String(v.owner.mid) : v.mid ? String(v.mid) : undefined,
    cid: v.cid || undefined,
    artwork: formatPic(v.pic || v.cover, "thumb"),
    duration: parseDuration(v.duration),
    playCount: formatCount(v.stat?.view ?? v.play),
    pubdate: v.pubdate ? formatPubdate(v.pubdate) : undefined,
  });

  ns.mapSearchVideo = (v) => ({
    bvid: v.bvid || (v.aid ? `av${v.aid}` : ""),
    title: cleanText(v.title),
    author: cleanText(v.author || "UP主"),
    mid: v.mid ? String(v.mid) : undefined,
    artwork: formatPic(v.pic, "thumb"),
    duration: parseDuration(v.duration),
    playCount: formatCount(v.play),
    pubdate: v.pubdate ? formatPubdate(v.pubdate) : undefined,
  });

  ns.mapLiveRoom = (r, isFollowing = false) => ({
    roomId: Number(r.room_id || r.roomid || 0),
    uid: Number(r.uid || 0),
    title: cleanText(r.title || r.roomname || "直播中"),
    uname: cleanText(r.uname || r.nickname || "主播"),
    avatar: formatPic(r.face || r.uface, "avatar"),
    cover: formatPic(
      r.cover || r.user_cover || r.system_cover || r.keyframe,
      "thumb",
    ),
    areaName: cleanText(r.area_v2_name || r.area_name || r.cate_name || ""),
    parentAreaName: cleanText(r.area_v2_parent_name || r.parent_name || ""),
    online: formatCount(r.online),
    isFollowing,
  });

  ns.mapMovieItem = (item) => ({
    seasonId: Number(item.season_id || 0),
    title: cleanText(item.title),
    subTitle: cleanText(item.subTitle || item.sub_title || item.desc || ""),
    cover: formatPic(item.cover, "poster"),
    badge: cleanText(item.badge || item.badge_info?.text || ""),
    score: cleanText(
      item.score ||
        (item.media_score?.score ? String(item.media_score.score) : ""),
    ),
    indexShow: cleanText(item.index_show || item.new_ep?.index_show || ""),
    order: cleanText(item.order || item.season_type_name || ""),
    link: item.link || item.url || "",
    epId:
      item.first_ep?.ep_id ||
      item.first_ep_info?.id ||
      item.eps?.[0]?.id ||
      undefined,
  });

  ns.mapMyBangumiItem = (item) => {
    const rawProgress = cleanText(item.progress || "");
    let lastTime;
    const timeMatch = rawProgress.match(/(\d{1,2}:\d{2}(?::\d{2})?)/);
    if (timeMatch) {
      const secs = parseDuration(timeMatch[1]);
      if (secs > 0) lastTime = secs;
    }
    const lastEpId =
      Number(item.history?.ep_id || item.progress_ep_id || 0) || undefined;
    const firstEpId =
      Number(item.first_ep_info?.id || item.first_ep || item.new_ep?.id || 0) ||
      undefined;
    return {
      seasonId: Number(item.season_id || 0),
      title: cleanText(item.title),
      subTitle: cleanText(item.evaluate || item.summary || item.subtitle || ""),
      cover: formatPic(item.cover, "poster"),
      badge: cleanText(item.badge || item.badge_info?.text || ""),
      score: "",
      indexShow: cleanText(
        item.new_ep?.index_show || item.total_count_text || "",
      ),
      order: cleanText(item.season_type_name || ""),
      link: item.url || "",
      epId: lastEpId || firstEpId,
      progressText: rawProgress || undefined,
      lastEpId,
      lastEpIndex: cleanText(item.history?.ep_index || "") || undefined,
      lastTime,
    };
  };

  ns.mapFavoriteFolder = (f, isCollected = false) => ({
    id: Number(f.id || 0),
    title: cleanText(f.title || "收藏夹"),
    mediaCount: Number(f.media_count || 0),
    isCollected: Boolean(isCollected),
    folderType: Number(f.type || (isCollected ? 21 : 11)),
    cover: formatPic(f.cover, "thumb"),
  });

  ns.mapBangumiEpisode = (ep) => ({
    epId: ep.id || ep.ep_id || 0,
    cid: ep.cid || 0,
    aid: ep.aid || undefined,
    bvid: ep.bvid || undefined,
    title: cleanText(ep.title || ep.show_title || `第${ep.id || ""}集`),
    longTitle: cleanText(ep.long_title || "") || undefined,
    cover: formatPic(ep.cover, "thumb"),
    duration:
      typeof ep.duration === "number"
        ? ep.duration > 10000
          ? Math.round(ep.duration / 1000)
          : ep.duration
        : 0,
    badge: cleanText(ep.badge || ep.badge_info?.text || "") || undefined,
    isPreview: Boolean(ep.status === 13 || ep.badge === "预告"),
  });

  ns.mapHistoryItem = (it) => {
    const h = it.history || {};
    const business = h.business || "archive";
    const isPgc = business === "pgc" || Boolean(h.epid);
    const bvid =
      h.bvid || (isPgc && h.epid ? `ep${h.epid}` : h.oid ? `av${h.oid}` : "");
    const rawProg = typeof it.progress === "number" ? it.progress : 0;
    const progress = rawProg < 0 ? 0 : rawProg;
    return {
      bvid,
      title: cleanText(it.title),
      author: cleanText(it.author_name || (isPgc ? "哔哩哔哩影视" : "UP主")),
      mid: it.author_mid ? String(it.author_mid) : undefined,
      cid: h.cid || undefined,
      epId: h.epid || undefined,
      seasonId: isPgc && it.kid ? Number(it.kid) : undefined,
      artwork: formatPic(
        it.cover || (Array.isArray(it.covers) ? it.covers[0] : null),
        "thumb",
      ),
      duration: typeof it.duration === "number" ? it.duration : 0,
      progress,
      pubdate: it.view_at ? formatPubdate(it.view_at) : undefined,
      badge: cleanText(it.badge || "") || undefined,
    };
  };

  ns.mapWatchLaterItem = (v) => {
    const rawProg = typeof v.progress === "number" ? v.progress : 0;
    return {
      bvid: v.bvid || (v.aid ? `av${v.aid}` : ""),
      title: cleanText(v.title),
      author: cleanText(v.owner?.name || "UP主"),
      mid: v.owner?.mid ? String(v.owner.mid) : undefined,
      cid: v.cid || undefined,
      artwork: formatPic(v.pic, "thumb"),
      duration: typeof v.duration === "number" ? v.duration : 0,
      progress: rawProg < 0 ? 0 : rawProg,
      playCount: formatCount(v.stat?.view),
      pubdate: v.pubdate ? formatPubdate(v.pubdate) : undefined,
    };
  };

  ns.mapFavItem = (m) => ({
    bvid: m.bvid || (m.id ? `av${m.id}` : ""),
    title: cleanText(m.title),
    author: cleanText(m.upper?.name || "UP主"),
    mid: m.upper?.mid ? String(m.upper.mid) : undefined,
    artwork: formatPic(m.cover, "thumb"),
    duration: typeof m.duration === "number" ? m.duration : 0,
    playCount: formatCount(m.cnt_info?.play),
    pubdate: m.pubtime ? formatPubdate(m.pubtime) : undefined,
  });
})();
