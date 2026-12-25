(() => {
  const MAX_REPLY_REQUESTS = 50;
  const MAX_SCAN_PAGES = 60;
  const STORAGE_KEY = "ytf_my_handle";

  const scanCache = new Map();
  const threadCache = new Map();
  const interceptedById = new Map();
  const interceptedBySig = new Map();

  let currentComments = [];
  let rootComment = null;
  let onlyMyDialog = false;
  let treeViewMode = true;
  let activeScanId = 0; // Eşzamanlı taramaları güvenle iptal etmek için kimlik sayacı

  function getMyHandle() {
    return (localStorage.getItem(STORAGE_KEY) || "").trim();
  }

  function setMyHandle(val) {
    localStorage.setItem(STORAGE_KEY, val.trim());
  }

  function normHandle(str) {
    return String(str || "").trim().toLowerCase().replace(/^@/, "");
  }

  // Metindeki @etiketleri tam kullanıcı adı olarak döndürür (cümle sonu noktası hariç)
  function getMentions(text) {
    const found = String(text || "").match(/@[\p{L}\p{M}\p{N}_.\-·]+/gu) || [];
    return new Set(found.map((m) => normHandle(m).replace(/\.+$/, "")));
  }

  function makeSig(author, text) {
    return `${normHandle(author)}|${String(text || "").replace(/\s+/g, " ").trim().slice(0, 60).toLowerCase()}`;
  }

  function getCurrentVideoId() {
    const url = new URL(window.location.href);
    if (url.pathname.startsWith("/shorts/")) {
      const m = url.pathname.match(/\/shorts\/([a-zA-Z0-9_-]{11})/);
      return m ? m[1] : null;
    }
    return url.searchParams.get("v");
  }

  // Bildirim panelinde sayfa adresi videoyu göstermez; kimlikleri yorumun tarih bağlantısından al
  function getCommentLinkInfo(commentEl) {
    const href = commentEl?.querySelector("#published-time-text a[href], a#published-time-text[href]")?.href;
    if (!href) return { videoId: null, commentId: null };
    const url = new URL(href, window.location.origin);
    const shortsId = url.pathname.match(/^\/shorts\/([a-zA-Z0-9_-]{11})/)?.[1];
    return {
      videoId: url.searchParams.get("v") || shortsId || null,
      commentId: url.searchParams.get("lc")?.split(".")[0] || null,
    };
  }

  function setStatus(text, color = "#999") {
    const statusEl = document.getElementById("ytf-status-text");
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.style.color = color;
  }

  function appendFormattedText(container, text) {
    const parts = String(text || "").split(/(@[\w.\-ğüşöçıİĞÜŞÖÇ]+)/g);
    for (const part of parts) {
      if (part.startsWith("@") && part.length > 1) {
        const span = document.createElement("span");
        span.className = "ytf-mention";
        span.textContent = part;
        container.appendChild(span);
      } else {
        container.appendChild(document.createTextNode(part));
      }
    }
  }

  function findContinuationTokens(obj, found = new Set(), seen = new WeakSet(), depth = 0) {
    if (!obj || typeof obj !== "object" || depth > 30) return found;
    if (obj instanceof Node || obj instanceof Window) return found;
    if (seen.has(obj)) return found;
    seen.add(obj);

    if (obj.continuationCommand && typeof obj.continuationCommand.token === "string") {
      found.add(obj.continuationCommand.token);
    }
    if (obj.loadContinuationCommand && typeof obj.loadContinuationCommand.token === "string") {
      found.add(obj.loadContinuationCommand.token);
    }
    if (obj.nextContinuationData && typeof obj.nextContinuationData.continuation === "string") {
      found.add(obj.nextContinuationData.continuation);
    }

    if (Array.isArray(obj)) {
      for (const item of obj) findContinuationTokens(item, found, seen, depth + 1);
    } else {
      for (const key of Object.keys(obj)) {
        if (key === "parent" || key === "__dataHost" || key === "hostElement" || key === "root") continue;
        try {
          findContinuationTokens(obj[key], found, seen, depth + 1);
        } catch {}
      }
    }
    return found;
  }

  function extractCommentsMap(obj, map = new Map(), seen = new WeakSet(), depth = 0) {
    if (!obj || typeof obj !== "object" || depth > 30) return map;
    if (seen.has(obj)) return map;
    seen.add(obj);

    if (obj.commentEntityPayload) {
      const p = obj.commentEntityPayload;
      const id = p.properties?.commentId;
      if (id && !map.has(id)) {
        map.set(id, {
          id,
          author: p.author?.displayName || "Bilinmiyor",
          text: p.properties?.content?.content || "",
          time: p.properties?.publishedTime || "",
          parentId: null,
        });
      }
    }

    if (obj.commentRenderer && obj.commentRenderer.commentId) {
      const r = obj.commentRenderer;
      const id = r.commentId;
      if (!map.has(id)) {
        const text = r.contentText?.runs
          ? r.contentText.runs.map((x) => x.text).join("")
          : r.contentText?.simpleText || "";
        map.set(id, {
          id,
          author: r.authorText?.simpleText || "Bilinmiyor",
          text,
          time: r.publishedTimeText?.runs?.[0]?.text || "",
          parentId: null,
        });
      }
    }

    if (Array.isArray(obj)) {
      for (const item of obj) extractCommentsMap(item, map, seen, depth + 1);
    } else {
      for (const key of Object.keys(obj)) {
        extractCommentsMap(obj[key], map, seen, depth + 1);
      }
    }
    return map;
  }

  function extractThreadItems(json) {
    const commentsById = extractCommentsMap(json);
    const threads = [];
    let nextPageToken = null;

    function walk(obj, depth = 0) {
      if (!obj || typeof obj !== "object" || depth > 25) return;

      if (obj.commentThreadRenderer) {
        const tr = obj.commentThreadRenderer;
        const commentId =
          tr.commentViewModel?.commentViewModel?.commentId ||
          tr.comment?.commentRenderer?.commentId;

        const commentData = commentId ? commentsById.get(commentId) : null;
        const replyTokens = Array.from(findContinuationTokens(tr.replies));

        if (commentData) {
          threads.push({ root: commentData, replyTokens });
        }
        return;
      }

      if (obj.continuationItemRenderer) {
        const toks = Array.from(findContinuationTokens(obj.continuationItemRenderer));
        if (toks.length > 0) nextPageToken = toks[0];
        return;
      }

      if (Array.isArray(obj)) {
        for (const item of obj) walk(item, depth + 1);
      } else {
        for (const key of Object.keys(obj)) walk(obj[key], depth + 1);
      }
    }

    walk(json);
    return { threads, nextPageToken };
  }

  function cacheInterceptedThreads(json) {
    try {
      const { threads } = extractThreadItems(json);
      for (const t of threads) {
        if (t.replyTokens.length === 0) continue;
        if (t.root.id) interceptedById.set(t.root.id, t);
        interceptedBySig.set(makeSig(t.root.author, t.root.text), t);
      }
    } catch {}
  }

  // --- 1. KATMAN: YOUTUBE'UN KENDİ YORUM İSTEKLERİNİ ARKA PLANDA YAKALA ---
  const origFetch = window.fetch.bind(window);
  window.fetch = async function (...args) {
    const res = await origFetch(...args);
    try {
      const url = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
      if (url.includes("/youtubei/v1/next")) {
        res.clone().json().then(cacheInterceptedThreads).catch(() => {});
      }
    } catch {}
    return res;
  };

  // --- 2. KATMAN: SADECE REPLIES ALANINDAN DOM TOKEN TOPLA ---
  function collectReplyTokensFromDom(threadEl) {
    const tokens = new Set();

    const tData = threadEl.data || threadEl.__data?.data;
    if (tData?.replies) findContinuationTokens(tData.replies, tokens);

    const repliesEl = threadEl.querySelector("ytd-comment-replies-renderer");
    if (repliesEl) {
      if (repliesEl.data) findContinuationTokens(repliesEl.data, tokens);
      if (repliesEl.__data?.data) findContinuationTokens(repliesEl.__data.data, tokens);
      repliesEl.querySelectorAll("ytd-continuation-item-renderer, ytd-button-renderer, yt-button-view-model").forEach((el) => {
        if (el.data) findContinuationTokens(el.data, tokens);
        if (el.__data?.data) findContinuationTokens(el.__data.data, tokens);
        if (el.componentProps) findContinuationTokens(el.componentProps, tokens);
      });
    }

    return Array.from(tokens);
  }

  function scrapeVisibleRepliesFromDom(threadEl) {
    const repliesContainer = threadEl.querySelector("#replies");
    if (!repliesContainer) return [];

    const results = [];
    const seenKeys = new Set();
    const models = repliesContainer.querySelectorAll("ytd-comment-view-model, ytd-comment-renderer");

    models.forEach((el, idx) => {
      const author = el.querySelector("#author-text")?.textContent?.trim();
      const text = el.querySelector("#content-text")?.textContent?.trim();
      const time = el.querySelector("#published-time-text")?.textContent?.trim() || "";
      if (!author || !text) return;

      const sig = makeSig(author, text);
      if (seenKeys.has(sig)) return;
      seenKeys.add(sig);

      const id = el.data?.commentId || el.__data?.data?.commentId || `dom_${idx}_${sig}`;
      results.push({ id, author, text, time, parentId: null });
    });

    return results;
  }

  function processRepliesResponse(json, parentId, rootId, commentMap, nextQueue, visitedTokens) {
    const batchMap = extractCommentsMap(json);

    function walk(obj, currentParent, depth = 0) {
      if (!obj || typeof obj !== "object" || depth > 25) return;

      if (obj.commentThreadRenderer) {
        const tr = obj.commentThreadRenderer;
        const cid =
          tr.commentViewModel?.commentViewModel?.commentId ||
          tr.comment?.commentRenderer?.commentId;

        if (cid && cid !== rootId && batchMap.has(cid) && !commentMap.has(cid)) {
          commentMap.set(cid, { ...batchMap.get(cid), parentId: currentParent });
        }

        const subTokens = findContinuationTokens(tr.replies);
        for (const st of subTokens) {
          if (!visitedTokens.has(st)) {
            visitedTokens.add(st);
            nextQueue.push({ token: st, parentId: cid || currentParent });
          }
        }
        return;
      }

      if (obj.commentViewModel?.commentId) {
        const cid = obj.commentViewModel.commentId;
        if (cid !== rootId && batchMap.has(cid) && !commentMap.has(cid)) {
          commentMap.set(cid, { ...batchMap.get(cid), parentId: currentParent });
        }
      }

      if (obj.commentRenderer?.commentId) {
        const cid = obj.commentRenderer.commentId;
        if (cid !== rootId && batchMap.has(cid) && !commentMap.has(cid)) {
          commentMap.set(cid, { ...batchMap.get(cid), parentId: currentParent });
        }
      }

      if (obj.continuationItemRenderer) {
        const toks = findContinuationTokens(obj.continuationItemRenderer);
        for (const tok of toks) {
          if (!visitedTokens.has(tok)) {
            visitedTokens.add(tok);
            nextQueue.push({ token: tok, parentId: currentParent });
          }
        }
        return;
      }

      if (Array.isArray(obj)) {
        for (const item of obj) walk(item, currentParent, depth + 1);
      } else {
        for (const key of Object.keys(obj)) walk(obj[key], currentParent, depth + 1);
      }
    }

    walk(json, parentId);

    for (const [cid, c] of batchMap.entries()) {
      if (cid !== rootId && !commentMap.has(cid)) {
        commentMap.set(cid, { ...c, parentId });
      }
    }

    const allTokens = findContinuationTokens(json);
    for (const tok of allTokens) {
      if (!visitedTokens.has(tok)) {
        visitedTokens.add(tok);
        nextQueue.push({ token: tok, parentId });
      }
    }
  }

  async function innerTubePost(endpoint, payload) {
    const apiKey = window.ytcfg?.get("INNERTUBE_API_KEY");
    const context = window.ytcfg?.get("INNERTUBE_CONTEXT");
    if (!apiKey || !context) throw new Error("YouTube oturum bilgisi bulunamadı.");

    const res = await origFetch(
      `https://www.youtube.com/youtubei/v1/${endpoint}?key=${apiKey}&prettyPrint=false`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ context, ...payload }),
      }
    );

    if (!res.ok) throw new Error(`API Hatası: ${res.status}`);
    return res.json();
  }

  function innerTubeNext(payload) {
    return innerTubePost("next", payload);
  }

  async function getInitialCommentsToken(videoId, params) {
    const json = await innerTubeNext(params ? { videoId, params } : { videoId });
    let token = null;

    const panels = json.engagementPanels || [];
    for (const panel of panels) {
      const id = panel.engagementPanelSectionListRenderer?.panelIdentifier || "";
      if (id.includes("comment")) {
        const tokens = Array.from(findContinuationTokens(panel));
        if (tokens.length > 0) {
          token = tokens[0];
          break;
        }
      }
    }

    if (!token) {
      function findSection(obj, depth = 0) {
        if (!obj || typeof obj !== "object" || depth > 20 || token) return;
        if (obj.itemSectionRenderer?.sectionIdentifier === "comment-item-section") {
          const tokens = Array.from(findContinuationTokens(obj));
          if (tokens.length > 0) token = tokens[0];
          return;
        }
        if (Array.isArray(obj)) {
          for (const item of obj) findSection(item, depth + 1);
        } else {
          for (const key of Object.keys(obj)) findSection(obj[key], depth + 1);
        }
      }
      findSection(json);
    }

    return token;
  }

  // --- 3. KATMAN: API ÜZERİNDEN İLGİLİ YORUMUN GERÇEK TOKEN'INI BUL ---
  // Yorumun kalıcı bağlantısını açar; YouTube bu durumda ilgili zinciri ilk sayfada döndürür
  async function findThreadTokensViaPermalink(videoId, commentId) {
    try {
      const resolved = await innerTubePost("navigation/resolve_url", {
        url: `https://www.youtube.com/watch?v=${videoId}&lc=${commentId}`,
      });
      const params = resolved.endpoint?.watchEndpoint?.params;
      if (!params) return [];

      const token = await getInitialCommentsToken(videoId, params);
      if (!token) return [];

      const { threads } = extractThreadItems(await innerTubeNext({ continuation: token }));
      return threads.find((t) => t.root.id === commentId)?.replyTokens || [];
    } catch (err) {
      console.warn("[YT Yorum Akışı] Kalıcı bağlantı çözülemedi", err);
      return [];
    }
  }

  async function findThreadTokensViaApi(rootData) {
    const videoId = rootData.videoId || getCurrentVideoId();
    if (!videoId) return [];

    if (rootData.id && rootData.id !== "root") {
      setStatus("Yorumun yanıtları aranıyor...");
      const linkedTokens = await findThreadTokensViaPermalink(videoId, rootData.id);
      if (linkedTokens.length > 0) return linkedTokens;
    }

    const targetSig = makeSig(rootData.author, rootData.text);
    let nextToken = await getInitialCommentsToken(videoId);
    let page = 0;

    while (nextToken && page < 15) {
      page++;
      setStatus(`Yorumun yanıt anahtarı aranıyor... (Sayfa ${page})`);
      const json = await innerTubeNext({ continuation: nextToken });
      cacheInterceptedThreads(json);

      const { threads, nextPageToken } = extractThreadItems(json);
      for (const t of threads) {
        if (
          (rootData.id && rootData.id !== "root" && t.root.id === rootData.id) ||
          makeSig(t.root.author, t.root.text) === targetSig
        ) {
          return t.replyTokens;
        }
      }
      nextToken = nextPageToken;
    }

    return [];
  }

  // --- AĞAÇ (TREE) OLUŞTURMA ---
  function buildCommentTree(root, replies) {
    const rootNode = { ...root, isRoot: true, children: [] };
    const nodeById = new Map();
    nodeById.set(rootNode.id, rootNode);

    const lastNodeByAuthor = new Map();
    if (rootNode.author) lastNodeByAuthor.set(normHandle(rootNode.author), rootNode);

    const replyNodes = replies.map((r) => {
      const node = { ...r, isRoot: false, children: [] };
      nodeById.set(node.id, node);
      return node;
    });

    for (const node of replyNodes) {
      let parent = null;

      if (node.parentId && node.parentId !== rootNode.id && node.parentId !== node.id && nodeById.has(node.parentId)) {
        parent = nodeById.get(node.parentId);
      }

      if (!parent) {
        const leadMention = node.text.match(/^\s*@([\w.\-ğüşöçıİĞÜŞÖÇ]+)/);
        if (leadMention) {
          const targetHandle = normHandle(leadMention[1]);
          if (targetHandle !== normHandle(node.author) && lastNodeByAuthor.has(targetHandle)) {
            parent = lastNodeByAuthor.get(targetHandle);
          }
        }
      }

      if (!parent) parent = rootNode;
      parent.children.push(node);

      if (node.author) lastNodeByAuthor.set(normHandle(node.author), node);
    }

    return rootNode;
  }

  function countDescendants(node) {
    let total = 0;
    for (const ch of node.children) total += 1 + countDescendants(ch);
    return total;
  }

  function closeModal() {
    activeScanId++; // Çalışan herhangi bir taramayı anında iptal et
    const old = document.getElementById("ytf-backdrop");
    if (old) old.remove();
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModal();
  });

  function createModal({ titleText, isScannerMode, showBackBtn, onRefresh }) {
    closeModal();

    const backdrop = document.createElement("div");
    backdrop.id = "ytf-backdrop";
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal();
    });

    const modal = document.createElement("div");
    modal.id = "ytf-modal";

    const header = document.createElement("div");
    header.className = "ytf-header";

    const headerLeft = document.createElement("div");
    headerLeft.className = "ytf-header-left";

    if (showBackBtn) {
      const backBtn = document.createElement("button");
      backBtn.className = "ytf-btn";
      backBtn.textContent = "← Listeye Dön";
      backBtn.addEventListener("click", () => openScannerPanel(false));
      headerLeft.appendChild(backBtn);
    }

    const title = document.createElement("span");
    title.className = "ytf-title";
    title.textContent = titleText;
    headerLeft.appendChild(title);

    const headerRight = document.createElement("div");
    headerRight.className = "ytf-header-left";

    if (onRefresh) {
      const refreshBtn = document.createElement("button");
      refreshBtn.className = "ytf-btn";
      refreshBtn.textContent = "↻ Yenile";
      refreshBtn.addEventListener("click", onRefresh);
      headerRight.appendChild(refreshBtn);
    }

    const closeBtn = document.createElement("button");
    closeBtn.className = "ytf-close";
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", closeModal);
    headerRight.appendChild(closeBtn);

    header.append(headerLeft, headerRight);

    const controls = document.createElement("div");
    controls.className = "ytf-controls";

    const handleRow = document.createElement("div");
    handleRow.className = "ytf-row";

    const handleInput = document.createElement("input");
    handleInput.type = "text";
    handleInput.className = "ytf-input";
    handleInput.placeholder = "Kendi @kullaniciadin (isteğe bağlı)";
    handleInput.value = getMyHandle();

    const saveHandleBtn = document.createElement("button");
    saveHandleBtn.className = "ytf-btn";
    saveHandleBtn.textContent = "Kaydet";
    saveHandleBtn.addEventListener("click", () => {
      setMyHandle(handleInput.value);
      saveHandleBtn.textContent = "Kaydedildi";
      setTimeout(() => (saveHandleBtn.textContent = "Kaydet"), 1200);
      if (isScannerMode) {
        runBackgroundScanner("Yeni kullanıcı adı kaydedildi, tarama başlatılıyor...");
      } else {
        const q = document.getElementById("ytf-search-input")?.value.trim() || "";
        renderList(q);
      }
    });

    handleRow.append(handleInput, saveHandleBtn);
    controls.appendChild(handleRow);

    if (isScannerMode) {
      const scanRow = document.createElement("div");
      scanRow.className = "ytf-row";

      const deepLabel = document.createElement("label");
      deepLabel.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12.5px;color:#ccc;cursor:pointer;flex:1;";
      const deepCheck = document.createElement("input");
      deepCheck.type = "checkbox";
      deepCheck.id = "ytf-deep-scan";

      // Checkbox değiştiğinde mevcut taramayı iptal edip UX bilgisiyle otomatik yeniden başlat
      deepCheck.addEventListener("change", () => {
        if (!getMyHandle()) {
          setStatus("Önce yukarıya @kullaniciadinizi yazıp Kaydet'e basın.", "#f59f00");
          return;
        }
        const msg = deepCheck.checked
          ? "Tarama kapalı yanıtların içini de kapsayacak şekilde genişletiliyor..."
          : "Yalnızca ana yorumları kapsayacak şekilde yeniden taranıyor...";
        runBackgroundScanner(msg, deepCheck.checked ? "#8ce99a" : "#6ec0ff");
      });

      deepLabel.append(deepCheck, document.createTextNode("Kapalı yanıtların içini de tara"));

      const startBtn = document.createElement("button");
      startBtn.className = "ytf-btn active";
      startBtn.id = "ytf-start-scan";
      startBtn.textContent = "Taramayı Başlat";

      const stopBtn = document.createElement("button");
      stopBtn.className = "ytf-btn";
      stopBtn.id = "ytf-stop-scan";
      stopBtn.textContent = "Durdur";
      stopBtn.addEventListener("click", () => {
        activeScanId++;
        setStatus("Tarama durduruldu.", "#f59f00");
      });

      scanRow.append(deepLabel, startBtn, stopBtn);
      controls.appendChild(scanRow);
    } else {
      const filterRow = document.createElement("div");
      filterRow.className = "ytf-row";

      const searchInput = document.createElement("input");
      searchInput.type = "text";
      searchInput.id = "ytf-search-input";
      searchInput.className = "ytf-input";
      searchInput.placeholder = "Kullanıcı veya kelime ara...";
      searchInput.addEventListener("input", () => renderList(searchInput.value.trim()));

      const treeBtn = document.createElement("button");
      treeBtn.className = "ytf-btn" + (treeViewMode ? " active-blue" : "");
      treeBtn.textContent = treeViewMode ? "Ağaç Görünümü" : "Düz Akış";
      treeBtn.addEventListener("click", () => {
        treeViewMode = !treeViewMode;
        treeBtn.classList.toggle("active-blue", treeViewMode);
        treeBtn.textContent = treeViewMode ? "Ağaç Görünümü" : "Düz Akış";
        renderList(searchInput.value.trim());
      });

      const myDialogBtn = document.createElement("button");
      myDialogBtn.className = "ytf-btn" + (onlyMyDialog ? " active" : "");
      myDialogBtn.textContent = "Sadece Silsilem";
      myDialogBtn.addEventListener("click", () => {
        if (!getMyHandle()) {
          alert("Önce yukarıdaki kutuya kendi @kullaniciadinizi yazıp Kaydet'e basın.");
          return;
        }
        onlyMyDialog = !onlyMyDialog;
        myDialogBtn.classList.toggle("active", onlyMyDialog);
        renderList(searchInput.value.trim());
      });

      filterRow.append(searchInput, treeBtn, myDialogBtn);
      controls.appendChild(filterRow);
    }

    const statusBar = document.createElement("div");
    statusBar.className = "ytf-status";

    const statusText = document.createElement("span");
    statusText.id = "ytf-status-text";
    statusText.textContent = "Hazır";

    const countText = document.createElement("span");
    countText.id = "ytf-count-text";
    countText.textContent = "0 yorum";

    statusBar.append(statusText, countText);
    controls.appendChild(statusBar);

    const list = document.createElement("div");
    list.className = "ytf-list";
    list.id = "ytf-list";

    modal.append(header, controls, list);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
  }

  function createCommentCardElement(item, myHandleNoAt, isDimContext = false, childCount = 0, onToggleBranch = null) {
    const isMine = myHandleNoAt && normHandle(item.author) === myHandleNoAt;
    const card = document.createElement("div");
    card.className = "ytf-card";
    if (item.isRoot) card.classList.add("ytf-root");
    if (isMine) card.classList.add("ytf-mine");
    if (isDimContext && !item.isRoot && !isMine) card.classList.add("ytf-context-dim");

    const meta = document.createElement("div");
    meta.className = "ytf-meta";

    const authorWrap = document.createElement("div");
    authorWrap.className = "ytf-author-wrap";

    const authorEl = document.createElement("span");
    authorEl.className = "ytf-author";
    authorEl.textContent = item.author;
    authorEl.title = "Bu kişiye göre filtrele";
    authorEl.addEventListener("click", () => {
      const input = document.getElementById("ytf-search-input");
      if (input) {
        input.value = item.author;
        renderList(item.author);
      }
    });
    authorWrap.appendChild(authorEl);

    if (item.isRoot) {
      const b = document.createElement("span");
      b.className = "ytf-badge ytf-badge-root";
      b.textContent = "Ana Yorum";
      authorWrap.appendChild(b);
    } else if (isMine) {
      const b = document.createElement("span");
      b.className = "ytf-badge ytf-badge-mine";
      b.textContent = "Sen";
      authorWrap.appendChild(b);
    }

    if (childCount > 0 && onToggleBranch) {
      const toggleBtn = document.createElement("button");
      toggleBtn.className = "ytf-toggle-branch";
      toggleBtn.textContent = `− ${childCount} yanıt`;
      toggleBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const isCollapsed = onToggleBranch();
        toggleBtn.textContent = isCollapsed ? `+ ${childCount} yanıt` : `− ${childCount} yanıt`;
      });
      authorWrap.appendChild(toggleBtn);
    }

    const timeEl = document.createElement("span");
    timeEl.className = "ytf-time";
    timeEl.textContent = item.time;

    meta.append(authorWrap, timeEl);

    const textEl = document.createElement("div");
    textEl.className = "ytf-text";
    appendFormattedText(textEl, item.text);

    card.append(meta, textEl);
    return card;
  }

  function renderList(filterQuery = "") {
    const listEl = document.getElementById("ytf-list");
    const countEl = document.getElementById("ytf-count-text");
    if (!listEl || !rootComment) return;

    const myHandleNoAt = normHandle(getMyHandle());
    const q = filterQuery.toLowerCase();
    const all = [rootComment, ...currentComments];

    const interactedUsers = new Set();
    if (onlyMyDialog && myHandleNoAt) {
      for (const c of all) {
        if (normHandle(c.author) === myHandleNoAt) {
          getMentions(c.text).forEach((m) => interactedUsers.add(m));
        }
      }
    }

    const hasActiveFilter = Boolean((onlyMyDialog && myHandleNoAt) || q);

    function matchesFilter(c) {
      if (onlyMyDialog && myHandleNoAt) {
        const aLow = normHandle(c.author);
        const ok =
          aLow === myHandleNoAt || getMentions(c.text).has(myHandleNoAt) || interactedUsers.has(aLow);
        if (!ok && !c.isRoot) return false;
      }

      if (q) {
        return c.author.toLowerCase().includes(q) || c.text.toLowerCase().includes(q);
      }
      return true;
    }

    listEl.replaceChildren();

    if (!treeViewMode) {
      const filtered = hasActiveFilter ? all.filter((c) => c.isRoot || matchesFilter(c)) : all;
      countEl.textContent = `${filtered.length} / ${all.length} yorum`;
      for (const item of filtered) {
        listEl.appendChild(createCommentCardElement(item, myHandleNoAt, false, 0, null));
      }
      return;
    }

    const treeRoot = buildCommentTree(rootComment, currentComments);
    let shownCount = 0;

    function pruneAndRender(node, depth = 0) {
      const renderedChildren = [];
      for (const ch of node.children) {
        const childEl = pruneAndRender(ch, depth + 1);
        if (childEl) renderedChildren.push(childEl);
      }

      const selfMatches = matchesFilter(node);
      if (hasActiveFilter && !node.isRoot && !selfMatches && renderedChildren.length === 0) {
        return null;
      }

      shownCount++;
      const wrapper = document.createElement("div");
      wrapper.className = "ytf-tree-node";

      let childrenContainer = null;
      if (renderedChildren.length > 0) {
        childrenContainer = document.createElement("div");
        childrenContainer.className = "ytf-tree-children" + (depth >= 4 ? " ytf-deep-cap" : "");
        for (const chEl of renderedChildren) childrenContainer.appendChild(chEl);
      }

      const descCount = renderedChildren.length > 0 ? countDescendants(node) : 0;
      const card = createCommentCardElement(
        node,
        myHandleNoAt,
        hasActiveFilter && !selfMatches,
        descCount,
        childrenContainer
          ? () => {
              childrenContainer.classList.toggle("ytf-collapsed");
              return childrenContainer.classList.contains("ytf-collapsed");
            }
          : null
      );

      wrapper.appendChild(card);
      if (childrenContainer) wrapper.appendChild(childrenContainer);
      return wrapper;
    }

    const rootEl = pruneAndRender(treeRoot, 0);
    if (rootEl) listEl.appendChild(rootEl);
    countEl.textContent = `${shownCount} / ${all.length} yorum`;
  }

  async function fetchAllRepliesForTokens(tokens, rootId) {
    const commentMap = new Map();
    const queue = tokens.map((t) => ({ token: t, parentId: rootId }));
    const visited = new Set(tokens);
    let reqCount = 0;

    while (queue.length > 0 && reqCount < MAX_REPLY_REQUESTS) {
      const { token, parentId } = queue.shift();
      reqCount++;
      setStatus(`Çekiliyor... (İstek ${reqCount}, ${commentMap.size} yanıt)`);

      const json = await innerTubeNext({ continuation: token });
      processRepliesResponse(json, parentId, rootId, commentMap, queue, visited);

      currentComments = Array.from(commentMap.values());
      const q = document.getElementById("ytf-search-input")?.value.trim() || "";
      renderList(q);
    }

    return { commentMap, reqCount };
  }

  // --- ZİNCİR AKIŞINI AÇ (3 KATMANLI GARANTİLİ) ---
  async function openThreadFlowFromData(
    rootData,
    initialTokens,
    autoMyDialog = false,
    fromScanner = false,
    forceRefresh = false,
    domFallbackReplies = []
  ) {
    onlyMyDialog = autoMyDialog && Boolean(getMyHandle());
    const cacheKey = `${rootData.videoId || getCurrentVideoId()}_${makeSig(rootData.author, rootData.text)}`;

    createModal({
      titleText: "Yorum Akışı",
      isScannerMode: false,
      showBackBtn: fromScanner,
      onRefresh: () =>
        openThreadFlowFromData(rootData, initialTokens, onlyMyDialog, fromScanner, true, domFallbackReplies),
    });

    rootComment = { ...rootData, id: rootData.id || "root", isRoot: true };

    if (!forceRefresh && threadCache.has(cacheKey) && threadCache.get(cacheKey).length > 0) {
      currentComments = threadCache.get(cacheKey);
      renderList();
      setStatus("Önbellekten anında yüklendi.");
      return;
    }

    currentComments = [];
    renderList();

    const intercepted =
      (rootData.id && interceptedById.get(rootData.id)) ||
      interceptedBySig.get(makeSig(rootData.author, rootData.text));

    let tokensToTry =
      initialTokens && initialTokens.length > 0
        ? initialTokens
        : intercepted?.replyTokens || [];

    try {
      let result = { commentMap: new Map(), reqCount: 0 };

      if (tokensToTry.length > 0) {
        setStatus("Kapalı yanıtlar ve iç dallar çekiliyor...");
        result = await fetchAllRepliesForTokens(tokensToTry, rootComment.id);
      }

      if (result.commentMap.size === 0) {
        const apiTokens = await findThreadTokensViaApi(rootComment);
        if (apiTokens.length > 0) {
          result = await fetchAllRepliesForTokens(apiTokens, rootComment.id);
        }
      }

      if (result.commentMap.size === 0 && domFallbackReplies.length > 0) {
        currentComments = domFallbackReplies;
        renderList();
        setStatus("Görünür yanıtlar listelendi.");
        return;
      }

      if (currentComments.length > 0) {
        threadCache.set(cacheKey, currentComments);
        setStatus(
          result.reqCount >= MAX_REPLY_REQUESTS
            ? `Tamamlandı (Limit: ${MAX_REPLY_REQUESTS} istek).`
            : "Tüm yanıtlar ve iç dallar yüklendi."
        );
      } else {
        setStatus("Bu yorumda yanıt bulunamadı.");
      }
    } catch (err) {
      console.error("[YT Yorum Akışı]", err);
      setStatus("Hata oluştu (F12 Konsol).", "#ff6b6b");
    }
  }

  function appendScanMatchCard(listEl, match) {
    const card = document.createElement("div");
    card.className = "ytf-card ytf-clickable ytf-mine";

    const meta = document.createElement("div");
    meta.className = "ytf-meta";

    const authorEl = document.createElement("span");
    authorEl.className = "ytf-author";
    authorEl.textContent = `${match.root.author} (${match.replyTokens.length > 0 ? "Yanıtlı — Silsileyi Aç" : "Aç"})`;

    const timeEl = document.createElement("span");
    timeEl.className = "ytf-time";
    timeEl.textContent = match.root.time;

    meta.append(authorEl, timeEl);

    const textEl = document.createElement("div");
    textEl.className = "ytf-text";
    textEl.textContent = match.root.text.slice(0, 220) + (match.root.text.length > 220 ? "..." : "");

    card.append(meta, textEl);

    if (match.matchedReplySnippet) {
      const sub = document.createElement("div");
      sub.className = "ytf-sub-match";
      sub.textContent = "↳ " + match.matchedReplySnippet.slice(0, 180);
      card.appendChild(sub);
    }

    card.addEventListener("click", () => {
      activeScanId++;
      openThreadFlowFromData(match.root, match.replyTokens, true, true, false, []);
    });

    listEl.appendChild(card);
  }

  // --- ARKA PLANDA TÜM VİDEOYU TARA (OTOMATİK İPTAL & YENİDEN BAŞLATMA DESTEKLİ) ---
  async function runBackgroundScanner(startMsg = null, startColor = "#999") {
    const myScanId = ++activeScanId; // Önceki tüm taramaları anında geçersiz kılar

    const countEl = document.getElementById("ytf-count-text");
    const listEl = document.getElementById("ytf-list");
    const deepScan = document.getElementById("ytf-deep-scan")?.checked || false;

    const myHandleNoAt = normHandle(getMyHandle());
    if (!myHandleNoAt) {
      setStatus("Önce @kullaniciadinizi yazıp Kaydet'e basın.", "#f59f00");
      return;
    }

    const videoId = getCurrentVideoId();
    if (!videoId) {
      setStatus("Video ID algılanamadı.", "#ff6b6b");
      return;
    }

    if (listEl) listEl.replaceChildren();
    if (countEl) countEl.textContent = "0 eşleşme";

    setStatus(
      startMsg ||
        (deepScan
          ? "Kapalı yanıtların içi dahil taranıyor..."
          : "Yorum listesi API'den alınıyor..."),
      startColor
    );

    const matches = [];

    try {
      let nextToken = await getInitialCommentsToken(videoId);
      if (myScanId !== activeScanId) return;

      if (!nextToken) {
        setStatus("Bu videoda yorumlar kapalı veya token bulunamadı.");
        return;
      }

      let scannedThreads = 0;
      let page = 0;

      while (nextToken && page < MAX_SCAN_PAGES) {
        if (myScanId !== activeScanId) return;
        page++;
        setStatus(
          deepScan
            ? `Genişletilmiş tarama... Sayfa ${page} (${scannedThreads} ana yorum + kapalı yanıtlar)`
            : `Taranıyor... Sayfa ${page} (${scannedThreads} ana yorum)`,
          deepScan ? "#8ce99a" : "#999"
        );

        const json = await innerTubeNext({ continuation: nextToken });
        if (myScanId !== activeScanId) return;

        cacheInterceptedThreads(json);
        const { threads, nextPageToken } = extractThreadItems(json);
        nextToken = nextPageToken;

        for (const t of threads) {
          if (myScanId !== activeScanId) return;
          scannedThreads++;

          let isMatch =
            normHandle(t.root.author) === myHandleNoAt ||
            getMentions(t.root.text).has(myHandleNoAt);

          let matchedReplySnippet = "";

          if (!isMatch && deepScan && t.replyTokens.length > 0) {
            setStatus(`Kapalı yanıtlar taranıyor... (${scannedThreads}. ana yorum)`, "#8ce99a");
            const rMap = new Map();
            const rQueue = [...t.replyTokens];
            let rReq = 0;
            while (rQueue.length > 0 && rReq < 5) {
              if (myScanId !== activeScanId) return;
              rReq++;
              const rJson = await innerTubeNext({ continuation: rQueue.shift() });
              if (myScanId !== activeScanId) return;

              extractCommentsMap(rJson, rMap);
              for (const c of rMap.values()) {
                if (
                  normHandle(c.author) === myHandleNoAt ||
                  getMentions(c.text).has(myHandleNoAt)
                ) {
                  isMatch = true;
                  matchedReplySnippet = `${c.author}: ${c.text}`;
                  break;
                }
              }
              if (isMatch) break;
            }
          }

          if (myScanId !== activeScanId) return;

          if (isMatch) {
            const matchObj = { root: t.root, replyTokens: t.replyTokens, matchedReplySnippet };
            matches.push(matchObj);
            if (countEl) countEl.textContent = `${matches.length} eşleşme`;
            if (listEl) appendScanMatchCard(listEl, matchObj);
          }
        }
      }

      if (myScanId !== activeScanId) return;

      scanCache.set(videoId, {
        handle: myHandleNoAt,
        deepScan,
        scannedThreads,
        matches,
      });

      if (matches.length === 0 && !deepScan) {
        setStatus(
          `Ana akışta bulunamadı (${scannedThreads} yorum). Yanıt verdiyseniz yukarıdaki kutucuğu işaretleyin.`,
          "#6ec0ff"
        );
      } else {
        setStatus(
          `Tamamlandı (${scannedThreads} ana yorum${deepScan ? " + kapalı yanıtlar" : ""} tarandı, önbelleğe alındı).`
        );
      }
    } catch (err) {
      if (myScanId !== activeScanId) return;
      console.error("[YT Yorum Akışı]", err);
      setStatus("Tarama hatası (F12 Konsol).", "#ff6b6b");
    }
  }

  function openScannerPanel(forceRescan = false) {
    const videoId = getCurrentVideoId();
    const myHandleNoAt = normHandle(getMyHandle());

    createModal({
      titleText: "Bu Videodaki Yorumlarım",
      isScannerMode: true,
      showBackBtn: false,
      onRefresh: () => runBackgroundScanner("Önbellek yoksayılıyor, yeniden taranıyor..."),
    });

    const startBtn = document.getElementById("ytf-start-scan");
    startBtn.addEventListener("click", () => runBackgroundScanner());

    const cached = videoId ? scanCache.get(videoId) : null;
    if (!forceRescan && cached && cached.handle === myHandleNoAt) {
      const deepCheck = document.getElementById("ytf-deep-scan");
      if (deepCheck) deepCheck.checked = cached.deepScan;

      const countEl = document.getElementById("ytf-count-text");
      const listEl = document.getElementById("ytf-list");

      setStatus(`Önbellekten yüklendi (${cached.scannedThreads} ana yorum taranmıştı).`);
      if (countEl) countEl.textContent = `${cached.matches.length} eşleşme`;
      if (listEl) {
        listEl.replaceChildren();
        for (const m of cached.matches) appendScanMatchCard(listEl, m);
      }
      return;
    }

    if (myHandleNoAt) {
      runBackgroundScanner();
    }
  }

  function injectButtons() {
    if (!document.getElementById("ytf-floating-btn")) {
      const floatBtn = document.createElement("button");
      floatBtn.id = "ytf-floating-btn";
      floatBtn.textContent = "Benim Yorumlarım";
      floatBtn.addEventListener("click", () => openScannerPanel(false));
      document.body.appendChild(floatBtn);
    }

    const threads = document.querySelectorAll("ytd-comment-thread-renderer");
    threads.forEach((thread) => {
      if (thread.closest("ytd-comment-replies-renderer")) return;
      if (thread.dataset.ytfInjected) return;

      const mainComment = thread.querySelector(":scope > ytd-comment-view-model, :scope > ytd-comment-renderer, #comment");
      const header = mainComment?.querySelector("#header-author");
      if (!header) return;

      thread.dataset.ytfInjected = "1";
      const btn = document.createElement("button");
      btn.className = "ytf-open-btn";
      btn.textContent = "Akışı Aç";
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();

        const linkInfo = getCommentLinkInfo(mainComment);
        const rootData = {
          videoId: linkInfo.videoId,
          id:
            mainComment?.data?.commentId ||
            mainComment?.__data?.data?.commentId ||
            linkInfo.commentId ||
            "root",
          author: mainComment?.querySelector("#author-text")?.textContent?.trim() || "Ana Yorum",
          text: mainComment?.querySelector("#content-text")?.textContent?.trim() || "",
          time: mainComment?.querySelector("#published-time-text")?.textContent?.trim() || "",
        };

        const intercepted =
          (rootData.id && interceptedById.get(rootData.id)) ||
          interceptedBySig.get(makeSig(rootData.author, rootData.text));

        const tokens = intercepted?.replyTokens || collectReplyTokensFromDom(thread);
        const visibleFallback = scrapeVisibleRepliesFromDom(thread);

        openThreadFlowFromData(rootData, tokens, false, false, false, visibleFallback);
      });

      header.appendChild(btn);
    });
  }

  const observer = new MutationObserver(() => injectButtons());
  observer.observe(document.body, { childList: true, subtree: true });
  setInterval(injectButtons, 2000);
})();