    // 自訂確認與通知卡片邏輯 (完全取代瀏覽器預設 alert / confirm)
    function customConfirm(message, title = "操作確認") {
      return new Promise((resolve) => {
        const overlay = document.getElementById("customConfirmOverlay");
        const card = document.getElementById("customConfirmCard");
        const titleEl = document.getElementById("customConfirmTitle");
        const bodyEl = document.getElementById("customConfirmBody");
        const badgeEl = document.getElementById("customConfirmBadge");
        const cancelBtn = document.getElementById("customCancelBtn");
        const okBtn = document.getElementById("customOkBtn");

        titleEl.innerText = title;
        bodyEl.innerText = message;
        badgeEl.innerText = "確認";
        badgeEl.style.background = "#f1f5f9";
        badgeEl.style.color = "#0f172a";
        badgeEl.style.borderColor = "#0f172a";
        cancelBtn.style.display = "inline-block";
        cancelBtn.innerText = "取消";
        okBtn.innerText = "確認";

        card.classList.remove("is-closing");
        overlay.classList.remove("is-closing");
        card.style.animation = 'none';
        card.offsetHeight;
        card.style.animation = '';

        overlay.style.display = "flex";

        const cleanup = () => {
          overlay.classList.add("is-closing");
          card.classList.add("is-closing");
          setTimeout(() => {
            overlay.style.display = "none";
            overlay.classList.remove("is-closing");
            card.classList.remove("is-closing");
          }, 160);
          okBtn.onclick = null;
          cancelBtn.onclick = null;
        };

        okBtn.onclick = () => {
          cleanup();
          resolve(true);
        };

        cancelBtn.onclick = () => {
          cleanup();
          resolve(false);
        };
      });
    }

    function customAlert(message, title = "系統通知") {
      return new Promise((resolve) => {
        const overlay = document.getElementById("customConfirmOverlay");
        const card = document.getElementById("customConfirmCard");
        const titleEl = document.getElementById("customConfirmTitle");
        const bodyEl = document.getElementById("customConfirmBody");
        const badgeEl = document.getElementById("customConfirmBadge");
        const cancelBtn = document.getElementById("customCancelBtn");
        const okBtn = document.getElementById("customOkBtn");

        titleEl.innerText = title;
        bodyEl.innerText = message;
        badgeEl.innerText = "通知";
        badgeEl.style.background = "#0f172a";
        badgeEl.style.color = "#ffffff";
        badgeEl.style.borderColor = "#0f172a";
        cancelBtn.style.display = "none";
        okBtn.innerText = "確定";

        card.classList.remove("is-closing");
        overlay.classList.remove("is-closing");
        card.style.animation = 'none';
        card.offsetHeight;
        card.style.animation = '';

        overlay.style.display = "flex";

        const cleanup = () => {
          overlay.classList.add("is-closing");
          card.classList.add("is-closing");
          setTimeout(() => {
            overlay.style.display = "none";
            overlay.classList.remove("is-closing");
            card.classList.remove("is-closing");
          }, 160);
          okBtn.onclick = null;
        };

        okBtn.onclick = () => {
          cleanup();
          resolve(true);
        };
      });
    }

    function customPrompt(message, defaultValue = "", title = "編輯事項") {
      return new Promise((resolve) => {
        const overlay = document.getElementById("customPromptOverlay");
        const card = document.getElementById("customPromptCard");
        const titleEl = document.getElementById("customPromptTitle");
        const bodyEl = document.getElementById("customPromptBody");
        const inputEl = document.getElementById("customPromptInput");
        const cancelBtn = document.getElementById("customPromptCancelBtn");
        const okBtn = document.getElementById("customPromptOkBtn");

        titleEl.innerText = title;
        bodyEl.innerText = message;
        inputEl.value = defaultValue;

        card.classList.remove("is-closing");
        overlay.classList.remove("is-closing");
        card.style.animation = 'none';
        card.offsetHeight;
        card.style.animation = '';

        overlay.style.display = "flex";
        setTimeout(() => { inputEl.focus(); inputEl.select(); }, 50);

        const cleanup = () => {
          overlay.classList.add("is-closing");
          card.classList.add("is-closing");
          setTimeout(() => {
            overlay.style.display = "none";
            overlay.classList.remove("is-closing");
            card.classList.remove("is-closing");
          }, 160);
          okBtn.onclick = null;
          cancelBtn.onclick = null;
          inputEl.onkeydown = null;
        };

        const doConfirm = () => {
          const val = inputEl.value;
          cleanup();
          resolve(val);
        };

        okBtn.onclick = doConfirm;
        cancelBtn.onclick = () => { cleanup(); resolve(null); };
        inputEl.onkeydown = (e) => {
          if (e.key === 'Enter') { e.preventDefault(); doConfirm(); }
          if (e.key === 'Escape') { e.preventDefault(); cleanup(); resolve(null); }
        };
      });
    }

    const DEFAULT_USER_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>';

    function escapeHtml(str) {
      if (!str) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }

    // --- LINE 身分登入與管理 ---
    let currentLiffId = "2011704805-ONtwaq84";
    let currentLineChannelId = "2011709555";
    let currentTurnstileSiteKey = "1x00000000000000000000AA";
    let turnstileWidgetId = null;
    let currentTurnstileToken = "";
    let liffInitPromise = null;

    function getSessionToken() {
      return localStorage.getItem("ckhs_session_token") || sessionStorage.getItem("ckhs_session_token");
    }

    let currentUser = null;
    try {
      const hasLoggedOut = localStorage.getItem("ckhs_logged_out") === "1";
      if (!hasLoggedOut && getSessionToken()) {
        const cached = localStorage.getItem("ckhs_line_user") || sessionStorage.getItem("ckhs_line_user");
        if (cached) {
          const parsed = JSON.parse(cached);
          if (parsed && (parsed.userId || parsed.displayName || parsed.name)) {
            currentUser = parsed;
          }
        }
      }
    } catch (e) { }

    function setSessionToken(token) {
      if (token) {
        try { localStorage.setItem("ckhs_session_token", token); } catch (e) {}
        try { sessionStorage.setItem("ckhs_session_token", token); } catch (e) {}
      } else {
        try { localStorage.removeItem("ckhs_session_token"); } catch (e) {}
        try { sessionStorage.removeItem("ckhs_session_token"); } catch (e) {}
      }
    }

    function setIsAdmin(isAdmin) {
      if (isAdmin) {
        try { localStorage.setItem("ckhs_is_admin", "true"); } catch (e) {}
        try { sessionStorage.setItem("ckhs_is_admin", "true"); } catch (e) {}
      } else {
        try { localStorage.removeItem("ckhs_is_admin"); } catch (e) {}
        try { sessionStorage.removeItem("ckhs_is_admin"); } catch (e) {}
      }
    }

    function isUserLoggedIn() {
      if (!currentUser || typeof currentUser !== "object") return false;
      const uid = String(currentUser.userId || "").trim();
      const name = String(currentUser.displayName || currentUser.name || "").trim();
      if (!(uid || name)) return false;
      return !!getSessionToken();
    }
    window.isUserLoggedIn = isUserLoggedIn;

    function isCurrentUserAdmin() {
      if (!isUserLoggedIn()) return false;
      return localStorage.getItem("ckhs_is_admin") === "true" || sessionStorage.getItem("ckhs_is_admin") === "true";
    }

    function getAdminHeaders() {
      const headers = { 'Content-Type': 'application/json' };
      const sessionToken = getSessionToken();
      if (sessionToken) {
        headers['Authorization'] = `Bearer ${sessionToken}`;
      }

      return headers;
    }

    // --- 座號管理機制 (進入網站時要求輸入座號) ---
    const SEAT_STORAGE_KEY = "ckhs_seat_number";
    // 座號範圍須與後端 (server/security.js SEAT_MIN / SEAT_MAX) 一致，
    // 舊版前端用 1~60、後台用 1~99，導致後台設定 61~99 的座號學生看不到。
    const SEAT_MIN = 1;
    const SEAT_MAX = 99;

    function getSeatNumber() {
      try {
        const s = localStorage.getItem(SEAT_STORAGE_KEY);
        if (s && !isNaN(parseInt(s, 10))) {
          const num = parseInt(s, 10);
          if (num >= SEAT_MIN && num <= SEAT_MAX) return num;
        }
      } catch (e) { }
      return null;
    }
    window.getSeatNumber = getSeatNumber;

    function updateSeatUI() {
      // 座號顯示於使用者頭像內的 .user-chip-seat，由 updateUserUI 統一重繪
      updateUserUI();
    }
    window.updateSeatUI = updateSeatUI;

    function promptSeatNumber(isManualChange = false) {
      const overlay = document.getElementById("seatModalOverlay");
      const card = document.getElementById("seatModalCard");
      const input = document.getElementById("seatNumberInput");
      const errEl = document.getElementById("seatInputError");
      const cancelBtn = document.getElementById("seatModalCancelBtn");
      const titleEl = document.getElementById("seatModalTitle");
      const submitBtn = document.getElementById("seatModalSubmitBtn");

      if (!overlay || !input) return;

      const currentSeat = getSeatNumber();
      input.value = currentSeat ? currentSeat : "";
      if (errEl) errEl.style.display = "none";

      if (isManualChange) {
        titleEl.innerText = "修改座號";
        cancelBtn.style.display = "inline-block";
        submitBtn.innerText = "儲存變更";
      } else {
        titleEl.innerText = "請輸入您的座號";
        cancelBtn.style.display = "none";
        submitBtn.innerText = "確認進入";
      }

      card.classList.remove("is-closing");
      overlay.classList.remove("is-closing");
      overlay.style.animation = 'none';
      card.style.animation = 'none';
      overlay.offsetHeight;
      card.offsetHeight;
      overlay.style.animation = '';
      card.style.animation = '';

      overlay.style.display = "flex";
      setTimeout(() => {
        input.focus();
        input.select();
      }, 60);
    }
    window.promptSeatNumber = promptSeatNumber;

    function closeSeatModal() {
      const overlay = document.getElementById("seatModalOverlay");
      const card = document.getElementById("seatModalCard");
      if (!overlay || !card) return;
      overlay.classList.add("is-closing");
      card.classList.add("is-closing");
      setTimeout(() => {
        overlay.style.display = "none";
        overlay.classList.remove("is-closing");
        card.classList.remove("is-closing");
      }, 180);
    }
    window.closeSeatModal = closeSeatModal;

    async function handleSeatSubmit() {
      const input = document.getElementById("seatNumberInput");
      const errEl = document.getElementById("seatInputError");
      const raw = (input.value || "").trim();
      const num = parseInt(raw, 10);

      if (!raw || isNaN(num) || num < SEAT_MIN || num > SEAT_MAX) {
        if (errEl) {
          errEl.style.display = "block";
          errEl.innerText = `請輸入 ${SEAT_MIN} 到 ${SEAT_MAX} 之間的有效座號`;
        }
        input.focus();
        return;
      }

      localStorage.setItem(SEAT_STORAGE_KEY, String(num));
      localStorage.setItem("class_seat_no", String(num));
      closeSeatModal();
      updateSeatUI();

      // 等後端真的寫入完成再回報結果，不再無條件顯示成功。
      const result = await syncSeatNumberToDb(num);
      if (result.synced) {
        showActionDone(`已設定座號：${num} 號`, { label: "座號設定" });
      } else if (result.reason === "no-session") {
        showUndoToast(`座號：${num} 號（尚未登入，會在登入 LINE 後自動同步）`);
      } else {
        showUndoToast(`座號已儲存於本機，但同步伺服器失敗（${result.reason}），請稍後再設定一次。`);
      }
    }
    window.handleSeatSubmit = handleSeatSubmit;

    async function syncSeatNumberToDb(num) {
      const token = getSessionToken();
      const user = window.currentUser;
      if (!token) {
        // 尚未登入：沒有 session 就無法寫入，此時不可假裝已同步。
        // 座號仍會保留在 localStorage，等 LINE 登入時由 /api/auth/session 帶回。
        return { synced: false, reason: "no-session" };
      }
      try {
        // 必須帶 Content-Type，否則 express.json() 不會解析 body，
        // 後端讀到空物件 → 座號永遠存不進資料庫（API 卻仍回 success）。
        const res = await fetch("/api/user/profile", {
          method: "POST",
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            userId: user?.userId || "",
            seatNumber: num,
            displayName: user?.displayName || user?.name || ""
          })
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.success) {
          return { synced: false, reason: json.error || `HTTP ${res.status}` };
        }
        return { synced: true };
      } catch (e) {
        return { synced: false, reason: (e && e.message) || "連線錯誤" };
      }
    }
    window.syncSeatNumberToDb = syncSeatNumberToDb;

    function updateUserUI() {
      const chip = document.getElementById("userProfileChip");
      if (!chip) return;
      const seatNum = getSeatNumber();
      const seatPrefix = seatNum ? `${seatNum}號 ` : "";

      if (isUserLoggedIn()) {
        const rawName = stripSeatPrefix(currentUser.displayName || currentUser.name) || "成員";
        const fullName = escapeHtml(seatPrefix + rawName);
        const admin = isCurrentUserAdmin();
        const badgeText = admin ? "管理員" : "已登入";
        let avatarHtml = "";
        if (currentUser.pictureUrl) {
          avatarHtml = `<img src="${escapeHtml(currentUser.pictureUrl)}" class="user-chip-avatar" alt="${fullName}" onerror="this.style.display='none'; this.nextElementSibling.style.display='inline-flex';" /><span class="user-chip-fallback" style="display:none;">${DEFAULT_USER_SVG}</span>`;
        } else {
          avatarHtml = `<span class="user-chip-fallback">${DEFAULT_USER_SVG}</span>`;
        }
        const seatBadgeHtml = seatNum
          ? `<span class="user-toolbar-seat-badge" title="座號：${escapeHtml(seatNum)} 號">${escapeHtml(seatNum)}</span>`
          : ``;
        chip.innerHTML = `
          <div class="bottom-toolbar-icon user-toolbar-avatar-wrap">
            ${avatarHtml}
            ${seatBadgeHtml}
          </div>
          <span class="bottom-toolbar-label user-toolbar-name">${escapeHtml(rawName)}</span>
        `;
        chip.title = `目前登入: ${fullName} [${badgeText}] (點選開啟設定)`;
      } else if (document.getElementById("authLoadingOverlay") && document.getElementById("authLoadingOverlay").style.display !== "none") {
        chip.innerHTML = `
          <div class="bottom-toolbar-icon user-toolbar-avatar-wrap">
            <span class="user-chip-fallback">${DEFAULT_USER_SVG}</span>
          </div>
          <span class="bottom-toolbar-label user-toolbar-name">驗證中</span>
        `;
        chip.title = "正在取得 LINE 身分中";
      } else {
        currentUser = null;
        chip.innerHTML = `
          <div class="bottom-toolbar-icon user-toolbar-avatar-wrap">
            <span class="user-chip-fallback">${DEFAULT_USER_SVG}</span>
          </div>
          <span class="bottom-toolbar-label user-toolbar-name">登入</span>
        `;
        chip.title = "點選進行 LINE 登入";
      }

      // 設定與座號管理按鈕常駐於功能列
      const adminBtn = document.getElementById("adminSettingsBtn");
      if (adminBtn) {
        adminBtn.style.display = "inline-flex";
      }
    }

    let loginGateTimer = null;

    function showLoginGate(reason) {
      if (loginGateTimer) {
        clearTimeout(loginGateTimer);
        loginGateTimer = null;
      }
      const overlay = document.getElementById("loginGateOverlay");
      const card = document.getElementById("loginGateCard");
      const desc = document.getElementById("loginGateDesc");
      if (!overlay || !card) return;
      if (desc) {
        desc.innerText = reason || "您尚未登入，請使用 LINE 帳號登入以繼續操作。";
      }

      card.classList.remove("is-closing");
      overlay.classList.remove("is-closing");

      overlay.style.animation = 'none';
      card.style.animation = 'none';
      overlay.offsetHeight; // trigger reflow
      card.offsetHeight;    // trigger reflow
      overlay.style.animation = '';
      card.style.animation = '';

      overlay.style.display = "flex";
      overlay.style.zIndex = "10005";
    }
    window.showLoginGate = showLoginGate;

    function hideLoginGate() {
      if (loginGateTimer) {
        clearTimeout(loginGateTimer);
        loginGateTimer = null;
      }
      const overlay = document.getElementById("loginGateOverlay");
      const card = document.getElementById("loginGateCard");
      if (!overlay || !card) return;
      overlay.classList.add("is-closing");
      card.classList.add("is-closing");
      loginGateTimer = setTimeout(() => {
        overlay.style.display = "none";
        overlay.classList.remove("is-closing");
        card.classList.remove("is-closing");
        overlay.style.animation = '';
        card.style.animation = '';
        loginGateTimer = null;
      }, 180);
    }
    window.hideLoginGate = hideLoginGate;

    function getCleanRedirectUri() {
      const origin = window.location.origin.replace(/\/+$/, '');
      const pathname = window.location.pathname || '';
      if (!pathname || pathname === '/' || pathname === '/index.html') {
        return origin;
      }
      return origin + pathname.replace(/\/+$/, '');
    }

    function getLiffRedirectUri() {
      const origin = window.location.origin.replace(/\/+$/, '');
      const pathname = window.location.pathname || '';
      if (!pathname || pathname === '/' || pathname === '/index.html') {
        return origin;
      }
      return origin + pathname.replace(/\/+$/, '');
    }

    let isLiffReady = false;
    let authLoadingTimer = null;
    let authWakingTimer = null;

    function withTimeout(promise, ms, timeoutVal = null) {
      let timer = null;
      const timeoutPromise = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          if (timeoutVal instanceof Error) reject(timeoutVal);
          else resolve(timeoutVal);
        }, ms);
      });
      return Promise.race([
        promise.finally(() => clearTimeout(timer)),
        timeoutPromise
      ]);
    }

    async function fetchWithTimeout(resource, options = {}) {
      const { timeout = 8000, ...fetchOpts } = options;
      const controller = new AbortController();
      const id = setTimeout(() => controller.abort(), timeout);
      try {
        const response = await fetch(resource, {
          ...fetchOpts,
          signal: controller.signal
        });
        clearTimeout(id);
        return response;
      } catch (err) {
        clearTimeout(id);
        throw err;
      }
    }

    function showAuthLoading(text = "LINE 登入驗證中...") {
      const overlay = document.getElementById("authLoadingOverlay");
      const txtEl = document.getElementById("authLoadingText");
      const subEl = document.getElementById("authLoadingSubtext");
      if (!overlay) return;
      if (txtEl) txtEl.textContent = text;
      if (subEl) subEl.textContent = "正在取得帳號身分與課表設定";
      overlay.classList.remove("fade-out");
      overlay.style.display = "flex";

      if (authWakingTimer) clearTimeout(authWakingTimer);
      authWakingTimer = setTimeout(() => {
        if (subEl && overlay.style.display !== "none") {
          subEl.textContent = "伺服器正在喚醒連線中，請稍候...";
        }
      }, 3000);

      if (authLoadingTimer) clearTimeout(authLoadingTimer);
      // 9 秒逾時兜底自動關閉，避免網路異常或冷啟動時無限卡死
      authLoadingTimer = setTimeout(() => {
        hideAuthLoading();
        if (!getSessionToken()) {
          showLoginGate("登入驗證逾時（伺服器可能正在喚醒中），請再次點擊登入。");
        }
      }, 9000);
    }

    function hideAuthLoading() {
      if (authLoadingTimer) {
        clearTimeout(authLoadingTimer);
        authLoadingTimer = null;
      }
      if (authWakingTimer) {
        clearTimeout(authWakingTimer);
        authWakingTimer = null;
      }
      const overlay = document.getElementById("authLoadingOverlay");
      if (!overlay) return;
      overlay.classList.add("fade-out");
      setTimeout(() => {
        overlay.style.display = "none";
        overlay.classList.remove("fade-out");
      }, 260);
    }

    let liffSdkLoadingPromise = null;
    function initLiffSDKInBackground() {
      if (liffSdkLoadingPromise) return liffSdkLoadingPromise;
      liffSdkLoadingPromise = (async () => {
        // 獲取公共站點設定 (LIFF ID 與 Channel ID)，設定 4 秒逾時避免冷啟動阻塞
        try {
          const res = await fetchWithTimeout('/api/public-config', { timeout: 4000 });
          const json = await res.json();
          if (json && json.success && json.data) {
            if (json.data.line_liff_id) currentLiffId = json.data.line_liff_id.trim();
            if (json.data.line_channel_id) currentLineChannelId = json.data.line_channel_id.trim();
            if (json.data.turnstile_site_key) currentTurnstileSiteKey = json.data.turnstile_site_key.trim();
            if (json.data.app_version) {
              const vEl = document.getElementById("appVersion");
              if (vEl) vEl.innerText = `v${json.data.app_version}`;
            }
          }
        } catch (e) {
          console.warn("取得 /api/public-config 逾時或略過，採用備援預設設定:", e);
        }

        const noticeEl = document.getElementById("liffStatusNotice");
        if (noticeEl && currentLiffId) {
          noticeEl.innerText = `LINE MINI App 運作中 (ID: ${currentLiffId.substring(0, 8)}...)`;
        }

        // 等待 LIFF SDK 非同步載入完成 (縮短最多等待至 4 秒)
        if (!window.liff) {
          await new Promise((resolve) => {
            let waited = 0;
            const iv = setInterval(() => {
              waited += 100;
              if (window.liff || waited >= 4000) {
                clearInterval(iv);
                resolve();
              }
            }, 100);
          });
        }

        const liffObj = window.liff;
        if (currentLiffId && liffObj) {
          try {
            // 攔截並移除 LINE LIFF SDK 內部動態注入的 lui-alert
            try {
              const alertObserver = new MutationObserver((mutations) => {
                for (const m of mutations) {
                  for (const n of m.addedNodes) {
                    if (n.nodeType === 1) {
                      if (
                        n.tagName === 'LUI-ALERT' ||
                        (n.id && n.id.startsWith('liffAlert-')) ||
                        (typeof n.querySelector === 'function' && n.querySelector('lui-alert, [id^="liffAlert-"]'))
                      ) {
                        n.remove();
                      }
                    }
                  }
                }
              });
              alertObserver.observe(document.documentElement, { childList: true, subtree: true });
            } catch (e) { }

            // 嚴格確保 liff.init 在整個生命週期中僅執行一次，並加上 6 秒逾時防禦
            if (!isLiffReady) {
              await withTimeout(
                liffObj.init({
                  liffId: currentLiffId,
                  withLoginOnExternalBrowser: false
                }),
                6000,
                new Error('liff.init 逾時')
              );
              isLiffReady = true;
            }

            // 檢查是否可使用 LINE 原生分享卡片
            try {
              if (liffObj.isApiAvailable && liffObj.isApiAvailable('shareTargetPicker')) {
                const shareBtn = document.getElementById("shareMiniAppBtn");
                if (shareBtn) shareBtn.style.display = "inline-flex";
              }
            } catch (e) { }
          } catch (err) {
            console.warn("LIFF 背景初始化略過或異常:", err);
          }
        }
        return window.liff;
      })();
      return liffSdkLoadingPromise;
    }

    async function exchangeSessionWithLiff(liffObj) {
      if (!liffObj || !liffObj.isLoggedIn || !liffObj.isLoggedIn()) return false;
      let profile = null;
      try {
        profile = await withTimeout(liffObj.getProfile(), 3500, null);
      } catch (e) { }
      if (!profile) {
        try {
          const decoded = liffObj.getDecodedIDToken();
          if (decoded) {
            profile = {
              displayName: decoded.name || 'LINE 使用者',
              pictureUrl: decoded.picture || '',
              userId: decoded.sub || 'line_user'
            };
          }
        } catch (e) { }
      }

      if (!profile) return false;

      currentUser = {
        name: profile.displayName || 'LINE 使用者',
        displayName: profile.displayName || 'LINE 使用者',
        pictureUrl: profile.pictureUrl || '',
        userId: profile.userId
      };
      try { localStorage.setItem("ckhs_line_user", JSON.stringify(currentUser)); } catch (e) { }

      let idToken = null;
      try { if (liffObj.getIDToken) idToken = liffObj.getIDToken(); } catch (e) { }
      let accessToken = null;
      try { if (liffObj.getAccessToken) accessToken = liffObj.getAccessToken(); } catch (e) { }

      let sJson = null;
      try {
        const sRes = await fetchWithTimeout('/api/auth/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...currentUser,
            idToken,
            accessToken,
            seatNumber: getSeatNumber()
          }),
          timeout: 8500
        });
        sJson = await sRes.json().catch(() => ({}));
      } catch (sessErr) {
        console.warn("建立 Session 連線逾時或失敗:", sessErr);
      }

      if (sJson && sJson.success && sJson.sessionToken) {
        setSessionToken(sJson.sessionToken);
        setIsAdmin(!!sJson.isAdmin);
        if (sJson.data) {
          currentUser = {
            userId: sJson.data.userId,
            displayName: sJson.data.displayName,
            name: sJson.data.displayName,
            seatNumber: sJson.data.seatNumber ?? null,
            pictureUrl: sJson.data.pictureUrl || currentUser.pictureUrl || ""
          };
          try { localStorage.setItem("ckhs_line_user", JSON.stringify(currentUser)); } catch (e) { }
          if (sJson.data.seatNumber && !getSeatNumber()) {
            localStorage.setItem(SEAT_STORAGE_KEY, String(sJson.data.seatNumber));
            localStorage.setItem("class_seat_no", String(sJson.data.seatNumber));
            updateSeatUI();
          }
        }
        hideLoginGate();
        updateUserUI();
        syncWithServer();
        if (typeof window.triggerOnboardingIfNeed === 'function') {
          setTimeout(window.triggerOnboardingIfNeed, 250);
        }
        if (!getSeatNumber()) {
          setTimeout(() => {
            if (isUserLoggedIn() && !getSeatNumber()) {
              promptSeatNumber(false);
            }
          }, 450);
        }
        return true;
      }
      return false;
    }

    async function doInitLiff() {
      const urlParams = new URLSearchParams(window.location.search);
      const hasCodeOrLiff = urlParams.has('code') || urlParams.has('liff.state');
      const hasLoggedOut = localStorage.getItem("ckhs_logged_out") === "1";
      const sessionToken = getSessionToken();

      // ========================================================
      // 路徑 A：既有有效 Session (極速直入，0 毫秒呈現)
      // ========================================================
      if (!hasLoggedOut && sessionToken && !hasCodeOrLiff) {
        hideAuthLoading();
        hideLoginGate();
        updateUserUI();
        syncWithServer();

        // 背景非同步驗證 Session 有效性（設定 5 秒逾時，不阻擋畫面）
        fetchWithTimeout('/api/auth/session', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${sessionToken}`
          },
          body: JSON.stringify({ refreshOnly: true }),
          timeout: 5000
        }).then(res => res.json()).then(vJson => {
          if (vJson && vJson.success && vJson.data) {
            currentUser = {
              userId: vJson.data.userId,
              displayName: vJson.data.displayName,
              name: vJson.data.displayName,
              seatNumber: vJson.data.seatNumber ?? null,
              pictureUrl: vJson.data.pictureUrl || (currentUser ? currentUser.pictureUrl : "")
            };
            try { localStorage.setItem("ckhs_line_user", JSON.stringify(currentUser)); } catch (e) { }
            setIsAdmin(!!vJson.isAdmin);
            if (vJson.data.seatNumber && !getSeatNumber()) {
              localStorage.setItem(SEAT_STORAGE_KEY, String(vJson.data.seatNumber));
              localStorage.setItem("class_seat_no", String(vJson.data.seatNumber));
              updateSeatUI();
            }
            updateUserUI();
          } else if (vJson && vJson.success === false) {
            setSessionToken(null);
            setIsAdmin(false);
            localStorage.removeItem("ckhs_line_user");
            sessionStorage.removeItem("ckhs_line_user");
            currentUser = null;
            updateUserUI();
            showLoginGate("登入已失效，請使用 LINE 重新登入。");
          }
        }).catch(() => { });

        initLiffSDKInBackground();

        if (typeof window.triggerOnboardingIfNeed === 'function') {
          setTimeout(window.triggerOnboardingIfNeed, 250);
        }
        if (!getSeatNumber()) {
          setTimeout(() => {
            if (isUserLoggedIn() && !getSeatNumber()) {
              promptSeatNumber(false);
            }
          }, 450);
        }
        return;
      }

      // ========================================================
      // 路徑 B：OAuth 回跳換證 或 LINE App 內直接進入（自動登入）
      // ========================================================
      if (hasCodeOrLiff) {
        showAuthLoading("LINE 登入驗證中...");
      }

      try {
        // 設定 7 秒逾時避免 LIFF SDK 初始化掛死
        const liffObj = await withTimeout(initLiffSDKInBackground(), 7000, null);
        if (liffObj && liffObj.isLoggedIn && liffObj.isLoggedIn()) {
          const ok = await exchangeSessionWithLiff(liffObj);
          if (ok) {
            localStorage.removeItem("ckhs_logged_out");
            hideAuthLoading();
            return;
          }
        }
      } catch (err) {
        console.warn("LIFF 初始化或登入判定異常:", err);
      } finally {
        hideAuthLoading();
        // 清除網址列殘留的 code 與 liff.state，避免使用者重整時重複以失效代碼換證卡死
        if (hasCodeOrLiff) {
          try {
            const cleanUrl = window.location.pathname + window.location.hash;
            window.history.replaceState({}, document.title, cleanUrl || '/');
          } catch (e) { }
        }
      }

      // ========================================================
      // 路徑 C：未登入訪客 (顯示登入引導)
      // ========================================================
      setSessionToken(null);
      setIsAdmin(false);
      localStorage.removeItem("ckhs_line_user");
      sessionStorage.removeItem("ckhs_line_user");
      currentUser = null;
      updateUserUI();
      hideAuthLoading();

      const pendingGateMsg = sessionStorage.getItem("ckhs_show_login_gate");
      if (pendingGateMsg) {
        sessionStorage.removeItem("ckhs_show_login_gate");
        showLoginGate(pendingGateMsg);
      } else {
        showLoginGate("本系統全面採用 LINE 帳號授權登入。登入後即可編輯課堂事項、標記完成狀態與接收提醒。");
      }
    }

    function initLiff() {
      if (!liffInitPromise) {
        liffInitPromise = doInitLiff();
      }
      return liffInitPromise;
    }

    async function triggerLineLogin() {
      if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
        await customAlert("本地開發環境（localhost）不支援 LINE 官方跳轉授權，請使用正式站點測試 LINE 登入。", "提示");
        return;
      }

      showAuthLoading("正在前往 LINE 登入授權...");

      const btn = document.getElementById("btnLineLogin");
      const originalContent = btn ? btn.innerHTML : "";
      if (btn) {
        btn.disabled = true;
        btn.style.opacity = "0.7";
        btn.innerHTML = `<span>跳轉 LINE 登入中...</span>`;
      }

      try {
        window.__hasLoggedOutOnThisPage = false;
        localStorage.removeItem("ckhs_logged_out");
        sessionStorage.removeItem("ckhs_pending_liff_login");

        // 登入點擊時給予最多 3 秒初始化，超時直接降級官方網址跳轉
        const liffObj = await withTimeout(initLiffSDKInBackground(), 3000, null);
        const liffId = (currentLiffId || "2011704805-ONtwaq84").trim();
        const redirectUri = getLiffRedirectUri();

        // 1. 若已經在 LINE 客戶端內 (Android LINE / iOS LINE)，調用 liff.login() 會拋出例外
        //    因此在 LINE 內部直接導向官方 LIFF 進入點觸發原生授權
        if (liffObj && typeof liffObj.isInClient === 'function' && liffObj.isInClient()) {
          window.location.href = `https://liff.line.me/${liffId}`;
          return;
        }

        // 2. 外部瀏覽器 (如 Android Chrome, Safari 等)：使用官方 liff.login
        if (liffObj && typeof liffObj.login === 'function') {
          try {
            liffObj.login({ redirectUri: redirectUri });
            return;
          } catch (loginErr) {
            console.warn("liffObj.login 調用失敗，使用官方 LIFF 網址跳轉:", loginErr);
          }
        }

        // 3. 兜底保障
        window.location.href = `https://liff.line.me/${liffId}`;
      } catch (err) {
        console.error("LINE 登入跳轉失敗:", err);
        const liffId = (currentLiffId || "2011704805-ONtwaq84").trim();
        window.location.href = `https://liff.line.me/${liffId}`;
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.style.opacity = "1";
          btn.innerHTML = originalContent;
        }
      }
    }

    async function shareMiniApp() {
      if (!isUserLoggedIn()) {
        showLoginGate("請先登入後再使用分享功能。");
        return;
      }
      const liffObj = window.liff;
      if (!liffObj || !liffObj.isApiAvailable || !liffObj.isApiAvailable('shareTargetPicker')) {
        await customAlert("目前環境不支援 LINE 快速分享。", "提示");
        return;
      }
      try {
        const shareUrl = `https://liff.line.me/${currentLiffId}`;
        await liffObj.shareTargetPicker([
          {
            type: "text",
            text: `高二10班課表與事項通知系統（LINE MINI App）：\n${shareUrl}`
          }
        ]);
      } catch (e) {
        console.warn("分享取消或失敗:", e);
      }
    }

    async function doLogoutAction() {
      const wantLogout = await customConfirm("確定要登出並切換帳號嗎？", "登出確認");
      if (!wantLogout) return;

      const confirmOverlay = document.getElementById("customConfirmOverlay");
      if (confirmOverlay) {
        confirmOverlay.style.display = "none";
        confirmOverlay.classList.remove("is-closing");
      }

      window.__hasLoggedOutOnThisPage = true;
      try {
        localStorage.setItem("ckhs_logged_out", "1");
      } catch (e) { }

      const activeToken = getSessionToken();
      if (activeToken) {
        try {
          fetch('/api/auth/logout', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${activeToken}` }
          }).catch(() => { });
        } catch (e) { }
      }

      const liffObj = window.liff;
      if (currentLiffId && liffObj && liffObj.isLoggedIn && liffObj.isLoggedIn()) {
        try {
          liffObj.logout();
        } catch (e) { }
      }
      currentUser = null;
      setSessionToken(null);
      setIsAdmin(false);
      try {
        localStorage.removeItem("ckhs_line_user");
        sessionStorage.removeItem("ckhs_line_user");
      } catch (e) { }

      if (window.history && window.history.replaceState) {
        const cleanUrl = window.location.origin + window.location.pathname;
        window.history.replaceState({}, document.title, cleanUrl);
      }

      updateUserUI();
      syncWithServer();

      try {
        sessionStorage.setItem("ckhs_show_login_gate", "已成功登出。如需新增課堂事項、標記狀態或進行設定，請點選下方登入。");
      } catch (e) { }
      showLoginGate("已成功登出。如需新增課堂事項、標記狀態或進行設定，請點選下方登入。");
    }
    window.doLogoutAction = doLogoutAction;

    async function handleUserChipClick() {
      if (!isUserLoggedIn()) {
        showLoginGate("進入本站請先登入。登入後即可進行課堂事項編輯、標註完成狀態與系統設定。");
        return;
      }
      openSettingsModal();
    }
    window.handleUserChipClick = handleUserChipClick;

    function getAuthHeaders(extra = {}) {
      const token = getSessionToken();
      const headers = { ...extra };
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
      return headers;
    }

    const STORAGE_KEY = "ckhs_class_schedule_todos_v2";
    const dayNames = ["", "星期一", "星期二", "星期三", "星期四", "星期五"];
    const periodNames = {
      1: "第一節",
      2: "第二節",
      3: "第三節",
      4: "第四節",
      5: "第五節",
      6: "第六節",
      7: "第七節",
      9: "其他事項"
    };

    const SEMESTER_START = new Date(2026, 7, 31); // 2026-08-31 Monday = Week 1
    const TOTAL_WEEKS = 21;

    // 單雙週課程：物理(雙)/化學(單) — 偶數週(雙週)上物理，奇數週(單週)上化學
    function resolveGeneticsSubject(weekNum) {
      return (weekNum % 2 === 0) ? "物理" : "化學";
    }

    // 依當前週次更新課表中「單雙週交替」的課程內容
    function updateGeneticsSubject() {
      document.querySelectorAll(".slot-content[data-genetics]").forEach(el => {
        el.innerText = resolveGeneticsSubject(currentWeek);
      });
    }

    // 國定假日 (115學年度上學期 2026-08-31 ~ 2027-01 期間之放假日)
    // 與週末同樣視為無排定課程，並在課表欄位標示放假
    const HOLIDAYS = {
      "2026-09-25": "中秋節",
      "2026-09-28": "教師節",
      "2026-10-09": "國慶補假",
      "2026-10-26": "光復紀念補假",
      "2026-12-25": "行憲紀念日",
      "2027-01-01": "元旦"
    };

    // 定期考試日期：段考日課程暫停，課表欄位標示段考
    const EXAMS = [
      { start: "2026-10-13", end: "2026-10-14", name: "第1次定期考" },
      { start: "2026-12-01", end: "2026-12-02", name: "第2次定期考" },
      { start: "2027-01-18", end: "2027-01-20", name: "第3次定期考" }
    ];

    function getExamByDate(dateStr) {
      return EXAMS.find(e => dateStr >= e.start && dateStr <= e.end) || null;
    }

    function formatKeyDate(dObj) {
      const p = (n) => String(n).padStart(2, '0');
      return `${dObj.getFullYear()}-${p(dObj.getMonth() + 1)}-${p(dObj.getDate())}`;
    }

    function getWeekRange(weekNum) {
      const start = new Date(SEMESTER_START.getTime() + (weekNum - 1) * 7 * 86400000);
      const end = new Date(start.getTime() + 4 * 86400000);
      const pad = (n) => String(n).padStart(2, '0');
      return `${pad(start.getMonth() + 1)}/${pad(start.getDate())}~${pad(end.getMonth() + 1)}/${pad(end.getDate())}`;
    }

    function calculateCurrentWeek() {
      const now = new Date();
      const diffDays = Math.floor((now - SEMESTER_START) / 86400000);
      const week = Math.floor(diffDays / 7) + 1;
      if (week < 1) return 1;
      if (week > TOTAL_WEEKS) return TOTAL_WEEKS;
      return week;
    }

    const ACTUAL_CURRENT_WEEK = calculateCurrentWeek(); // 真正當前日期的週次
    let currentWeek = ACTUAL_CURRENT_WEEK;              // 目前使用者正在查看的週次
    let todosData = {};
    let currentSlotKey = null;
    let systemSettings = { remind_time: '15:00', is_active: '1' };

    // 本地儲存載入
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) todosData = JSON.parse(saved);
    } catch (e) {
      todosData = {};
    }

    let isServerSynced = false;
    let lastLocalSaveTime = 0;
    let syncInFlight = false;

    // 與伺服器同步 (公開讀取，全班資料即時統一)
    async function syncWithServer() {
      // 去重：同時間僅允許一個同步請求在進行，避免頁面初始化時多次呼叫重複 fetch
      if (syncInFlight) return;
      syncInFlight = true;
      try {
        const isForceRefresh = new URLSearchParams(window.location.search).has('refresh');
        if (isForceRefresh) {
          lastLocalSaveTime = 0;
        }

        const res = await fetch('/api/todos');
        const json = await res.json();
        if (json && json.success && json.data) {
          // 若非強制重整，且本地剛在 2.5 秒內儲存過，保留本地為事實來源，避免競態重繪
          if (!isForceRefresh && (Date.now() - lastLocalSaveTime < 2500)) {
            return;
          }

          // 清理伺服器回傳中的非陣列髒 key
          const serverData = {};
          Object.keys(json.data).forEach(k => {
            if (Array.isArray(json.data[k])) {
              serverData[k] = json.data[k];
            }
          });

          // 若為確認頁跳轉之強制重整，直接以伺服器最新數據為準並更新徽章
          if (isForceRefresh) {
            todosData = serverData;
            isServerSynced = true;
            try { localStorage.setItem(STORAGE_KEY, JSON.stringify(todosData)); } catch (e) {}
            updateCellBadges();
            return;
          }

          // 伺服器與本地資料完全一致時，直接返回，不引發 DOM 任何重繪
          const serverDataStr = JSON.stringify(serverData);
          const localDataStr = JSON.stringify(todosData);
          if (serverDataStr === localDataStr) {
            isServerSynced = true;
            return;
          }

          if (isServerSynced) {
            // 已完成初次同步：伺服器為唯一事實來源，直接採用
            todosData = serverData;
          } else if (Object.keys(serverData).length > 0) {
            // 首次同步：保護性合併，確保本地尚未推送的事項不被覆蓋
            const merged = { ...serverData };
            Object.keys(todosData).forEach(k => {
              if (!Array.isArray(todosData[k])) return;
              if (!merged[k]) {
                merged[k] = todosData[k];
              } else {
                const existingTexts = new Set(merged[k].map(item => `${item.text}_${item.createdAt || ''}`));
                todosData[k].forEach(localItem => {
                  const itemKey = `${localItem.text}_${localItem.createdAt || ''}`;
                  if (!existingTexts.has(itemKey)) {
                    merged[k].push(localItem);
                    existingTexts.add(itemKey);
                  }
                });
              }
            });
            todosData = merged;
          } else if (Object.keys(todosData).length > 0) {
            // 伺服器為空但本地有事項（首次同步），保留本地
          } else {
            todosData = {};
          }

          isServerSynced = true;
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(todosData));
          } catch (e) { }

          updateCellBadges();

          // 若當前正開啟事項彈窗且使用者非正在編輯中，才重繪
          if (currentSlotKey) {
            const listEl = document.getElementById("todoList");
            if (listEl && !listEl.querySelector(".is-editing")) {
              renderTodoList();
            }
          }
        }
      } catch (e) {
        console.warn('同步待辦事項失敗:', e);
      } finally {
        try {
          const res = await fetch('/api/settings');
          const json = await res.json();
          if (json.success && json.data) {
            systemSettings = json.data;
          }
        } catch (e) { }
        syncInFlight = false;
      }
    }

    let saveTodosTimer = null;

    // 實際送出待辦事項到伺服器（回傳 Promise，供需要等待寫入完成的流程使用）
    function pushTodosToServer() {
      return fetch('/api/todos', {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(todosData)
      }).then(r => r.json()).then(resJson => {
        if (resJson && resJson.success) {
          isServerSynced = true;
        }
        return resJson;
      });
    }

    // 立即送出待辦事項（略過防抖），確保伺服器已收到最新狀態
    function flushTodos() {
      if (saveTodosTimer) {
        clearTimeout(saveTodosTimer);
        saveTodosTimer = null;
      }
      return pushTodosToServer().catch(err => {
        console.error(err);
        return null;
      });
    }

    function saveTodos() {
      lastLocalSaveTime = Date.now();
      // 寫入前清理非陣列的髒 key
      Object.keys(todosData).forEach(k => {
        if (!Array.isArray(todosData[k])) delete todosData[k];
      });

      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(todosData));
      } catch (e) { }

      // 防護機制：尚未完成伺服器同步前，若本地為空絕不覆蓋後端資料庫
      if (!isServerSynced && Object.keys(todosData).length === 0) {
        console.warn('[Todos] 尚未完成初次同步且資料為空，略過儲存');
        return;
      }

      if (saveTodosTimer) clearTimeout(saveTodosTimer);
      saveTodosTimer = setTimeout(() => {
        saveTodosTimer = null;
        pushTodosToServer().catch(err => console.error(err));
      }, 200);
    }

    // 頁面重回前景焦點或定時自動同步最新全班事項
    window.addEventListener('focus', () => {
      syncWithServer();
    });
    setInterval(() => {
      syncWithServer();
    }, 10000);

    // 初始化週次下拉選單 (附帶標註本週、下週，避免放錯)
    const weekSelectEl = document.getElementById("weekSelect");
    for (let w = 1; w <= TOTAL_WEEKS; w++) {
      const opt = document.createElement("option");
      opt.value = w;
      let label = `第 ${w} 週`;
      if (w === ACTUAL_CURRENT_WEEK) {
        label += " (本週)";
      } else if (w === ACTUAL_CURRENT_WEEK + 1) {
        label += " (下週)";
      }
      opt.innerText = label;
      weekSelectEl.appendChild(opt);
    }

    // 更新今日與指引狀態
    function updateDateOrientation() {
      const now = new Date();
      const pad = n => String(n).padStart(2, '0');
      const todayStr = `${now.getFullYear()}年${pad(now.getMonth() + 1)}月${pad(now.getDate())}日 ${dayNames[now.getDay() === 0 ? 7 : now.getDay()] || ''}`;
      const todayEl = document.getElementById("todayDisplayStr");
      if (todayEl) todayEl.innerText = `今天是：${todayStr}`;

      // 更新課表表頭今天與明天的高亮 (僅在查看本週時高亮今天與明天)
      const todayJs = now.getDay();
      const todayDayIdx = todayJs === 0 ? 7 : todayJs;
      const tomorrowDayIdx = todayDayIdx === 5 ? 1 : todayDayIdx + 1;

      // 前端樣式沿用 HOLIDAYS：供格子打樣式的查詢輔助
      for (let d = 1; d <= 5; d++) {
        const th = document.getElementById(`thDay${d}`);
        if (!th) continue;

        // 計算此欄在當前週次的實際日期 (d=1 為週一)
        const slotDate = new Date(SEMESTER_START.getTime() + (currentWeek - 1) * 7 * 86400000 + (d - 1) * 86400000);
        const dateStr = `${slotDate.getFullYear()}-${pad(slotDate.getMonth() + 1)}-${pad(slotDate.getDate())}`;
        const holidayName = HOLIDAYS[dateStr] || '';
        const isHoliday = !!holidayName;
        const exam = getExamByDate(dateStr);
        const isExam = !!exam;

        // 表頭文字：星期 + 月/日 (e.g. 一 12/25)
        const shortDayName = dayNames[d].replace('星期', '');
        const dateLabel = `${slotDate.getMonth() + 1}/${slotDate.getDate()}`;
        th.setAttribute("data-date", dateStr);
        th.setAttribute("data-holiday", isHoliday ? holidayName : '');
        th.setAttribute("data-exam", isExam ? exam.name : '');
        th.innerHTML = `${shortDayName}<span class="day-date">&nbsp;${dateLabel}</span>`;

        // 清空原有 badge
        th.classList.remove("col-today", "col-tomorrow", "is-holiday", "is-exam-day");
        const existingBadge = th.querySelector(".day-badge-today, .day-badge-tomorrow, .day-badge-holiday, .day-badge-exam");
        if (existingBadge) existingBadge.remove();

        if (isHoliday) {
          th.classList.add("is-holiday");
          const b = document.createElement("span");
          b.className = "day-badge-holiday";
          b.innerText = `放假 · ${holidayName}`;
          th.appendChild(b);
        } else if (isExam) {
          th.classList.add("is-exam-day");
          const b = document.createElement("span");
          b.className = "day-badge-exam";
          b.innerText = `段考 · ${exam.name}`;
          th.appendChild(b);
        } else if (currentWeek === ACTUAL_CURRENT_WEEK) {
          if (d === todayDayIdx) {
            th.classList.add("col-today");
            const b = document.createElement("span");
            b.className = "day-badge-today";
            b.innerText = "今天";
            th.appendChild(b);
          } else if (d === tomorrowDayIdx && todayDayIdx >= 1 && todayDayIdx <= 4) {
            th.classList.add("col-tomorrow");
            const b = document.createElement("span");
            b.className = "day-badge-tomorrow";
            b.innerText = "明日推播";
            th.appendChild(b);
          }
        }
      }

      // 更新各格子：國定假日整欄放假樣式；段考日整欄標示但課程照常可點擊
      document.querySelectorAll(".slot-cell").forEach(cell => {
        const slot = cell.getAttribute("data-slot");
        const day = parseInt(slot.split("-")[1], 10);
        const thHoliday = day >= 1 && day <= 5 ? (document.getElementById(`thDay${day}`).getAttribute("data-holiday") || '') : '';
        const thExam = day >= 1 && day <= 5 ? (document.getElementById(`thDay${day}`).getAttribute("data-exam") || '') : '';
        if (thHoliday) {
          cell.classList.add("is-holiday");
          cell.classList.remove("col-today-cell");
          cell.setAttribute("data-holiday", thHoliday);
          const contentEl = cell.querySelector(".slot-content");
          if (contentEl && !cell.querySelector(".slot-holiday-label")) {
            const label = document.createElement("div");
            label.className = "slot-holiday-label";
            label.innerText = thHoliday;
            contentEl.prepend(label);
          }
        } else {
          cell.classList.remove("is-holiday", "slot-holiday-label");
          cell.removeAttribute("data-holiday");
          const label = cell.querySelector(".slot-holiday-label");
          if (label) label.remove();
          if (currentWeek === ACTUAL_CURRENT_WEEK && day === todayDayIdx) {
            cell.classList.add("col-today-cell");
          } else {
            cell.classList.remove("col-today-cell");
          }
        }
        // 段考日：整欄標示段考底色樣式 (課程文字保留，可正常點擊)
        if (thExam) {
          cell.classList.add("is-exam-cell");
          cell.setAttribute("data-exam", thExam);
          const contentEl = cell.querySelector(".slot-content");
          if (contentEl && !cell.querySelector(".slot-exam-label")) {
            const label = document.createElement("div");
            label.className = "slot-exam-label";
            label.innerText = thExam;
            contentEl.prepend(label);
          }
        } else {
          cell.classList.remove("is-exam-cell");
          cell.removeAttribute("data-exam");
          const label = cell.querySelector(".slot-exam-label");
          if (label) label.remove();
        }
      });
    }

    function goToCurrentWeek() {
      const dir = ACTUAL_CURRENT_WEEK > currentWeek ? 'left' : (ACTUAL_CURRENT_WEEK < currentWeek ? 'right' : null);
      changeWeekWithAnimation(dir, ACTUAL_CURRENT_WEEK);
    }

    function handleToolbarHomeClick() {
      if (typeof goToCurrentWeek === 'function') {
        goToCurrentWeek();
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    window.handleToolbarHomeClick = handleToolbarHomeClick;

    function goToNextWeek() {
      const target = ACTUAL_CURRENT_WEEK + 1;
      if (target <= TOTAL_WEEKS) {
        const dir = target > currentWeek ? 'left' : (target < currentWeek ? 'right' : null);
        changeWeekWithAnimation(dir, target);
      }
    }

    let animTimer1 = null;
    let animTimer2 = null;
    let isWeekAnimating = false;
    function changeWeekWithAnimation(direction, targetWeek) {
      if (targetWeek < 1 || targetWeek > TOTAL_WEEKS) return;
      if (targetWeek === currentWeek && direction) return;

      const tableEl = document.querySelector(".schedule-table");
      const guideBar = document.querySelector(".date-guide-bar");

      // 日期指引列高亮閃爍提示
      if (guideBar) {
        guideBar.classList.remove("week-switch-flash");
        void guideBar.offsetWidth;
        guideBar.classList.add("week-switch-flash");
      }

      if (animTimer1) clearTimeout(animTimer1);
      if (animTimer2) clearTimeout(animTimer2);

      if (!direction || !tableEl) {
        if (tableEl) {
          tableEl.style.transition = '';
          tableEl.style.transform = '';
          tableEl.style.opacity = '';
        }
        isWeekAnimating = false;
        currentWeek = targetWeek;
        updateWeekView();
        return;
      }

      isWeekAnimating = true;

      // 第一階段：舊課表加速滑出 (110ms)
      const exitX = (direction === 'left') ? '-100%' : '100%';
      const enterX = (direction === 'left') ? '100%' : '-100%';

      tableEl.style.transition = 'transform 0.11s cubic-bezier(0.4, 0, 1, 1), opacity 0.11s ease-out';
      tableEl.style.transform = `translateX(${exitX})`;
      tableEl.style.opacity = '0.2';

      animTimer1 = setTimeout(() => {
        // 切換週次資料並重新渲染格子與指引
        currentWeek = targetWeek;
        updateWeekView();

        // 第二階段：將新課表無過渡瞬移至入場位置
        tableEl.style.transition = 'none';
        tableEl.style.transform = `translateX(${enterX})`;
        tableEl.style.opacity = '0.2';
        void tableEl.offsetWidth; // 強制重繪

        // 第三階段：超平滑彈性滑入目標位置 (210ms)
        tableEl.style.transition = 'transform 0.21s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.18s cubic-bezier(0.23, 1, 0.32, 1)';
        tableEl.style.transform = 'translateX(0)';
        tableEl.style.opacity = '1';

        animTimer2 = setTimeout(() => {
          tableEl.style.transition = '';
          tableEl.style.transform = '';
          tableEl.style.opacity = '';
          isWeekAnimating = false;
          animTimer1 = null;
          animTimer2 = null;
        }, 220);
      }, 110);
    }

    function updateWeekView() {
      weekSelectEl.value = currentWeek;
      document.getElementById("weekDateRange").innerText = `(${getWeekRange(currentWeek)})`;
      document.getElementById("prevWeekBtn").disabled = (currentWeek <= 1);
      document.getElementById("nextWeekBtn").disabled = (currentWeek >= TOTAL_WEEKS);
      const todayBtn = document.getElementById("weekTodayBtn");
      if (todayBtn) {
        todayBtn.style.display = (currentWeek !== ACTUAL_CURRENT_WEEK) ? "inline-flex" : "none";
      }
      updateGeneticsSubject();
      updateDateOrientation();
      updateCellBadges();
    }

    document.getElementById("prevWeekBtn").onclick = () => {
      if (currentWeek > 1) {
        changeWeekWithAnimation('right', currentWeek - 1);
      }
    };

    document.getElementById("nextWeekBtn").onclick = () => {
      if (currentWeek < TOTAL_WEEKS) {
        changeWeekWithAnimation('left', currentWeek + 1);
      }
    };

    weekSelectEl.onchange = (e) => {
      const selected = parseInt(e.target.value, 10);
      const dir = selected > currentWeek ? 'left' : (selected < currentWeek ? 'right' : null);
      changeWeekWithAnimation(dir, selected);
    };

    // --- 左右滑動切換週次 (即時跟手、阻尼反饋與大幅滑動動畫) ---
    (function initSwipeWeekNavigation() {
      const viewport = document.getElementById("scheduleViewport") || document.querySelector(".schedule-wrapper") || document.body;
      const tableEl = document.querySelector(".schedule-table");
      let startX = 0;
      let startY = 0;
      let currentDeltaX = 0;
      let startTime = 0;
      let isTracking = false;
      let isHorizontalGesture = false;

      function isAnyModalOpen() {
        const modalIds = ["todoModal", "settingsModal", "aiImportModal", "loginGateOverlay", "customConfirmOverlay"];
        return modalIds.some(id => {
          const el = document.getElementById(id);
          return el && el.style.display && el.style.display !== "none";
        });
      }

      function resetTablePosition() {
        if (!tableEl) return;
        tableEl.style.transition = 'transform 0.28s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.25s ease';
        tableEl.style.transform = 'translateX(0)';
        tableEl.style.opacity = '1';
        setTimeout(() => {
          if (!isTracking && !isWeekAnimating) {
            tableEl.style.transition = '';
            tableEl.style.transform = '';
            tableEl.style.opacity = '';
          }
        }, 290);
      }

      // Touch 事件 (行動裝置觸控：水平滑動切換週次，垂直滑動保持原生流暢捲動)
      viewport.addEventListener("touchstart", (e) => {
        if (isAnyModalOpen() || isWeekAnimating) return;
        if (e.touches.length !== 1) return;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        currentDeltaX = 0;
        startTime = Date.now();
        isTracking = true;
        isHorizontalGesture = false;
      }, { passive: true });

      viewport.addEventListener("touchmove", (e) => {
        if (!isTracking || !tableEl || isWeekAnimating) return;

        const curX = e.touches[0].clientX;
        const curY = e.touches[0].clientY;
        const deltaX = curX - startX;
        const deltaY = curY - startY;

        if (!isHorizontalGesture) {
          if (Math.abs(deltaX) > 12 && Math.abs(deltaX) > Math.abs(deltaY) * 1.2) {
            isHorizontalGesture = true;
          } else if (Math.abs(deltaY) > 8) {
            // 判定為垂直捲動，停止水平手勢追蹤，交給瀏覽器原生捲動處理
            isTracking = false;
            return;
          } else {
            return;
          }
        }

        if (isHorizontalGesture) {
          if (e.cancelable) e.preventDefault();
          currentDeltaX = deltaX;
          window.__justSwiped = true;

          // 計算阻尼與跟手位移
          let dampedX = deltaX * 0.72;
          if ((deltaX > 0 && currentWeek <= 1) || (deltaX < 0 && currentWeek >= TOTAL_WEEKS)) {
            dampedX = deltaX * 0.25; // 邊界阻尼感
          }

          tableEl.style.transition = 'none';
          tableEl.style.transform = `translateX(${dampedX}px)`;
          const opacityRatio = Math.max(0.4, 1 - Math.abs(deltaX) / 380);
          tableEl.style.opacity = opacityRatio.toFixed(2);
        }
      }, { passive: false });

      viewport.addEventListener("touchend", (e) => {
        if (!isTracking) return;
        isTracking = false;

        if (!isHorizontalGesture || !tableEl || isWeekAnimating) {
          resetTablePosition();
          return;
        }

        const duration = Date.now() - startTime;
        const deltaX = currentDeltaX;
        const speed = Math.abs(deltaX) / Math.max(duration, 1);

        window.__justSwiped = true;
        setTimeout(() => { window.__justSwiped = false; }, 300);

        const isFlick = speed > 0.35 && Math.abs(deltaX) > 28;
        const isDrag = Math.abs(deltaX) > 52;

        if (isFlick || isDrag) {
          if (deltaX < 0) {
            // 向左撥動：切換至下一週
            if (currentWeek < TOTAL_WEEKS) {
              changeWeekWithAnimation('left', currentWeek + 1);
            } else {
              resetTablePosition();
            }
          } else {
            // 向右撥動：切換至上一週
            if (currentWeek > 1) {
              changeWeekWithAnimation('right', currentWeek - 1);
            } else {
              resetTablePosition();
            }
          }
        } else {
          // 位移或速度不足，彈性復位
          resetTablePosition();
        }
      }, { passive: true });

      viewport.addEventListener("touchcancel", () => {
        if (isTracking) {
          isTracking = false;
          resetTablePosition();
        }
      }, { passive: true });

      // 滑鼠按住水平拖曳支援 (桌面端瀏覽體驗)
      let isMouseDown = false;
      viewport.addEventListener("mousedown", (e) => {
        if (isAnyModalOpen() || isWeekAnimating) return;
        if (e.target.closest("button, select, input, textarea, a, .user-profile-chip")) return;
        isMouseDown = true;
        startX = e.clientX;
        startY = e.clientY;
        currentDeltaX = 0;
        startTime = Date.now();
        isHorizontalGesture = false;
      });

      window.addEventListener("mousemove", (e) => {
        if (!isMouseDown || !tableEl || isWeekAnimating) return;
        const deltaX = e.clientX - startX;
        const deltaY = e.clientY - startY;

        if (!isHorizontalGesture) {
          if (Math.abs(deltaX) > 8 && Math.abs(deltaX) >= Math.abs(deltaY)) {
            isHorizontalGesture = true;
            window.__justSwiped = true;
          }
        }

        if (isHorizontalGesture) {
          currentDeltaX = deltaX;
          window.__justSwiped = true;
          let dampedX = deltaX * 0.72;
          if ((deltaX > 0 && currentWeek <= 1) || (deltaX < 0 && currentWeek >= TOTAL_WEEKS)) {
            dampedX = deltaX * 0.25;
          }
          tableEl.style.transition = 'none';
          tableEl.style.transform = `translateX(${dampedX}px)`;
          const opacityRatio = Math.max(0.4, 1 - Math.abs(deltaX) / 380);
          tableEl.style.opacity = opacityRatio.toFixed(2);
        }
      });

      window.addEventListener("mouseup", (e) => {
        if (!isMouseDown) return;
        isMouseDown = false;

        if (!isHorizontalGesture || !tableEl || isWeekAnimating) {
          resetTablePosition();
          return;
        }

        const duration = Date.now() - startTime;
        const deltaX = currentDeltaX;
        const speed = Math.abs(deltaX) / Math.max(duration, 1);

        window.__justSwiped = true;
        setTimeout(() => { window.__justSwiped = false; }, 300);

        const isFlick = speed > 0.35 && Math.abs(deltaX) > 30;
        const isDrag = Math.abs(deltaX) > 55;

        if (isFlick || isDrag) {
          if (deltaX < 0) {
            if (currentWeek < TOTAL_WEEKS) {
              changeWeekWithAnimation('left', currentWeek + 1);
            } else {
              resetTablePosition();
            }
          } else {
            if (currentWeek > 1) {
              changeWeekWithAnimation('right', currentWeek - 1);
            } else {
              resetTablePosition();
            }
          }
        } else {
          resetTablePosition();
        }
      });

      // 鍵盤左右方向鍵支援
      window.addEventListener("keydown", (e) => {
        if (isAnyModalOpen() || isWeekAnimating) return;
        if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
        if (e.key === "ArrowLeft") {
          if (currentWeek > 1) {
            changeWeekWithAnimation('right', currentWeek - 1);
          }
        } else if (e.key === "ArrowRight") {
          if (currentWeek < TOTAL_WEEKS) {
            changeWeekWithAnimation('left', currentWeek + 1);
          }
        }
      });
    })();

    // 針對手機鍵盤彈出動態追蹤與自適應 (Visual Viewport)
    (function initKeyboardAdaptiveModal() {
      let isKeyboardOpen = false;

      function updateVvh() {
        const vv = window.visualViewport;
        const vh = vv ? vv.height : window.innerHeight;
        document.documentElement.style.setProperty('--vvh', `${vh}px`);

        const isMobile = window.innerWidth <= 640;
        const keyboardTriggered = vv ? (window.innerHeight - vv.height > 120) : false;

        if (keyboardTriggered !== isKeyboardOpen) {
          isKeyboardOpen = keyboardTriggered;
          if (isKeyboardOpen) {
            document.documentElement.classList.add('keyboard-open');
          } else {
            document.documentElement.classList.remove('keyboard-open');
          }
        }

        if (isMobile) {
          document.querySelectorAll('.modal-overlay').forEach(overlay => {
            if (overlay.style.display === 'flex' || getComputedStyle(overlay).display === 'flex') {
              if (vv) {
                overlay.style.height = `${vv.height}px`;
                overlay.style.top = `${vv.offsetTop}px`;
              }
            }
          });

          // 若威寶聊天室開啟中且鍵盤彈出，自動滾動對話歷史到底部
          if (isKeyboardOpen) {
            const chatMessages = document.getElementById("weibaoChatMessages");
            if (chatMessages) {
              chatMessages.scrollTop = chatMessages.scrollHeight;
            }
          }
        }
      }

      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', updateVvh);
        window.visualViewport.addEventListener('scroll', updateVvh);
      }
      window.addEventListener('resize', updateVvh);
      window.addEventListener('orientationchange', () => setTimeout(updateVvh, 120));
      updateVvh();

      // 滑動聊天訊息清單自動收起軟體鍵盤 (Dismiss on Scroll)
      const chatMessages = document.getElementById("weibaoChatMessages");
      if (chatMessages) {
        let touchStartY = 0;
        chatMessages.addEventListener("touchstart", (e) => {
          if (e.touches && e.touches[0]) touchStartY = e.touches[0].clientY;
        }, { passive: true });
        chatMessages.addEventListener("touchmove", (e) => {
          if (e.touches && e.touches[0]) {
            const diff = Math.abs(e.touches[0].clientY - touchStartY);
            if (diff > 12) {
              const active = document.activeElement;
              if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) {
                active.blur();
              }
            }
          }
        }, { passive: true });
      }

      // 鍵盤收起時強制重設所有捲動偏移，確保整個排版絕不走位
      window.addEventListener('focusout', (e) => {
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName)) {
          setTimeout(() => {
            updateVvh();
            window.scrollTo(0, 0);
            document.body.scrollTop = 0;
            document.documentElement.scrollTop = 0;
            if (!isKeyboardOpen) {
              document.querySelectorAll('.modal-overlay').forEach(overlay => {
                overlay.style.height = '';
                overlay.style.top = '';
              });
            }
          }, 80);
        }
      });

      // 鍵盤彈出時自動確保輸入框處於可視範圍
      window.addEventListener('focusin', (e) => {
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName)) {
          setTimeout(() => {
            updateVvh();
            if (e.target.id === 'aiRawMessageInput') {
              const msgs = document.getElementById("weibaoChatMessages");
              if (msgs) msgs.scrollTop = msgs.scrollHeight;
            } else if (e.target.scrollIntoViewIfNeeded) {
              e.target.scrollIntoViewIfNeeded();
            } else if (e.target.scrollIntoView) {
              e.target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            }
          }, 120);
        }
      });
    })();

    function getFullKey(slotKey) {
      return `w${currentWeek}_${slotKey}`;
    }

    // 判斷事項類型 (支援物件、明確標籤與中英文關鍵字)
    function getItemCategory(target) {
      if (!target) return 'other';
      let txt = '';
      if (typeof target === 'object') {
        if (target.category) return target.category;
        if (target.type) return target.type;
        txt = target.text || '';
      } else {
        txt = String(target);
      }
      if (!txt) return 'other';

      if (/^(\[考試\]|【考試】|\[考\]|【考】)/i.test(txt)) return 'exam';
      if (/^(\[作業\]|【作業】|\[作\]|【作】)/i.test(txt)) return 'homework';
      if (/^(\[帶東西\]|【帶東西】|\[帶\]|【帶】)/i.test(txt)) return 'bring';
      if (/^(\[事項\]|【事項】|\[待辦\]|【待辦】|\[事\]|【事】)/i.test(txt)) return 'other';

      const lower = txt.toLowerCase();
      if (
        txt.includes('考') || txt.includes('測驗') || txt.includes('小考') || txt.includes('段考') || txt.includes('模考') || txt.includes('聽寫') || txt.includes('默寫') ||
        lower.includes('test') || lower.includes('exam') || lower.includes('quiz')
      ) return 'exam';
      if (
        txt.includes('作業') || txt.includes('報告') || txt.includes('功課') || txt.includes('習作') || txt.includes('學習單') || txt.includes('練習') || txt.includes('卷') || txt.includes('講義') ||
        lower.includes('hw') || lower.includes('homework') || lower.includes('report') || lower.includes('assignment')
      ) return 'homework';
      if (
        txt.includes('帶') || txt.includes('準備') || txt.includes('講義') || txt.includes('器材') || txt.includes('用具') || txt.includes('課本') || txt.includes('球拍') || txt.includes('泳衣') ||
        lower.includes('bring') || lower.includes('prepare') || lower.includes('take')
      ) return 'bring';
      return 'other';
    }

    // 乾淨的類別專屬 SVG 圖示 (無表情符號，簡約專業)
    const CATEGORY_ICONS = {
      exam: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:block;"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><line x1="10" y1="9" x2="8" y2="9"></line></svg>',
      homework: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:block;"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>',
      bring: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:block;"><rect x="2" y="7" width="20" height="14" rx="2" ry="2"></rect><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"></path></svg>',
      other: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:block;"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>'
    };

    // 繁體中文數字轉阿拉伯數字
    function convertChineseNum(str) {
      const chMap = { '一': '1', '二': '2', '三': '3', '四': '4', '五': '5', '六': '6', '七': '7', '八': '8', '九': '9', '十': '10' };
      return str.replace(/[一二三四五六七八九十]/g, m => chMap[m] || m);
    }

    // 正規化事項文字以利判斷重複 (忽略標籤、課次寫法差異、空格與標點)
    function normalizeTaskText(str) {
      if (!str || typeof str !== 'string') return "";
      let s = str.trim().toLowerCase();
      s = s.replace(/^\[[^\]]+\]\s*/g, '');
      s = s.replace(/^【[^】]+】\s*/g, '');
      s = s.replace(/^(考試|小考|測驗|段考|作業|習作|報告|帶東西|帶來|記得帶|事項|待辦)[:：\s]*/g, '');
      s = s.replace(/^考[:：\s]*/g, '');

      // 中文課次轉換：第三課 / 第3課 / Unit 3 / U3 -> l3
      s = s.replace(/第([一二三四五六七八九十\d]+)[課單元章節]/g, (match, p1) => `l${convertChineseNum(p1)}`);
      s = s.replace(/unit\s*(\d+)/g, 'l$1');
      s = s.replace(/u(\d+)/g, 'l$1');
      s = s.replace(/lesson\s*(\d+)/g, 'l$1');

      // 移除所有標點與空白
      s = s.replace(/[\s\-_,:：；;。，、!！?？~～()（）]/g, '');
      return s;
    }

    // 判斷兩事項是否重複 (包含全等、課次等價與主幹字串涵蓋)
    function isTaskDuplicate(newText, existingList) {
      if (!newText || !Array.isArray(existingList) || existingList.length === 0) {
        return { isDuplicate: false };
      }
      const normNew = normalizeTaskText(newText);
      if (!normNew) return { isDuplicate: false };

      for (const item of existingList) {
        const existText = item.text || "";
        const normExist = normalizeTaskText(existText);
        if (!normExist) continue;

        if (normNew === normExist) {
          return { isDuplicate: true, matchedItem: item };
        }

        if (normNew.length >= 3 && normExist.length >= 3) {
          if (normNew.includes(normExist) || normExist.includes(normNew)) {
            const minLen = Math.min(normNew.length, normExist.length);
            const maxLen = Math.max(normNew.length, normExist.length);
            if (minLen / maxLen >= 0.6) {
              return { isDuplicate: true, matchedItem: item };
            }
          }
        }
      }
      return { isDuplicate: false };
    }

    // 清理重複的類別文字前綴 (徹底清除 [考]、[考試] 等，讓標籤與內文不再重複)
    function cleanTaskText(text, cat) {
      if (!text) return "";
      let cleaned = text.trim();
      cleaned = cleaned.replace(/^(\[考\]|【考】|\[考試\]|【考試】|考試[:：\s]*)/i, '');
      cleaned = cleaned.replace(/^(\[作\]|【作】|\[作業\]|【作業】|作業[:：\s]*)/i, '');
      cleaned = cleaned.replace(/^(\[帶\]|【帶】|\[帶東西\]|【帶東西】|帶東西[:：\s]*|帶來[:：\s]*)/i, '');
      cleaned = cleaned.replace(/^(\[事\]|【事】|\[事項\]|【事項】|\[待辦\]|【待辦】|待辦[:：\s]*|事項[:：\s]*)/i, '');
      cleaned = cleaned.trim();
      if (cat === 'exam') {
        cleaned = cleaned.replace(/^考[:：\s]*/i, '');
      } else if (cat === 'homework') {
        cleaned = cleaned.replace(/^作業[:：\s]*/i, '');
      } else if (cat === 'bring') {
        cleaned = cleaned.replace(/^(帶東西|帶來|記得帶來|記得帶|帶)[:：\s]*/i, '');
      }
      return cleaned.trim() || text;
    }

    function renderCellBadgeDom(cell, list) {
      const oldContainer = cell.querySelector(".badge-container");
      if (oldContainer) oldContainer.remove();

      if (list.length > 0) {
        cell.classList.add("has-items");
        const container = document.createElement("div");
        container.className = "badge-container";

        const hasExam = list.some(i => !i.done && getItemCategory(i) === 'exam');
        const hasHw = list.some(i => !i.done && getItemCategory(i) === 'homework');
        const hasBring = list.some(i => !i.done && getItemCategory(i) === 'bring');

        if (hasExam) {
          const b = document.createElement("div");
          b.className = "item-badge badge-exam";
          b.innerText = "考";
          container.appendChild(b);
        }
        if (hasHw) {
          const b = document.createElement("div");
          b.className = "item-badge badge-homework";
          b.innerText = "作";
          container.appendChild(b);
        }
        if (hasBring) {
          const b = document.createElement("div");
          b.className = "item-badge badge-bring";
          b.innerText = "帶";
          container.appendChild(b);
        }

        const totalBadge = document.createElement("div");
        totalBadge.className = "item-badge";
        totalBadge.innerText = list.length;
        container.appendChild(totalBadge);

        cell.appendChild(container);
      } else {
        cell.classList.remove("has-items");
      }
    }

    function updateSingleCellBadge(slotKey) {
      if (!slotKey) return;
      const cell = document.querySelector(`.slot-cell[data-slot="${slotKey}"]`);
      if (!cell) return;
      const fullKey = getFullKey(slotKey);
      const list = todosData[fullKey] || [];
      renderCellBadgeDom(cell, list);
    }

    function updateCellBadges() {
      document.querySelectorAll(".slot-cell").forEach(cell => {
        const slot = cell.getAttribute("data-slot");
        const fullKey = getFullKey(slot);
        const list = todosData[fullKey] || [];
        renderCellBadgeDom(cell, list);
      });
    }

    let undoToastTimer = null;
    function showUndoToast(msg, onUndo) {
      let container = document.getElementById("undoToastContainer");
      if (!container) {
        container = document.createElement("div");
        container.id = "undoToastContainer";
        document.body.appendChild(container);
      }
      container.innerHTML = "";

      const toast = document.createElement("div");
      toast.className = "undo-toast";

      const textSpan = document.createElement("span");
      textSpan.innerText = msg;
      toast.appendChild(textSpan);

      if (typeof onUndo === "function") {
        const undoBtn = document.createElement("button");
        undoBtn.type = "button";
        undoBtn.className = "undo-toast-btn";
        undoBtn.innerText = "復原";
        undoBtn.onclick = (e) => {
          e.stopPropagation();
          if (undoToastTimer) clearTimeout(undoToastTimer);
          toast.remove();
          onUndo();
        };
        toast.appendChild(undoBtn);
      }

      container.appendChild(toast);

      if (undoToastTimer) clearTimeout(undoToastTimer);
      undoToastTimer = setTimeout(() => {
        toast.style.transition = "opacity 0.2s ease, transform 0.2s ease";
        toast.style.opacity = "0";
        toast.style.transform = "translateY(8px)";
        setTimeout(() => toast.remove(), 200);
      }, 4500);
    }

    function startEditingItem(li, item, left, right) {
      if (li.classList.contains("is-editing")) return;
      li.classList.add("is-editing");

      left.style.display = "none";
      right.style.display = "none";

      const editWrapper = document.createElement("div");
      editWrapper.className = "todo-edit-wrapper";

      let selectedCat = getItemCategory(item);
      const pureText = cleanTaskText(item.text, selectedCat);

      // 1. 類別選擇列
      const catRow = document.createElement("div");
      catRow.className = "todo-edit-cat-row";

      const catLabel = document.createElement("span");
      catLabel.className = "todo-edit-cat-label";
      catLabel.innerText = "類別：";
      catRow.appendChild(catLabel);

      const categories = [
        { key: 'exam', label: '考試', cls: 'cat-exam', icon: CATEGORY_ICONS.exam },
        { key: 'homework', label: '作業', cls: 'cat-homework', icon: CATEGORY_ICONS.homework },
        { key: 'bring', label: '帶東西', cls: 'cat-bring', icon: CATEGORY_ICONS.bring },
        { key: 'other', label: '事項', cls: 'cat-other', icon: CATEGORY_ICONS.other }
      ];

      const chipEls = [];
      categories.forEach(c => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = `todo-cat-chip ${c.cls}` + (selectedCat === c.key ? " active" : "");
        chip.innerHTML = `${c.icon}<span>${c.label}</span>`;
        chip.onclick = (e) => {
          e.stopPropagation();
          selectedCat = c.key;
          chipEls.forEach(el => el.classList.remove("active"));
          chip.classList.add("active");
          input.focus();
        };
        chipEls.push(chip);
        catRow.appendChild(chip);
      });

      // 2. 文字輸入與按鈕列
      const inputRow = document.createElement("div");
      inputRow.className = "todo-edit-input-row";

      const input = document.createElement("input");
      input.type = "text";
      input.className = "todo-edit-input";
      input.value = pureText;

      const btnGroup = document.createElement("div");
      btnGroup.className = "todo-edit-btns";

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "add-btn todo-edit-save-btn";
      saveBtn.innerText = "儲存";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "sec-btn todo-edit-cancel-btn";
      cancelBtn.innerText = "取消";

      btnGroup.appendChild(saveBtn);
      btnGroup.appendChild(cancelBtn);

      inputRow.appendChild(input);
      inputRow.appendChild(btnGroup);

      editWrapper.appendChild(catRow);
      editWrapper.appendChild(inputRow);

      const closeEdit = () => {
        editWrapper.remove();
        left.style.display = "flex";
        right.style.display = "flex";
        li.classList.remove("is-editing");
      };

      const doSave = () => {
        const val = input.value.trim();
        if (!val) {
          input.focus();
          return;
        }
        const prefixes = {
          exam: '[考試] ',
          homework: '[作業] ',
          bring: '[帶東西] ',
          other: '[事項] '
        };
        const cleanedVal = cleanTaskText(val, selectedCat);
        item.category = selectedCat;
        item.text = (prefixes[selectedCat] || '') + cleanedVal;
        saveTodos();
        closeEdit();
        renderTodoList();
        updateSingleCellBadge(currentSlotKey);
      };

      saveBtn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        doSave();
      });
      saveBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        doSave();
      };

      cancelBtn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeEdit();
      });
      cancelBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeEdit();
      };

      input.onkeydown = (e) => {
        if (e.key === "Enter" && !e.isComposing) {
          e.preventDefault();
          doSave();
        } else if (e.key === "Escape") {
          e.preventDefault();
          closeEdit();
        }
      };

      li.appendChild(editWrapper);

      setTimeout(() => {
        input.focus();
        input.select();
      }, 40);
    }

    function renderTodoList() {
      const listEl = document.getElementById("todoList");
      if (!listEl) return;
      if (listEl.querySelector(".is-editing")) return;
      listEl.innerHTML = "";
      const fullKey = getFullKey(currentSlotKey);
      const items = todosData[fullKey] || [];

      if (items.length === 0) {
        listEl.innerHTML = '<li class="empty-msg">本週此堂課尚無事項</li>';
        return;
      }

      items.forEach((item) => {
        const li = document.createElement("li");
        li.className = "todo-item" + (item.done ? " done" : "");

        const left = document.createElement("div");
        left.className = "todo-item-left";

        const chk = document.createElement("input");
        chk.type = "checkbox";
        chk.className = "todo-checkbox";
        chk.checked = !!item.done;
        chk.onchange = () => {
          if (!isUserLoggedIn()) {
            chk.checked = !chk.checked;
            showLoginGate("請先登入後再標記事項狀態。");
            return;
          }
          item.done = chk.checked;
          saveTodos();
          li.classList.toggle("done", item.done);
          updateSingleCellBadge(currentSlotKey);
        };

        const cat = getItemCategory(item);
        const displayText = cleanTaskText(item.text, cat);
        let catBadge = document.createElement("span");
        catBadge.className = "type-badge " + (cat === 'exam' ? 'tag-exam' : cat === 'homework' ? 'tag-homework' : cat === 'bring' ? 'tag-bring' : 'tag-report');
        catBadge.style.display = "inline-flex";
        catBadge.style.alignItems = "center";
        catBadge.style.gap = "4px";
        catBadge.style.cursor = "pointer";
        catBadge.title = "點擊可切換類別 (考試/作業/帶東西/事項)";
        const iconSvg = CATEGORY_ICONS[cat] || CATEGORY_ICONS.other;
        const label = cat === 'exam' ? '考試' : cat === 'homework' ? '作業' : cat === 'bring' ? '帶東西' : '事項';
        catBadge.innerHTML = `${iconSvg}<span>${label}</span>`;

        // 點擊類別標籤直接循環切換類別
        catBadge.onclick = (e) => {
          e.stopPropagation();
          if (!isUserLoggedIn()) {
            showLoginGate("請先登入後再修改類別。");
            return;
          }
          const cats = ['exam', 'homework', 'bring', 'other'];
          const curCat = getItemCategory(item);
          const nextIdx = (cats.indexOf(curCat) + 1) % cats.length;
          const newCat = cats[nextIdx];
          const pure = cleanTaskText(item.text, curCat);
          const prefixes = { exam: '[考試] ', homework: '[作業] ', bring: '[帶東西] ', other: '[事項] ' };
          item.category = newCat;
          item.text = (prefixes[newCat] || '') + pure;
          saveTodos();
          renderTodoList();
          updateSingleCellBadge(currentSlotKey);
        };

        const txt = document.createElement("span");
        txt.className = "todo-item-text";
        txt.innerText = displayText;
        txt.title = "點擊可編輯內容與類別";
        txt.style.cursor = "pointer";
        txt.onclick = () => {
          if (!isUserLoggedIn()) {
            showLoginGate("請先登入後再編輯事項。");
            return;
          }
          startEditingItem(li, item, left, right);
        };

        left.appendChild(chk);
        left.appendChild(catBadge);
        left.appendChild(txt);

        const right = document.createElement("div");
        right.className = "todo-item-right";

        const author = item.author || null;
        // 座號只顯示一次：姓名中若已含「NN號 」前綴則先去除，避免與座位前綴重複
        const pureName = author ? stripSeatPrefix(author.displayName || author.name) : '';
        const seatStr = (author && author.seatNumber) ? `(${author.seatNumber}號) ` : '';
        const authorName = author ? (seatStr + (pureName || "班級成員")) : "系統";
        const authorBadge = document.createElement("div");
        authorBadge.className = "todo-author-badge";
        authorBadge.title = `發布者: ${authorName}`;

        if (author && author.pictureUrl) {
          const img = document.createElement("img");
          img.src = author.pictureUrl;
          img.className = "todo-author-avatar";
          img.alt = authorName;
          const fallback = document.createElement("span");
          fallback.className = "todo-author-avatar-fallback";
          fallback.style.display = "none";
          fallback.innerHTML = DEFAULT_USER_SVG;
          img.onerror = () => { img.style.display = "none"; fallback.style.display = "inline-flex"; };
          authorBadge.appendChild(img);
          authorBadge.appendChild(fallback);
        } else {
          const fallback = document.createElement("span");
          fallback.className = "todo-author-avatar-fallback";
          fallback.innerHTML = DEFAULT_USER_SVG;
          authorBadge.appendChild(fallback);
        }

        const nameSpan = document.createElement("span");
        nameSpan.className = "todo-author-name";
        nameSpan.innerText = authorName;
        authorBadge.appendChild(nameSpan);

        const delBtn = document.createElement("button");
        delBtn.className = "delete-btn";
        delBtn.innerText = "刪除";
        delBtn.onclick = async (e) => {
          e.stopPropagation();
          if (!isUserLoggedIn()) {
            showLoginGate("請先登入後再刪除事項。");
            return;
          }

          const ok = await customConfirm(`確認要刪除事項「${displayText || item.text}」嗎？`, "刪除事項確認");
          if (!ok) return;

          const itemIdx = items.indexOf(item);
          if (itemIdx !== -1) {
            items.splice(itemIdx, 1);
          }
          if (items.length === 0) delete todosData[fullKey];
          saveTodos();
          updateSingleCellBadge(currentSlotKey);

          li.remove();
          if (items.length === 0) {
            listEl.innerHTML = '<li class="empty-msg">本週此堂課尚無事項</li>';
          }

          // 刪除事項即收回該筆貢獻分數
          const revokedPts = contribPointsFor(item.category);
          revokeContribScores([item]).then(removedCount => {
            if (removedCount > 0) {
              showActionDone(`已刪除事項，貢獻分數 -${revokedPts}`, {
                label: "回收分數",
                icon: '<polyline points="20 6 9 17 4 12"/><line x1="4" y1="4" x2="20" y2="20"/>'
              });
            }
          });

          showUndoToast(`已刪除「${displayText || item.text}」`, () => {
            if (!todosData[fullKey]) todosData[fullKey] = [];
            todosData[fullKey].splice(itemIdx, 0, item);
            // 復原後分數會在下次存檔時自動補回
            saveTodos();
            renderTodoList();
            updateSingleCellBadge(currentSlotKey);
          });
        };

        const editBtn = document.createElement("button");
        editBtn.className = "edit-btn";
        editBtn.innerText = "編輯";
        editBtn.onclick = () => {
          if (!isUserLoggedIn()) {
            showLoginGate("請先登入後再編輯事項。");
            return;
          }
          startEditingItem(li, item, left, right);
        };

        right.appendChild(authorBadge);
        right.appendChild(editBtn);
        right.appendChild(delBtn);

        li.appendChild(left);
        li.appendChild(right);
        listEl.appendChild(li);
      });
    }

    // 開啟事項彈窗
    function openModal(slotKey, subjectName, dayIdx, periodIdx) {
      currentSlotKey = slotKey;

      // 計算此格的精確年月日
      const slotDate = new Date(SEMESTER_START.getTime() + (currentWeek - 1) * 7 * 86400000 + (dayIdx - 1) * 86400000);
      const pad = n => String(n).padStart(2, '0');
      const yyyy = slotDate.getFullYear();
      const mm = pad(slotDate.getMonth() + 1);
      const dd = pad(slotDate.getDate());

      const now = new Date();
      const todayZero = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const slotZero = new Date(yyyy, slotDate.getMonth(), slotDate.getDate());
      const diffDays = Math.round((slotZero - todayZero) / 86400000);

      const titleEl = document.getElementById("modalSlotTitle");
      titleEl.innerText = periodIdx === 9 ? `${dayNames[dayIdx]} 其他事項` : `${dayNames[dayIdx]} ${periodNames[periodIdx] || `第${periodIdx}節`}`;

      const relTag = document.getElementById("modalRelativeTag");
      const warnBar = document.getElementById("modalWarningBar");

      if (diffDays === 0) {
        relTag.className = "modal-date-tag tag-is-current-week";
        relTag.innerText = "今天";
        warnBar.style.display = "none";
      } else if (diffDays === 1) {
        relTag.className = "modal-date-tag tag-is-next-week";
        relTag.innerText = "明天 (今日15:00推播)";
        warnBar.style.display = "none";
      } else if (currentWeek === ACTUAL_CURRENT_WEEK) {
        relTag.className = "modal-date-tag tag-is-current-week";
        relTag.innerText = "本週";
        warnBar.style.display = "none";
      } else if (currentWeek === ACTUAL_CURRENT_WEEK + 1) {
        relTag.className = "modal-date-tag tag-is-next-week";
        relTag.innerText = "下週事項";
        warnBar.style.display = "block";
        warnBar.innerText = `注意：此為「下週」第 ${currentWeek} 週 (${mm}/${dd}) 的事項，非本週。`;
      } else if (currentWeek < ACTUAL_CURRENT_WEEK) {
        relTag.className = "modal-date-tag tag-is-other-week";
        relTag.innerText = "歷史週次";
        warnBar.style.display = "block";
        warnBar.innerText = `注意：此為已過去之「第 ${currentWeek} 週 (${mm}/${dd})」課表。`;
      } else {
        relTag.className = "modal-date-tag tag-is-other-week";
        relTag.innerText = `未來第 ${currentWeek} 週`;
        warnBar.style.display = "block";
        warnBar.innerText = `注意：此為未來「第 ${currentWeek} 週 (${mm}/${dd})」之預先排程。`;
      }

      document.getElementById("modalSlotSubject").innerText = periodIdx === 9 ? "非課堂事項 / 當日其他待辦" : (subjectName || "(無排定課程)");
      document.getElementById("modalExactDateStr").innerText = `${yyyy}年${mm}月${dd}日 (${dayNames[dayIdx]}) ｜ 第 ${currentWeek} 週`;

      document.getElementById("todoInput").value = "";
      const todoInput = document.getElementById("todoInput");
      if (!isUserLoggedIn()) {
        todoInput.placeholder = "請先登入後方可新增事項...";
      } else {
        todoInput.placeholder = "輸入事項名稱...";
      }
      renderTodoList();

      // 觸發往上跳動畫
      const modalEl = document.getElementById("todoModal");
      const contentEl = document.getElementById("todoModalContent");
      modalEl.classList.remove("is-closing");
      contentEl.classList.remove("is-closing");
      contentEl.style.animation = 'none';
      contentEl.offsetHeight; // trigger reflow
      contentEl.style.animation = '';

      modalEl.style.display = "flex";
      // 僅在桌機滑鼠環境才自動 focus 輸入框，手機觸控環境絕不主動彈出鍵盤破壞版面
      if (isUserLoggedIn() && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
        setTimeout(() => document.getElementById("todoInput").focus(), 80);
      }
    }

    function closeModal() {
      const modalEl = document.getElementById("todoModal");
      const contentEl = document.getElementById("todoModalContent");
      modalEl.classList.add("is-closing");
      contentEl.classList.add("is-closing");
      if (document.activeElement && document.activeElement.blur) {
        document.activeElement.blur();
      }
      setTimeout(() => {
        modalEl.style.display = "none";
        modalEl.style.height = '';
        modalEl.style.top = '';
        modalEl.classList.remove("is-closing");
        contentEl.classList.remove("is-closing");
        currentSlotKey = null;
      }, 180);
    }

    document.querySelectorAll(".slot-cell").forEach(cell => {
      cell.addEventListener("click", () => {
        if (window.__justSwiped) return;
        const slot = cell.getAttribute("data-slot");
        const [periodStr, dayStr] = slot.split("-");
        const periodIdx = parseInt(periodStr, 10);
        const dayIdx = parseInt(dayStr, 10);
        const contentEl = cell.querySelector(".slot-content");
        const subjectName = contentEl ? contentEl.innerText.replace(/\n/g, "") : "";

        // 國定假日：與週末同樣視為無排定課程，不開放查閱事項
        const holidayName = cell.getAttribute("data-holiday");
        if (holidayName) {
          showUndoToast(`此日為${holidayName}（國定假日），未排定課程。`);
          return;
        }

        const fullKey = getFullKey(slot);
        if (!isUserLoggedIn()) {
          showLoginGate("請先登入後方可檢視與管理課堂事項。");
          return;
        }

        openModal(slot, subjectName, dayIdx, periodIdx);
      });
    });

    document.getElementById("closeModalBtn").onclick = closeModal;
    document.getElementById("todoModal").onclick = (e) => {
      if (e.target.id === "todoModal") closeModal();
    };

    function insertTag(tagText) {
      if (!isUserLoggedIn()) {
        showLoginGate("請先登入後再新增事項。");
        return;
      }
      const input = document.getElementById("todoInput");
      let cur = input.value.trim();
      // 清除已有的標籤前綴，替換為新標籤
      cur = cur.replace(/^(考試|作業|帶東西|報告|事項)[:：\s]*/g, '');
      cur = cur.replace(/^\[(考試|作業|帶東西|報告|事項)\]\s*/g, '');
      input.value = tagText + cur;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
    window.insertTag = insertTag;

    async function handleAddTodo() {
      if (!isUserLoggedIn()) {
        showLoginGate("請先登入後再新增事項。");
        return;
      }
      const input = document.getElementById("todoInput");
      const val = input.value.trim();
      if (!val) {
        input.focus();
        return;
      }
      if (!currentSlotKey) return;

      const fullKey = getFullKey(currentSlotKey);
      if (!todosData[fullKey]) {
        todosData[fullKey] = [];
      }
      const seatNum = getSeatNumber();
      // 姓名只存純姓名，座號另外放在 seatNumber 欄位 (顯示時才組「(座號) 姓名」)
      const rawName = stripSeatPrefix(currentUser.displayName || currentUser.name) || "班級成員";
      const authorName = seatNum ? `${seatNum}號 ${rawName}` : rawName;
      const authorObj = {
        name: rawName,
        pictureUrl: currentUser.pictureUrl || "",
        userId: currentUser.userId || "",
        seatNumber: seatNum || null
      };
      const itemCat = getItemCategory(val);
      const newItem = {
        text: val,
        category: itemCat,
        done: false,
        author: authorObj,
        createdAt: new Date().toISOString()
      };
      todosData[fullKey].push(newItem);
      saveTodos();
      input.value = "";
      renderTodoList();
      updateSingleCellBadge(currentSlotKey);
      updateCellBadges();
      showUndoToast(`已新增：「${cleanTaskText(val, itemCat) || val}」`);
      // 貢獻分數增加動畫（依事項類別給分；無 userId 時後端不計分，故不顯示）
      if (String(authorObj.userId || "").trim()) {
        try {
          showContribBurst(contribPointsFor(itemCat), { name: authorName });
        } catch (e) {
          // 動畫失敗不影響主要流程
        }
      }
      if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
        input.focus();
      }
    }

    // 快捷標籤與新增按鈕事件綁定（使用捕獲階段確保未登入時必定彈出引導）
    document.querySelectorAll(".quick-tag-btn").forEach(btn => {
      btn.addEventListener("click", (e) => {
        if (!isUserLoggedIn()) {
          e.preventDefault();
          e.stopPropagation();
          showLoginGate("請先登入後再新增事項。");
        }
      }, true);
    });

    const addTodoBtnEl = document.getElementById("addTodoBtn");
    if (addTodoBtnEl) {
      addTodoBtnEl.onclick = handleAddTodo;
      addTodoBtnEl.addEventListener("click", (e) => {
        if (!isUserLoggedIn()) {
          e.preventDefault();
          e.stopPropagation();
          showLoginGate("請先登入後再新增事項。");
        }
      }, true);
    }

    const todoInputEl = document.getElementById("todoInput");
    if (todoInputEl) {
      todoInputEl.onkeydown = (e) => {
        if (e.key === "Enter") handleAddTodo();
      };
      todoInputEl.addEventListener("focus", (e) => {
        if (!isUserLoggedIn()) {
          todoInputEl.blur();
          showLoginGate("請先登入後再新增事項。");
        }
      }, true);
      todoInputEl.addEventListener("click", (e) => {
        if (!isUserLoggedIn()) {
          todoInputEl.blur();
          showLoginGate("請先登入後再新增事項。");
        }
      }, true);
    }

    // --- 設定與個人座號彈窗 ---
    function updateProfileSettingsTabUI() {
      const nameEl = document.getElementById("settingsProfileName");
      const roleBadge = document.getElementById("settingsProfileRoleBadge");
      const seatDisplay = document.getElementById("settingsProfileSeatDisplay");
      const seatInput = document.getElementById("settingsSeatInput");
      const avatarImg = document.getElementById("settingsProfileAvatarImg");
      const avatarFallback = document.getElementById("settingsProfileAvatarFallback");

      const seatNum = getSeatNumber();
      const currentName = (currentUser && (currentUser.displayName || currentUser.name))
        ? stripSeatPrefix(currentUser.displayName || currentUser.name)
        : "使用者";

      if (nameEl) nameEl.innerText = currentName;
      if (roleBadge) {
        roleBadge.innerText = isCurrentUserAdmin() ? "管理員" : "已登入";
      }
      if (seatDisplay) {
        seatDisplay.innerText = seatNum ? `目前座號：${seatNum} 號` : "目前座號：尚未設定";
      }
      if (seatInput) {
        seatInput.value = seatNum || "";
      }
      if (avatarImg && avatarFallback) {
        if (currentUser && currentUser.pictureUrl) {
          avatarImg.src = currentUser.pictureUrl;
          avatarImg.style.display = "block";
          avatarFallback.style.display = "none";
        } else {
          avatarImg.style.display = "none";
          avatarFallback.style.display = "flex";
        }
      }
    }
    window.updateProfileSettingsTabUI = updateProfileSettingsTabUI;

    async function handleSaveSeatFromSettings(event) {
      if (event) event.preventDefault();
      const input = document.getElementById("settingsSeatInput");
      const feedback = document.getElementById("settingsSeatSaveFeedback");
      if (!input) return;

      const val = parseInt(input.value, 10);
      if (isNaN(val) || val < 1 || val > 99) {
        await customAlert("請輸入 1 到 99 之間的有效座號", "格式錯誤");
        return;
      }

      saveSeatNumber(val);
      syncSeatNumberToDb(val);
      updateUserUI();
      updateProfileSettingsTabUI();

      if (feedback) {
        feedback.style.display = "inline";
        setTimeout(() => {
          if (feedback) feedback.style.display = "none";
        }, 2200);
      }
    }
    window.handleSaveSeatFromSettings = handleSaveSeatFromSettings;

    async function handleLogoutFromSettings() {
      closeSettingsModal();
      await doLogoutAction();
    }
    window.handleLogoutFromSettings = handleLogoutFromSettings;

    async function openSettingsModal() {
      if (!isUserLoggedIn()) {
        showLoginGate("進入設定請先使用 LINE 帳號登入。");
        return;
      }

      const modalEl = document.getElementById("settingsModal");
      const contentEl = document.getElementById("settingsModalContent");
      if (!modalEl || !contentEl) return;

      modalEl.classList.remove("is-closing");
      contentEl.classList.remove("is-closing");
      contentEl.style.animation = 'none';
      contentEl.offsetHeight; // trigger reflow
      contentEl.style.animation = '';

      modalEl.style.display = "flex";

      // 載入個人資訊與座號
      updateProfileSettingsTabUI();

      const isAdmin = isCurrentUserAdmin();
      const statusSummary = document.getElementById("statusSummary");
      const tabBtnLine = document.getElementById("tabBtnLineSettings");
      const tabBtnSeat = document.getElementById("tabBtnSeatReminders");

      if (isAdmin) {
        if (statusSummary) statusSummary.innerText = "管理員專屬設定面板";
        if (tabBtnLine) tabBtnLine.style.display = "inline-flex";
        if (tabBtnSeat) tabBtnSeat.style.display = "inline-flex";

        try {
          const res = await fetch('/api/settings', { headers: getAdminHeaders() });
          if (res.status === 403) {
            handleAdminAuthBlocked("管理員登入已失效，請重新登入後再進入設定。");
            return;
          }
          const json = await res.json();
          if (json.success && json.data) {
            document.getElementById("inputRemindTime").value = json.data.remind_time || "15:00";
            document.getElementById("inputIsActive").value = json.data.is_active || "1";

            const weatherEnabledEl = document.getElementById("inputWeatherEnabled");
            if (weatherEnabledEl) {
              weatherEnabledEl.value = (json.data.weather_enabled !== '0' && json.data.weather_enabled !== 0) ? "1" : "0";
            }
            const weatherLocationEl = document.getElementById("inputWeatherLocation");
            if (weatherLocationEl) {
              weatherLocationEl.value = json.data.weather_location || "臺北市";
            }

            // 副機器人設定
            const secBotEnabledEl = document.getElementById("inputSecondaryBotEnabled");
            if (secBotEnabledEl) {
              secBotEnabledEl.value = json.data.secondary_bot_enabled === "1" ? "1" : "0";
            }
            const secBotTargetEl = document.getElementById("inputSecondaryBotTarget");
            if (secBotTargetEl) {
              secBotTargetEl.value = json.data.secondary_bot_target || "";
            }
            const secBotUrlEl = document.getElementById("inputSecondaryBotUrl");
            if (secBotUrlEl) {
              secBotUrlEl.value = json.data.secondary_bot_url || "http://127.0.0.1:8989";
            }
            checkSecondaryBotStatusUI();
            loadSecondaryBotGroupsList(json.data.secondary_bot_target || "");

            const currentGrp = json.data.line_group_id || "";
            loadGroupsList(currentGrp);
          }
        } catch (e) { }
        loadPreview();
        loadUserList();
        loadSeatRemindersList();
        fetchAndRenderLineQuota();

        // 顯示管理員綁定狀態
        const bindStatus = document.getElementById("adminBindStatus");
        if (bindStatus) {
          bindStatus.innerHTML = currentUser && /^U/i.test(String(currentUser.userId || ""))
            ? `<br>目前 LINE User ID: <code>${escapeHtml(currentUser.userId)}</code>`
            : "";
        }
      } else {
        if (statusSummary) statusSummary.innerText = "個人帳號與班級座號設定";
        if (tabBtnLine) tabBtnLine.style.display = "none";
        if (tabBtnSeat) tabBtnSeat.style.display = "none";
      }

      // 預設切換至「個人與座號」分頁
      switchSettingsTab('profile');
    }

    async function bindCurrentAdmin() {
      const inputEl = document.getElementById("inputAdminBindUserId");
      const userId = (inputEl ? inputEl.value : "").trim();
      if (!userId || !/^U[0-9a-fA-F-]{4,}$/.test(userId)) {
        await customAlert("請貼上有效的 LINE User ID（以 U 開頭）。", "提示");
        return;
      }
      try {
        const res = await fetch('/api/auth/claim-admin', {
          method: 'POST',
          headers: getAdminHeaders(),
          body: JSON.stringify({ targetUserId: userId })
        });
        const json = await res.json();
        if (json.success) {
          await customAlert(
            json.alreadyAdmin ? "該帳號已是管理員。" : "已將該 LINE 帳號設為管理員。該帳號重新以 LINE 登入後即可取得管理權限。",
            "綁定成功"
          );
        } else {
          await customAlert("綁定失敗: " + (json.error || "未知錯誤"), "綁定失敗");
        }
      } catch (e) {
        await customAlert("伺服器連線失敗。", "連線錯誤");
      }
    }
    window.bindCurrentAdmin = bindCurrentAdmin;

    let loadedUsers = [];
    function handleAdminAuthBlocked(message) {
      setIsAdmin(false);
      closeSettingsModal();
      customAlert(message || "管理員登入已失效，請重新登入。", "權限已失效").then(() => {
        showLoginGate("請重新使用 LINE 帳號登入。");
      });
    }

    async function loadUserList() {
      const container = document.getElementById("userListContainer");
      const countEl = document.getElementById("userListCount");
      if (!container) return;
      try {
        const res = await fetch('/api/users', { headers: getAdminHeaders() });
        const json = await res.json();
        if (json.success && Array.isArray(json.data)) {
          loadedUsers = json.data;
          if (countEl) countEl.innerText = `(${loadedUsers.length})`;
          if (loadedUsers.length === 0) {
            container.innerHTML = '<div style="font-size:12px; color:#94a3b8; padding:10px; text-align:center;">尚無使用者（LINE 登入後自動記錄）</div>';
            return;
          }
          container.innerHTML = "";
          loadedUsers.forEach(u => {
            const row = document.createElement("div");
            row.style.cssText = "display:flex; flex-direction:column; gap:4px; padding:8px 6px; border-bottom:1px solid #E2E8F0;";

            const topRow = document.createElement("div");
            topRow.style.cssText = "display:flex; align-items:center; gap:8px;";

            if (u.picture_url) {
              const img = document.createElement("img");
              img.src = u.picture_url;
              img.style.cssText = "width:30px; height:30px; border-radius:50%; flex:none; border:1px solid #000;";
              img.onerror = () => { img.style.display = 'none'; };
              topRow.appendChild(img);
            }

            const name = escapeHtml(u.display_name || u.user_id || '未知使用者');
            const info = document.createElement("div");
            info.style.cssText = "flex:1; min-width:0;";

            const seatBadge = (u.seat_number !== null && u.seat_number !== undefined && u.seat_number !== '')
              ? `<span style="display:inline-block; border:1px solid #000; background:#000; color:#fff; font-size:11px; font-weight:bold; padding:0 5px; margin-right:4px;">${escapeHtml(String(u.seat_number))} 號</span>`
              : `<span style="display:inline-block; border:1px solid #cbd5e1; background:#f8fafc; color:#94a3b8; font-size:10px; padding:0 4px; margin-right:4px;">未設座號</span>`;

            info.innerHTML = `
              <div style="font-size:13px; font-weight:600; display:flex; align-items:center; flex-wrap:wrap; gap:2px;">
                ${seatBadge}
                <span>${name}</span>
                ${u.is_admin ? '<span style="color:#059669; font-size:11px; font-weight:bold; margin-left:3px;">[管理員]</span>' : ''}
                ${u.is_env_admin ? '<span style="color:#7C3AED; font-size:11px; font-weight:bold; margin-left:3px;">[環境變數]</span>' : ''}
              </div>
              <div style="font-size:10.5px; color:#64748b; margin-top:2px;">
                ${escapeHtml(u.user_id)}${u.last_seen ? ' · 最後上線: ' + escapeHtml(String(u.last_seen).slice(0, 10)) : ''}
              </div>
            `;
            topRow.appendChild(info);

            // 操作按鈕群
            const btnGroup = document.createElement("div");
            btnGroup.style.cssText = "display:flex; align-items:center; gap:4px; flex-wrap:wrap; justify-content:flex-end; margin-top:2px;";

            // 1. 編輯按鈕
            const editBtn = document.createElement("button");
            editBtn.type = "button";
            editBtn.className = "small-settings-btn";
            editBtn.innerText = "編輯";
            editBtn.title = "編輯該使用者座號與暱稱";
            btnGroup.appendChild(editBtn);

            // 2. 管理員權限按鈕
            const adminBtn = document.createElement("button");
            adminBtn.type = "button";
            const isMgr = !!(u.is_admin || u.is_env_admin);
            adminBtn.className = "small-settings-btn";
            if (u.is_env_admin) {
              adminBtn.innerText = "環境管理";
              adminBtn.disabled = true;
              adminBtn.style.opacity = "0.5";
              adminBtn.title = "此帳號由 ADMIN_USER_IDS 環境變數管理";
            } else if (isMgr) {
              adminBtn.innerText = "取消管理員";
              adminBtn.onclick = () => toggleUserAdmin(u.user_id, false, adminBtn);
            } else {
              adminBtn.innerText = "設為管理員";
              adminBtn.onclick = () => toggleUserAdmin(u.user_id, true, adminBtn);
            }
            btnGroup.appendChild(adminBtn);

            // 3. 刪除按鈕
            if (!u.is_env_admin) {
              const delBtn = document.createElement("button");
              delBtn.type = "button";
              delBtn.className = "small-settings-btn";
              delBtn.style.color = "#dc2626";
              delBtn.style.borderColor = "#dc2626";
              delBtn.innerText = "刪除";
              delBtn.title = "從系統中刪除此使用者";
              delBtn.onclick = () => deleteUserByAdminAction(u.user_id, u.display_name || u.user_id, delBtn);
              btnGroup.appendChild(delBtn);
            }

            // 行內編輯表單容器 (預設隱藏)
            const editForm = document.createElement("div");
            editForm.style.cssText = "display:none; align-items:center; gap:6px; margin-top:6px; padding:6px; background:#f8fafc; border:1px solid #000; flex-wrap:wrap;";
            editForm.innerHTML = `
              <span style="font-size:12px; font-weight:bold;">座號:</span>
              <input type="number" min="1" max="99" class="edit-user-seat" value="${u.seat_number || ''}" placeholder="1-99" style="width:55px; font-size:12px; padding:2px 4px; border:1px solid #000; font-family:inherit;" />
              <span style="font-size:12px; font-weight:bold; margin-left:4px;">姓名:</span>
              <input type="text" class="edit-user-name" value="${escapeHtml(u.display_name || '')}" placeholder="顯示名稱" style="width:110px; font-size:12px; padding:2px 4px; border:1px solid #000; font-family:inherit;" />
              <button type="button" class="small-settings-btn save-edit-btn" style="background:#000; color:#fff;">儲存</button>
              <button type="button" class="small-settings-btn cancel-edit-btn">取消</button>
            `;

            editBtn.onclick = () => {
              const isVisible = editForm.style.display === "flex";
              editForm.style.display = isVisible ? "none" : "flex";
              editBtn.innerText = isVisible ? "編輯" : "收合";
            };

            const cancelBtn = editForm.querySelector(".cancel-edit-btn");
            cancelBtn.onclick = () => {
              editForm.style.display = "none";
              editBtn.innerText = "編輯";
            };

            const saveBtn = editForm.querySelector(".save-edit-btn");
            saveBtn.onclick = async () => {
              const seatVal = editForm.querySelector(".edit-user-seat").value.trim();
              const nameVal = editForm.querySelector(".edit-user-name").value.trim();
              if (!nameVal) {
                await customAlert("使用者姓名不可為空。", "輸入錯誤");
                return;
              }
              if (seatVal !== '') {
                const sNum = parseInt(seatVal, 10);
                if (isNaN(sNum) || sNum < 1 || sNum > 99) {
                  await customAlert("座號必須為 1 至 99 的數字。", "輸入錯誤");
                  return;
                }
              }
              saveBtn.disabled = true;
              saveBtn.innerText = "儲存中...";
              try {
                const res = await fetch(`/api/users/${encodeURIComponent(u.user_id)}`, {
                  method: 'PUT',
                  headers: Object.assign({}, getAdminHeaders(), { 'Content-Type': 'application/json' }),
                  body: JSON.stringify({ displayName: nameVal, seatNumber: seatVal || null })
                });
                const json = await res.json();
                if (json.success) {
                  await loadUserList();
                  showActionDone("使用者資料已成功更新。", { label: "設定完成" });
                } else {
                  saveBtn.disabled = false;
                  saveBtn.innerText = "儲存";
                  await customAlert("更新失敗：" + (json.error || "未知錯誤"), "更新失敗");
                }
              } catch (e) {
                saveBtn.disabled = false;
                saveBtn.innerText = "儲存";
                await customAlert("連線錯誤，無法更新資料。", "連線錯誤");
              }
            };

            row.appendChild(topRow);
            row.appendChild(btnGroup);
            row.appendChild(editForm);
            container.appendChild(row);
          });
        } else {
          if (res.status === 403 || json.code === 'FORBIDDEN') {
            handleAdminAuthBlocked(json.error || "需要管理員權限才能執行此操作");
            return;
          }
          container.innerHTML = '<div style="font-size:12px; color:#DC2626; padding:10px; text-align:center;">載入失敗' + (json.error ? ': ' + escapeHtml(json.error) : '') + '</div>';
        }
      } catch (e) {
        container.innerHTML = '<div style="font-size:12px; color:#DC2626; padding:10px; text-align:center;">無法載入使用者清單</div>';
      }
    }

    async function deleteUserByAdminAction(userId, userName, btnEl) {
      const ok = await customConfirm(
        `確定要刪除使用者「${userName}」嗎？\n\n刪除後該使用者將從名單中移除，其現有的登入憑證也將一併失效。`,
        "刪除使用者確認"
      );
      if (!ok) return;
      if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerText = "刪除中...";
      }
      try {
        const res = await fetch(`/api/users/${encodeURIComponent(userId)}`, {
          method: 'DELETE',
          headers: getAdminHeaders()
        });
        const json = await res.json();
        if (json.success) {
          await loadUserList();
          showActionDone(`已刪除使用者「${userName}」。`, { label: "刪除成功" });
        } else {
          if (btnEl) {
            btnEl.disabled = false;
            btnEl.innerText = "刪除";
          }
          await customAlert("刪除失敗：" + (json.error || "未知錯誤"), "刪除失敗");
        }
      } catch (e) {
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.innerText = "刪除";
        }
        await customAlert("連線錯誤，無法刪除使用者。", "連線錯誤");
      }
    }

    async function toggleUserAdmin(userId, isAdmin, btnEl) {
      const label = isAdmin ? "設為管理員" : "取消管理員";
      const ok = await customConfirm(
        `確定要${label}嗎？\n\n${label === "設為管理員" ? "該使用者下次 LINE 登入即取得管理權限。" : "該使用者下次 LINE 登入將不再具管理權限。"}`,
        "權限變更確認"
      );
      if (!ok) return;
      if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerText = "處理中...";
      }
      try {
        const res = await fetch(`/api/users/${encodeURIComponent(userId)}/admin`, {
          method: 'POST',
          headers: getAdminHeaders(),
          body: JSON.stringify({ isAdmin })
        });
        const json = await res.json();
        if (json.success) {
          await loadUserList();
          showActionDone(label + "成功。", { label: "設定完成" });
        } else {
          if (json.code === 'FORBIDDEN' || res.status === 403) {
            handleAdminAuthBlocked(json.error || "需要管理員權限才能執行此操作");
            return;
          }
          if (btnEl) { btnEl.disabled = false; btnEl.innerText = label; }
          await customAlert("操作失敗：" + (json.error || "未知錯誤"), "操作失敗");
        }
      } catch (e) {
        if (btnEl) { btnEl.disabled = false; btnEl.innerText = label; }
        await customAlert("伺服器連線失敗。", "連線錯誤");
      }
    }
    window.toggleUserAdmin = toggleUserAdmin;
    window.loadUserList = loadUserList;

    let loadedGroups = [];
    async function loadGroupsList(currentGroupId) {
      const dropdown = document.getElementById("groupSelectDropdown");
      if (!dropdown) return;
      try {
        const res = await fetch('/api/groups', { headers: getAdminHeaders() });
        const json = await res.json();
        if (json.success && Array.isArray(json.data)) {
          loadedGroups = json.data;
          dropdown.innerHTML = "";

          const defaultOpt = document.createElement("option");
          defaultOpt.value = "";
          defaultOpt.innerText = loadedGroups.length > 0 ? "-- 請選擇推播目標群組 --" : "-- 尚未偵測到群組 (請先拉機器人入群) --";
          dropdown.appendChild(defaultOpt);

          let matched = false;
          loadedGroups.forEach(g => {
            const opt = document.createElement("option");
            opt.value = g.group_id;
            const name = g.group_name ? g.group_name.trim() : "";
            opt.innerText = name || `LINE 群組`;
            if (currentGroupId && g.group_id === currentGroupId) {
              opt.selected = true;
              matched = true;
            }
            dropdown.appendChild(opt);
          });

          if (currentGroupId && !matched) {
            const customOpt = document.createElement("option");
            customOpt.value = currentGroupId;
            customOpt.innerText = `目前設定的群組`;
            customOpt.selected = true;
            dropdown.appendChild(customOpt);
          }
        }
      } catch (e) {
        console.warn('載入群組列表失敗', e);
      }
    }

    function onGroupSelectChange(val) {
      // 選擇群組即為目標，無需其他輸入欄位
      return val;
    }

    function closeSettingsModal() {
      const modalEl = document.getElementById("settingsModal");
      const contentEl = document.getElementById("settingsModalContent");
      modalEl.classList.add("is-closing");
      contentEl.classList.add("is-closing");
      setTimeout(() => {
        modalEl.style.display = "none";
        modalEl.classList.remove("is-closing");
        contentEl.classList.remove("is-closing");
      }, 180);
    }

    document.getElementById("settingsModal").onclick = (e) => {
      if (e.target.id === "settingsModal") closeSettingsModal();
    };

    const srModal = document.getElementById("seatReminderEditModal");
    if (srModal) {
      srModal.onclick = (e) => {
        if (e.target.id === "seatReminderEditModal") closeSeatReminderFormModal();
      };
    }

    let currentPreviewMode = 'card';
    function switchPreviewMode(mode) {
      currentPreviewMode = mode;
      const cardContainer = document.getElementById("previewCardContainer");
      const textContainer = document.getElementById("previewTextContainer");
      const cardBtn = document.getElementById("previewModeCardBtn");
      const textBtn = document.getElementById("previewModeTextBtn");

      if (mode === 'card') {
        cardContainer.style.display = "flex";
        textContainer.style.display = "none";
        cardContainer.classList.remove("tab-animate");
        void cardContainer.offsetWidth;
        cardContainer.classList.add("tab-animate");
        cardBtn.style.background = "#0f172a";
        cardBtn.style.color = "#fff";
        textBtn.style.background = "#fff";
        textBtn.style.color = "#000";
      } else {
        cardContainer.style.display = "none";
        textContainer.style.display = "block";
        textContainer.classList.remove("tab-animate");
        void textContainer.offsetWidth;
        textContainer.classList.add("tab-animate");
        cardBtn.style.background = "#fff";
        cardBtn.style.color = "#000";
        textBtn.style.background = "#0f172a";
        textBtn.style.color = "#fff";
      }
    }

    async function loadPreview() {
      document.getElementById("previewTextContent").innerText = "載入明日預覽中...";
      document.getElementById("flexCardLargeDate").innerText = "載入中...";
      const weatherBarInit = document.getElementById("flexCardWeatherBar");
      if (weatherBarInit) weatherBarInit.style.display = "none";
      document.getElementById("flexCardBody").innerHTML = '<div style="color:#64748b; font-size:12px; text-align:center; padding:16px 0;">載入明日資料中...</div>';

      try {
        const res = await fetch('/api/preview-tomorrow', { headers: getAdminHeaders() });
        const data = await res.json();
        if (data.success) {
          document.getElementById("previewTextContent").innerText = data.previewText;

          // 大字日期與星期幾 (例如：9月28日 星期一，與實際卡片完全一致)
          const dateTitle = data.displayDateTitle || (() => {
            const parts = data.targetDate.split("-");
            const m = parseInt(parts[1], 10);
            const d = parseInt(parts[2], 10);
            const fullDay = data.dayName.replace("週", "星期");
            return `${m}月${d}日 ${fullDay}`;
          })();
          document.getElementById("flexCardLargeDate").innerText = dateTitle;

          // 天氣資訊顯示
          const weatherBar = document.getElementById("flexCardWeatherBar");
          if (data.weather && weatherBar) {
            weatherBar.style.display = "block";
            weatherBar.innerHTML = `
              <div style="background:#f8fafc; border-radius:8px; padding:8px 10px; border:1px solid #f1f5f9;">
                <div style="font-size:11.5px; font-weight:700; color:#0f172a; line-height:1.4;">
                  ${escapeHtml(data.weather.cityName)} ${escapeHtml(data.weather.condition)} · ${data.weather.tempMin}~${data.weather.tempMax}°C · <span style="color:${data.weather.rainProb >= 40 ? '#0284c7' : '#64748b'};">降雨率 ${data.weather.rainProb}%</span>
                </div>
                ${data.weather.tip ? `<div style="font-size:10.5px; color:${data.weather.rainProb >= 50 ? '#0284c7' : '#64748b'}; margin-top:3px;">${escapeHtml(data.weather.tip)}</div>` : ''}
              </div>
            `;
          } else if (weatherBar) {
            weatherBar.style.display = "none";
          }

          let bodyHtml = "";
          if (data.isHoliday) {
            bodyHtml += `
            <div class="line-flex-exam-banner">
              明日為 ${escapeHtml(data.holidayName || '國定假日')}，國定假日放假
            </div>
          `;
          } else if (data.exam) {
            bodyHtml += `
            <div class="line-flex-exam-banner">
              明日為 ${escapeHtml(data.exam.name)}
            </div>
          `;
          }
          if (!data.isHoliday && data.classes && data.classes.length > 0) {
            data.classes.forEach((c, idx) => {
              const classTitle = c.period === 9 ? '其他事項' : `${c.periodName} ${c.subject}`;
              let todosHtml = "";
              (c.todos || []).forEach(t => {
                const cat = getItemCategory(t.text);
                const displayText = cleanTaskText(t.text, cat);
                let badgeColor = "#334155";
                let badgeBg = "#F1F5F9";
                let badgeLabel = "事項";
                if (cat === 'exam') {
                  badgeColor = "#DC2626";
                  badgeBg = "#FEE2E2";
                  badgeLabel = "考試";
                } else if (cat === 'homework') {
                  badgeColor = "#D97706";
                  badgeBg = "#FEF3C7";
                  badgeLabel = "作業";
                } else if (cat === 'bring') {
                  badgeColor = "#059669";
                  badgeBg = "#D1FAE5";
                  badgeLabel = "帶東西";
                }

                let authorChipHtml = "";
                if (t.author && (t.author.displayName || t.author.name)) {
                  const aName = escapeHtml(stripSeatPrefix(t.author.displayName || t.author.name));
                  let aAvatar = "";
                  if (t.author.pictureUrl) {
                    aAvatar = `<img src="${escapeHtml(t.author.pictureUrl)}" class="line-flex-author-avatar" alt="${aName}" onerror="this.style.display='none';" />`;
                  }
                  authorChipHtml = `
                  <span class="line-flex-author-chip" title="發布者: ${aName}">
                    ${aAvatar}
                    <span>${aName}</span>
                  </span>
                `;
                }

                todosHtml += `
                <div class="line-flex-todo-row">
                  <span class="line-flex-todo-badge" style="background:${badgeBg}; color:${badgeColor};">${badgeLabel}</span>
                  <span class="line-flex-todo-text">${escapeHtml(displayText)}</span>
                  ${authorChipHtml}
                </div>
              `;
              });

              const separatorHtml = idx < data.classes.length - 1 ? '<div class="line-flex-separator"></div>' : '';

              bodyHtml += `
              <div class="line-flex-period-block">
                <div class="line-flex-period-title" style="display:flex; align-items:center; gap:6px;">
                  <span style="display:inline-block; width:3px; height:13px; background:#0f172a; border-radius:2px; flex-shrink:0;"></span>
                  <span>${escapeHtml(classTitle)}</span>
                </div>
                ${todosHtml}
              </div>
              ${separatorHtml}
            `;
            });
          } else if (!data.isHoliday) {
            bodyHtml = `
            <div class="line-flex-empty-notice" style="background:#f8fafc; border-radius:8px; padding:16px; text-align:center; color:#64748b; font-size:13px;">
              明日無排定待辦事項
            </div>
          `;
          }

          // 段考倒數：非段考日且非假日，卡片底部顯示距下一次段考天數
          if (!data.isHoliday && !data.exam && data.examCountdown) {
            bodyHtml += `
            <div class="line-flex-countdown">
              距 ${escapeHtml(data.examCountdown.exam.name)} 還有 ${data.examCountdown.days} 天
            </div>
          `;
          }

          document.getElementById("flexCardBody").innerHTML = bodyHtml;
        } else {
          document.getElementById("previewTextContent").innerText = "預覽失敗：" + (data.error || "未知錯誤");
          document.getElementById("flexCardBody").innerText = "預覽失敗：" + (data.error || "未知錯誤");
        }
      } catch (e) {
        document.getElementById("previewTextContent").innerText = "無法連線至伺服器";
        document.getElementById("flexCardBody").innerText = "無法連線至伺服器";
      }
    }

    async function handleSendTest() {
      const ok = await customConfirm("確認要立即發送明日課表測試訊息至指定的 LINE 群組嗎？", "發送測試確認");
      if (!ok) {
        return;
      }

      const btn = document.getElementById("testSendBtn");
      btn.disabled = true;
      btn.innerText = "發送中...";
      try {
        const res = await fetch('/api/send-test', {
          method: 'POST',
          headers: Object.assign({}, getAdminHeaders(), { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ force: true })
        });
        const json = await res.json();
        if (json.success) {
          showActionDone(json.message || "明日課表與提醒已成功推播至 LINE 群組。", { label: "發送成功" });
        } else {
          await customAlert("發送失敗：" + (json.error || "未知錯誤"), "發送失敗");
        }
      } catch (e) {
        await customAlert("網路連線錯誤，請確認後端服務運作中。", "連線錯誤");
      } finally {
        btn.disabled = false;
        btn.innerText = "發送測試至 LINE";
        fetchAndRenderLineQuota();
      }
    }

    async function fetchAndRenderLineQuota() {
      const badge = document.getElementById('quotaStatusBadge');
      const bar = document.getElementById('quotaProgressBar');
      const usedEl = document.getElementById('quotaUsedText');
      const remEl = document.getElementById('quotaRemainingText');
      const limEl = document.getElementById('quotaLimitText');
      if (!badge) return;

      try {
        const res = await fetch('/api/line-quota', {
          headers: getAdminHeaders()
        });
        const json = await res.json();
        if (!json.success || !json.data) {
          badge.textContent = '無法取得';
          badge.style.background = '#F1F5F9';
          badge.style.color = '#64748B';
          return;
        }

        const { official, local } = json.data;
        let limit = 200;
        let used = local ? (local.thisMonthSuccess || 0) : 0;

        if (official && official.limit !== null && official.limit !== undefined) {
          limit = official.limit >= 0 ? official.limit : '無限制';
          used = typeof official.used === 'number' ? official.used : used;
        }

        usedEl.textContent = `${used}`;
        limEl.textContent = typeof limit === 'number' ? `${limit}` : limit;

        if (typeof limit === 'number' && limit > 0) {
          const remaining = Math.max(0, limit - used);
          remEl.textContent = `${remaining}`;
          const pct = Math.min(100, Math.round((used / limit) * 100));
          bar.style.width = `${pct}%`;

          if (remaining === 0 || used >= limit) {
            bar.style.backgroundColor = '#DC2626';
            badge.textContent = '額度已耗盡 (429)';
            badge.style.backgroundColor = '#FEE2E2';
            badge.style.color = '#DC2626';
          } else if (remaining <= 30) {
            bar.style.backgroundColor = '#EA580C';
            badge.textContent = `即將耗盡 (剩 ${remaining} 則)`;
            badge.style.backgroundColor = '#FFEDD5';
            badge.style.color = '#EA580C';
          } else {
            bar.style.backgroundColor = '#0F172A';
            badge.textContent = `額度正常 (剩 ${remaining} 則)`;
            badge.style.backgroundColor = '#DCFCE7';
            badge.style.color = '#15803D';
          }
        } else {
          remEl.textContent = '無限量';
          bar.style.width = '15%';
          bar.style.backgroundColor = '#15803D';
          badge.textContent = '無上限方案';
          badge.style.backgroundColor = '#DCFCE7';
          badge.style.color = '#15803D';
        }
      } catch (e) {
        badge.textContent = '取得異常';
      }
    }
    window.fetchAndRenderLineQuota = fetchAndRenderLineQuota;

    async function handleSaveSettings(e) {
      e.preventDefault();
      const ok = await customConfirm("確認要儲存目前的 LINE 提醒設定並套用排程嗎？", "儲存設定確認");
      if (!ok) {
        return;
      }

      const groupId = document.getElementById("groupSelectDropdown").value.trim();
      const remindTime = document.getElementById("inputRemindTime").value;
      const isActive = document.getElementById("inputIsActive").value;
      const weatherEnabled = document.getElementById("inputWeatherEnabled") ? document.getElementById("inputWeatherEnabled").value : "1";
      const weatherLocation = document.getElementById("inputWeatherLocation") ? document.getElementById("inputWeatherLocation").value : "臺北市";
      const secBotEnabled = document.getElementById("inputSecondaryBotEnabled") ? document.getElementById("inputSecondaryBotEnabled").value : "0";
      const secBotTarget = document.getElementById("inputSecondaryBotTarget") ? document.getElementById("inputSecondaryBotTarget").value.trim() : "";
      const secBotUrl = document.getElementById("inputSecondaryBotUrl") ? document.getElementById("inputSecondaryBotUrl").value.trim() : "http://127.0.0.1:8989";

      try {
        const res = await fetch('/api/settings', {
          method: 'POST',
          headers: getAdminHeaders(),
          body: JSON.stringify({
            line_group_id: groupId,
            remind_time: remindTime,
            is_active: isActive,
            weather_enabled: weatherEnabled,
            weather_location: weatherLocation,
            secondary_bot_enabled: secBotEnabled,
            secondary_bot_target: secBotTarget,
            secondary_bot_url: secBotUrl
          })
        });
        const json = await res.json();
        if (json.success) {
          showActionDone("LINE 設定已儲存。", { label: "設定成功" });
          closeSettingsModal();
        } else {
          await customAlert("儲存失敗：" + json.error, "儲存失敗");
        }
      } catch (e) {
        await customAlert("儲存失敗，請檢查後端連線。", "連線錯誤");
      }
    }

    // --- 副機器人 (Secondary Bot Bridge) 前端狀態檢查與測試發送 ---
    let secBotPollTimer = null;

    async function checkSecondaryBotStatusUI() {
      const badge = document.getElementById("secBotStatusBadge");
      if (!badge) return;
      badge.innerHTML = '檢查中...';
      badge.style.color = '#666';
      badge.style.background = '#fff';
      badge.style.border = '1px solid #999';

      try {
        const res = await fetch(`/api/secondary-bot/status?_t=${Date.now()}`, {
          headers: getAdminHeaders(),
          cache: 'no-store'
        });
        const json = await res.json();
        if (json.success && json.data) {
          if (json.data.online) {
            const userName = json.data.user ? json.data.user.displayName : '副帳號';
            badge.innerHTML = `已就緒 (${userName})`;
            badge.style.color = '#000';
            badge.style.background = '#fff';
            badge.style.border = '1px solid #000';
          } else {
            badge.innerHTML = '未登入';
            badge.style.color = '#666';
            badge.style.background = '#fff';
            badge.style.border = '1px solid #999';
          }
        } else {
          badge.innerHTML = '連線失敗';
          badge.style.color = '#666';
          badge.style.background = '#fff';
          badge.style.border = '1px solid #999';
        }
      } catch (e) {
        badge.innerHTML = '無法連線';
        badge.style.color = '#666';
        badge.style.background = '#fff';
        badge.style.border = '1px solid #999';
      }
    }
    window.checkSecondaryBotStatusUI = checkSecondaryBotStatusUI;

    function onSecondaryBotGroupSelect(val) {
      const targetInput = document.getElementById("inputSecondaryBotTarget");
      if (targetInput && val !== undefined) {
        targetInput.value = val;
      }
    }
    window.onSecondaryBotGroupSelect = onSecondaryBotGroupSelect;

    async function loadSecondaryBotGroupsList(preferredValue = null) {
      const select = document.getElementById("selectSecondaryBotTarget");
      if (!select) return;

      const targetInput = document.getElementById("inputSecondaryBotTarget");
      const currentVal = (preferredValue !== null ? preferredValue : (targetInput ? targetInput.value : "")).trim();

      select.innerHTML = '<option value="">群組載入中...</option>';

      try {
        const res = await fetch(`/api/secondary-bot/groups?_t=${Date.now()}`, {
          headers: getAdminHeaders(),
          cache: 'no-store'
        });
        const json = await res.json();
        if (json.success && Array.isArray(json.data)) {
          if (json.data.length === 0) {
            select.innerHTML = '<option value="">-- 副帳號尚未加入任何群組 --</option>';
            return;
          }

          let optionsHtml = '<option value="">-- 請選擇副帳號所在群組 --</option>';
          let matched = false;

          json.data.forEach(g => {
            const isSelected = (currentVal && (currentVal === g.name || currentVal === g.id));
            if (isSelected) matched = true;
            optionsHtml += `<option value="${escapeHtml(g.name)}" ${isSelected ? 'selected' : ''}>${escapeHtml(g.name)}</option>`;
          });

          if (currentVal && !matched) {
            optionsHtml += `<option value="${escapeHtml(currentVal)}" selected>${escapeHtml(currentVal)} (目前設定)</option>`;
          }

          select.innerHTML = optionsHtml;
        } else {
          select.innerHTML = `<option value="">-- 未取得群組 (${json.error || '未登入'}) --</option>`;
        }
      } catch (err) {
        select.innerHTML = '<option value="">-- 群組載入失敗 --</option>';
      }
    }
    window.loadSecondaryBotGroupsList = loadSecondaryBotGroupsList;

    let isSecBotTriggering = false;

    async function handleSecondaryBotTestTrigger() {
      if (isSecBotTriggering) return;

      const targetInput = document.getElementById("inputSecondaryBotTarget");
      const targetSelect = document.getElementById("selectSecondaryBotTarget");
      const targetVal = (targetInput && targetInput.value.trim()) || (targetSelect && targetSelect.value.trim()) || "";

      if (!targetVal) {
        await customAlert("請先由下拉選單選擇目標群組，或手動填寫群組名稱後再進行測試發送。", "未選擇目標群組");
        return;
      }

      const ok = await customConfirm(
        `確認要透過副帳號向「${targetVal}」發送課表查詢指令，並由主機器人免費回覆課表嗎？`, 
        "副帳號測試發送"
      );
      if (!ok) return;

      isSecBotTriggering = true;
      try {
        const res = await fetch('/api/secondary-bot/trigger', {
          method: 'POST',
          headers: getAdminHeaders(),
          body: JSON.stringify({ target: targetVal })
        });
        const json = await res.json();
        if (json.success && json.data && !json.data.skipped) {
          await customAlert(json.message || "已成功發送！請至 LINE 群組查看主機器人回覆。", "發送成功");
        } else {
          await customAlert("發送失敗：" + (json.error || (json.data && json.data.reason) || "未知錯誤"), "發送失敗");
        }
      } catch (e) {
        await customAlert("網路錯誤，無法連線至伺服器。", "連線錯誤");
      } finally {
        isSecBotTriggering = false;
      }
    }
    window.handleSecondaryBotTestTrigger = handleSecondaryBotTestTrigger;

    async function handleSecondaryBotLogout() {
      const ok = await customConfirm("確定要登出副機器人並清除儲存的 Token 嗎？", "登出副帳號");
      if (!ok) return;

      try {
        const res = await fetch('/api/secondary-bot/logout', {
          method: 'POST',
          headers: getAdminHeaders()
        });
        const json = await res.json();
        if (json.success) {
          showActionDone("副帳號已成功登出。", { label: "已登出" });
          checkSecondaryBotStatusUI();
        } else {
          await customAlert("登出失敗：" + (json.error || "未知錯誤"), "登出失敗");
        }
      } catch (e) {
        await customAlert("網路錯誤，無法連線至伺服器。", "連線錯誤");
      }
    }
    window.handleSecondaryBotLogout = handleSecondaryBotLogout;

    async function openSecondaryBotQrModal() {
      const modal = document.getElementById("secBotQrModal");
      if (!modal) return;
      modal.style.display = "flex";

      document.getElementById("secBotQrLoading").style.display = "block";
      document.getElementById("secBotQrBox").style.display = "none";
      document.getElementById("secBotQrSuccess").style.display = "none";
      document.getElementById("secBotQrError").style.display = "none";

      await requestSecondaryBotQr(false);
      startSecondaryBotPolling();
    }
    window.openSecondaryBotQrModal = openSecondaryBotQrModal;

    function closeSecondaryBotQrModal() {
      const modal = document.getElementById("secBotQrModal");
      if (modal) modal.style.display = "none";
      if (secBotPollTimer) {
        clearInterval(secBotPollTimer);
        secBotPollTimer = null;
      }
      checkSecondaryBotStatusUI();
    }
    window.closeSecondaryBotQrModal = closeSecondaryBotQrModal;

    async function requestNewSecondaryBotQr() {
      document.getElementById("secBotQrLoading").style.display = "block";
      document.getElementById("secBotQrBox").style.display = "none";
      document.getElementById("secBotQrSuccess").style.display = "none";
      document.getElementById("secBotQrError").style.display = "none";
      await requestSecondaryBotQr(true);
    }
    window.requestNewSecondaryBotQr = requestNewSecondaryBotQr;

    async function requestSecondaryBotQr(force = false) {
      try {
        const res = await fetch(`/api/secondary-bot/login-qr?force=${force ? '1' : '0'}`, {
          headers: getAdminHeaders()
        });
        const json = await res.json();
        if (json.success && json.data) {
          renderSecondaryBotQrState(json.data);
        } else {
          showSecondaryBotQrError(json.error || "取得 QR Code 失敗");
        }
      } catch (err) {
        showSecondaryBotQrError("連線伺服器失敗: " + err.message);
      }
    }

    function renderSecondaryBotQrState(data) {
      const loadingEl = document.getElementById("secBotQrLoading");
      const boxEl = document.getElementById("secBotQrBox");
      const successEl = document.getElementById("secBotQrSuccess");
      const errEl = document.getElementById("secBotQrError");
      const pinBox = document.getElementById("secBotPinBox");
      const pinCode = document.getElementById("secBotPinCode");
      const imgEl = document.getElementById("secBotQrImg");

      if (data.status === 'error') {
        showSecondaryBotQrError(data.error || "取得條碼失敗，請點選重新整理條碼。");
        return;
      }

      if (data.status === 'logged_in') {
        loadingEl.style.display = "none";
        boxEl.style.display = "none";
        errEl.style.display = "none";
        successEl.style.display = "block";
        const name = data.user ? data.user.displayName : "副帳號";
        document.getElementById("secBotLoggedInUser").innerText = `登入者: ${name} (已連線)`;
        if (secBotPollTimer) {
          clearInterval(secBotPollTimer);
          secBotPollTimer = null;
        }
        checkSecondaryBotStatusUI();
        loadSecondaryBotGroupsList();
        return;
      }

      if (data.qrDataUrl) {
        loadingEl.style.display = "none";
        errEl.style.display = "none";
        boxEl.style.display = "block";
        imgEl.src = data.qrDataUrl;

        if (data.pin) {
          pinBox.style.display = "block";
          pinCode.innerText = data.pin;
        } else {
          pinBox.style.display = "none";
        }

        const directLink = document.getElementById("secBotDirectLink");
        if (data.url && directLink) {
          directLink.href = data.url;
          directLink.style.display = "inline-block";
        } else if (directLink) {
          directLink.style.display = "none";
        }
      } else {
        loadingEl.style.display = "block";
        boxEl.style.display = "none";
        errEl.style.display = "none";
      }
    }

    function showSecondaryBotQrError(msg) {
      document.getElementById("secBotQrLoading").style.display = "none";
      document.getElementById("secBotQrBox").style.display = "none";
      const errEl = document.getElementById("secBotQrError");
      errEl.style.display = "block";
      errEl.innerText = msg;
    }

    function startSecondaryBotPolling() {
      if (secBotPollTimer) clearInterval(secBotPollTimer);
      secBotPollTimer = setInterval(async () => {
        try {
          const res = await fetch('/api/secondary-bot/poll-status', { headers: getAdminHeaders() });
          const json = await res.json();
          if (json.success && json.data) {
            renderSecondaryBotQrState(json.data);
          }
        } catch (e) {}
      }, 2000);
    }

    // --- 客製化座號提醒系統前端邏輯 ---
    let loadedSeatReminders = [];

    function switchSettingsTab(tab) {
      const profileTabBtn = document.getElementById("tabBtnProfileSettings");
      const lineTabBtn = document.getElementById("tabBtnLineSettings");
      const seatTabBtn = document.getElementById("tabBtnSeatReminders");
      const profileTabContent = document.getElementById("tabContentProfileSettings");
      const lineTabContent = document.getElementById("tabContentLineSettings");
      const seatTabContent = document.getElementById("tabContentSeatReminders");

      [profileTabBtn, lineTabBtn, seatTabBtn].forEach(btn => { if (btn) btn.classList.remove("active"); });
      [profileTabContent, lineTabContent, seatTabContent].forEach(c => { if (c) c.style.display = "none"; });

      if (tab === 'seat') {
        if (seatTabBtn) seatTabBtn.classList.add("active");
        if (seatTabContent) seatTabContent.style.display = "block";
        loadSeatRemindersList();
      } else if (tab === 'line') {
        if (lineTabBtn) lineTabBtn.classList.add("active");
        if (lineTabContent) lineTabContent.style.display = "block";
      } else {
        if (profileTabBtn) profileTabBtn.classList.add("active");
        if (profileTabContent) profileTabContent.style.display = "block";
        updateProfileSettingsTabUI();
      }
    }
    window.switchSettingsTab = switchSettingsTab;

    function formatScheduleDaysText(daysStr) {
      if (!daysStr && daysStr !== '0') return '未設定推播日';
      const raw = String(daysStr).split(',')
        .map(s => parseInt(s.trim(), 10))
        .filter(n => !isNaN(n) && n >= 0 && n <= 6)
        .sort((a, b) => a - b);
      if (raw.length === 0) return '未設定推播日';
      if (raw.length === 7) return '每天';
      if (raw.length === 5 && [1, 2, 3, 4, 5].every(d => raw.includes(d))) return '平日 (週一至五)';
      if (raw.length === 2 && [0, 6].every(d => raw.includes(d))) return '週末 (週六、日)';
      const dayMap = { 1: '週一', 2: '週二', 3: '週三', 4: '週四', 5: '週五', 6: '週六', 0: '週日' };
      const missing = [1, 2, 3, 4, 5, 6, 0].filter(d => !raw.includes(d)).map(d => dayMap[d]);
      const activeDesc = raw.map(d => dayMap[d]).join('、');
      if (missing.length > 0 && missing.length <= 3) {
        return `${activeDesc}（${missing.join('、')}不推播）`;
      }
      return activeDesc;
    }
    window.formatScheduleDaysText = formatScheduleDaysText;

    function toggleSrDayChip(btn) {
      btn.classList.toggle('active');
      syncSrDaysPicker();
    }
    window.toggleSrDayChip = toggleSrDayChip;

    function setScheduleDaysPreset(preset) {
      const chips = document.querySelectorAll('#srDaysPicker .sr-day-chip');
      chips.forEach(chip => {
        const day = parseInt(chip.getAttribute('data-day'), 10);
        if (preset === 'all') {
          chip.classList.add('active');
        } else if (preset === 'weekday') {
          if (day >= 1 && day <= 5) chip.classList.add('active');
          else chip.classList.remove('active');
        } else if (preset === 'none') {
          chip.classList.remove('active');
        }
      });
      syncSrDaysPicker();
    }
    window.setScheduleDaysPreset = setScheduleDaysPreset;

    function syncSrDaysPicker() {
      const chips = document.querySelectorAll('#srDaysPicker .sr-day-chip');
      const activeDays = [];
      chips.forEach(chip => {
        if (chip.classList.contains('active')) {
          activeDays.push(parseInt(chip.getAttribute('data-day'), 10));
        }
      });
      const daysVal = activeDays.join(',');
      const hiddenInput = document.getElementById('srScheduleDays');
      if (hiddenInput) hiddenInput.value = daysVal;
      const summaryEl = document.getElementById('srScheduleDaysSummary');
      if (summaryEl) {
        summaryEl.textContent = '目前設定：' + formatScheduleDaysText(daysVal);
      }
    }
    window.syncSrDaysPicker = syncSrDaysPicker;

    function loadSrDaysPickerFromValue(daysStr = '1,2,3,4,5') {
      const list = String(daysStr || '')
        .split(',')
        .map(s => parseInt(s.trim(), 10))
        .filter(n => !isNaN(n));
      const chips = document.querySelectorAll('#srDaysPicker .sr-day-chip');
      chips.forEach(chip => {
        const day = parseInt(chip.getAttribute('data-day'), 10);
        if (list.includes(day)) {
          chip.classList.add('active');
        } else {
          chip.classList.remove('active');
        }
      });
      const hiddenInput = document.getElementById('srScheduleDays');
      if (hiddenInput) hiddenInput.value = list.join(',');
      const summaryEl = document.getElementById('srScheduleDaysSummary');
      if (summaryEl) {
        summaryEl.textContent = '目前設定：' + formatScheduleDaysText(list.join(','));
      }
    }
    window.loadSrDaysPickerFromValue = loadSrDaysPickerFromValue;

    async function loadSeatRemindersList() {
      const container = document.getElementById("seatRemindersListContainer");
      if (!container) return;

      container.innerHTML = '<div style="text-align:center; padding:30px 10px; color:#94a3b8; font-size:13px;">載入中...</div>';

      try {
        const res = await fetch('/api/seat-reminders', { headers: getAdminHeaders() });
        if (res.status === 403) {
          handleAdminAuthBlocked("管理員登入已失效，請重新登入後再進行操作。");
          return;
        }
        const json = await res.json();
        if (!json.success || !Array.isArray(json.data)) {
          container.innerHTML = `<div style="text-align:center; padding:20px; color:#ef4444; font-size:13px;">載入失敗：${escapeHtml(json.error || '未知錯誤')}</div>`;
          return;
        }

        loadedSeatReminders = json.data;

        if (loadedSeatReminders.length === 0) {
          container.innerHTML = `
            <div style="text-align:center; padding:35px 20px; border:1px solid #000; background:#f8fafc; margin-top:6px;">
              <div style="display:flex; justify-content:center; margin-bottom:8px; color:#475569;">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
              </div>
              <div style="font-weight:700; color:#000; font-size:14px;">目前尚無客製化座號提醒</div>
              <div style="font-size:12px; color:#475569; margin-top:4px; line-height:1.5;">點選右上角「+ 新增提醒」建立值日生、整潔輪值或抽籤項目。</div>
            </div>
          `;
          return;
        }

        let html = '';
        loadedSeatReminders.forEach(item => {
          const modeBadgeClass = item.mode === 'random' ? 'seat-badge-random' : (item.mode === 'random_cycle' ? 'seat-badge-cycle' : 'seat-badge-order');
          const statusBadge = item.is_active
            ? '<span class="seat-status-active">啟用中</span>'
            : '<span class="seat-status-paused">已暫停</span>';

          const state = item.current_state || {};
          const lastAssigned = Array.isArray(state.last_assigned) && state.last_assigned.length > 0
            ? state.last_assigned.map(s => {
                const matchedUser = (loadedUsers || []).find(u => u.seat_number === s);
                return matchedUser && matchedUser.display_name ? `${s} 號 (${escapeHtml(matchedUser.display_name)})` : `${s} 號`;
              }).join('、')
            : '（尚未排定）';

          const daysDesc = formatScheduleDaysText(item.schedule_days);
          const excludeText = item.exclude_seats ? ` ｜ 排除座號：${escapeHtml(item.exclude_seats)}` : '';

          html += `
            <div class="seat-reminder-card">
              <div class="seat-reminder-card-header">
                <div class="seat-reminder-title">
                  <span>${escapeHtml(item.title)}</span>
                  <span class="seat-badge ${modeBadgeClass}">${escapeHtml(item.mode_label || item.mode)}</span>
                </div>
                <div>${statusBadge}</div>
              </div>

              <div class="seat-reminder-meta">
                <div>定時時間：<b>${daysDesc} ${escapeHtml(item.schedule_time || '07:30')}</b> ｜ 格式：<b>${escapeHtml(item.send_format_label || '純文字 (@標註)')}</b> ｜ 每次 <b>${item.count_per_time || 1}</b> 人 ｜ 座號範圍 <b>${item.seat_min || 1} ~ ${item.seat_max || 45}</b>${excludeText}</div>
                ${item.content ? `<div style="margin-top:4px; color:#000; background:#f8fafc; padding:6px 8px; border-radius:2px; font-size:12px; border:1px solid #000;"><b>任務說明：</b>${escapeHtml(item.content)}</div>` : ''}
              </div>

              <div class="seat-current-assigned" style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:6px;">
                <div>
                  <span style="font-weight:700; color:#333;">目前排定號碼：</span>
                  <span style="font-weight:800; color:#000;">${lastAssigned}</span>
                  ${state.last_assigned_at ? `<span style="font-size:11px; color:#666; margin-left:6px;">(${new Date(state.last_assigned_at).toLocaleDateString()})</span>` : ''}
                </div>
                <div style="font-size:12px; color:#000; display:inline-flex; align-items:center; gap:6px; background:#f8fafc; padding:3px 8px; border-radius:2px; border:1px solid #000;">
                  <span>下次預計：<b style="color:#000;">${item.next_seat != null ? item.next_seat + ' 號' : (item.mode === 'order' ? '—' : '隨機')}</b> 起</span>
                  <button type="button" class="sec-btn" style="padding:2px 6px; font-size:11px; line-height:1.2; background:#fff;" onclick="promptSetNextSeat(${item.id}, '${escapeHtml(item.title)}', ${item.next_seat || item.seat_min || 1}, ${item.seat_min || 1}, ${item.seat_max || 45})">
                    設定起始號碼
                  </button>
                </div>
              </div>

              <div class="seat-actions-row">
                <div style="display:flex; gap:6px;">
                  <button type="button" class="sec-btn" style="padding:4px 8px; font-size:12px;" onclick="triggerSeatReminderPrompt(${item.id})">
                    即刻排定 / 抽籤
                  </button>
                  <button type="button" class="sec-btn" style="padding:4px 8px; font-size:12px;" onclick="handleResetSeatReminder(${item.id})">
                    重置進度
                  </button>
                </div>
                <div style="display:flex; gap:6px;">
                  <button type="button" class="sec-btn" style="padding:4px 8px; font-size:12px;" onclick="openSeatReminderFormModal(${item.id})">
                    編輯
                  </button>
                  <button type="button" class="sec-btn" style="padding:4px 8px; font-size:12px; color:#dc2626;" onclick="handleDeleteSeatReminder(${item.id}, '${escapeHtml(item.title)}')">
                    刪除
                  </button>
                </div>
              </div>
            </div>
          `;
        });

        container.innerHTML = html;
      } catch (err) {
        container.innerHTML = `<div style="text-align:center; padding:20px; color:#ef4444; font-size:13px;">無法載入座號提醒：${escapeHtml(err.message)}</div>`;
      }
    }
    window.loadSeatRemindersList = loadSeatRemindersList;

    function setSrAiLogicPrompt(text) {
      const input = document.getElementById("srAiLogicInput");
      if (input) {
        input.value = text;
        input.focus();
      }
    }
    window.setSrAiLogicPrompt = setSrAiLogicPrompt;

    async function handleAiApplySeatReminder() {
      const input = document.getElementById("srAiLogicInput");
      const logic = input ? input.value.trim() : "";
      if (!logic) {
        await customAlert("請輸入排人邏輯（例如：「幫我排平日值日生每天2人，從5號開始輪流，排除3號和18號，早上 07:30 提醒」）", "提示");
        return;
      }

      const btn = document.getElementById("srAiApplyBtn");
      btn.disabled = true;
      btn.innerText = "Gemini 分析中...";

      try {
        const res = await fetch('/api/seat-reminders/ai-apply', {
          method: 'POST',
          headers: getAdminHeaders(),
          body: JSON.stringify({ instruction: logic })
        });

        if (res.status === 403) {
          handleAdminAuthBlocked("管理員登入已失效，請重新登入後再進行操作。");
          return;
        }

        const json = await res.json();
        if (json.success) {
          if (input) input.value = "";
          await loadSeatRemindersList();
          let msg = json.message || "Gemini 已完成操作。";
          if (json.actionLogs && json.actionLogs.length > 0) {
            const logSummary = json.actionLogs.map(l => {
              if (l.action === 'create') return `新增提醒：${l.title}`;
              if (l.action === 'update') return `修改提醒：${l.title}`;
              if (l.action === 'set_next_seat') return `指定起始號碼：${l.title} (下次 ${l.next_seat} 號)`;
              if (l.action === 'delete') return `刪除提醒：${l.title}`;
              if (l.action === 'reset_state') return `重置進度：${l.title}`;
              return `${l.action}：${l.title || ''}`;
            }).join('\n');
            msg = `${msg}\n\n已執行操作：\n${logSummary}`;
          }
          await customAlert(msg, "Gemini 設定完成");
        } else {
          await customAlert("Gemini 分析設定失敗：" + (json.error || "未知錯誤"), "設定失敗");
        }
      } catch (err) {
        await customAlert("連線錯誤，請確認網路與服務運作中。", "連線錯誤");
      } finally {
        btn.disabled = false;
        btn.innerText = "自動設定";
      }
    }
    window.handleAiApplySeatReminder = handleAiApplySeatReminder;

    function updateSrNextSeatVisibility() {
      const mode = document.getElementById("srMode") ? document.getElementById("srMode").value : "order";
      const grp = document.getElementById("srNextSeatGroup");
      if (grp) {
        grp.style.display = (mode === 'order') ? 'block' : 'none';
      }
    }
    window.updateSrNextSeatVisibility = updateSrNextSeatVisibility;

    function openSeatReminderFormModal(id = null) {
      const modal = document.getElementById("seatReminderEditModal");
      const titleEl = document.getElementById("srModalTitle");
      const formIdEl = document.getElementById("srFormId");

      if (id) {
        const item = loadedSeatReminders.find(r => r.id == id);
        if (!item) return;
        titleEl.innerText = "編輯客製化座號提醒";
        formIdEl.value = item.id;
        document.getElementById("srTitle").value = item.title || "";
        document.getElementById("srContent").value = item.content || "";
        document.getElementById("srMode").value = item.mode || "order";
        document.getElementById("srSendFormat").value = item.send_format || "text";
        document.getElementById("srCountPerTime").value = item.count_per_time || 1;
        document.getElementById("srScheduleTime").value = item.schedule_time || "07:30";
        document.getElementById("srSeatMin").value = item.seat_min || 1;
        document.getElementById("srSeatMax").value = item.seat_max || 45;
        document.getElementById("srExcludeSeats").value = item.exclude_seats || "";
        document.getElementById("srNextSeat").value = (item.next_seat != null) ? item.next_seat : (item.seat_min || 1);
        loadSrDaysPickerFromValue(item.schedule_days || "1,2,3,4,5");
        document.getElementById("srIsActive").value = item.is_active ? "1" : "0";
      } else {
        titleEl.innerText = "新增客製化座號提醒";
        formIdEl.value = "";
        document.getElementById("srTitle").value = "";
        document.getElementById("srContent").value = "";
        document.getElementById("srMode").value = "order";
        document.getElementById("srSendFormat").value = "text";
        document.getElementById("srCountPerTime").value = 1;
        document.getElementById("srScheduleTime").value = "07:30";
        document.getElementById("srSeatMin").value = 1;
        const maxUserSeat = loadedUsers && loadedUsers.length > 0
          ? Math.max(...loadedUsers.map(u => u.seat_number || 0), 45)
          : 45;
        document.getElementById("srSeatMax").value = maxUserSeat;
        document.getElementById("srExcludeSeats").value = "";
        document.getElementById("srNextSeat").value = 1;
        loadSrDaysPickerFromValue("1,2,3,4,5");
        document.getElementById("srIsActive").value = "1";
      }

      updateSrNextSeatVisibility();
      modal.style.display = "flex";
    }
    window.openSeatReminderFormModal = openSeatReminderFormModal;

    function closeSeatReminderFormModal() {
      const modal = document.getElementById("seatReminderEditModal");
      if (modal) modal.style.display = "none";
    }
    window.closeSeatReminderFormModal = closeSeatReminderFormModal;

    async function handleSaveSeatReminder(e) {
      e.preventDefault();
      const id = document.getElementById("srFormId").value;
      const title = document.getElementById("srTitle").value.trim();
      if (!title) {
        await customAlert("請輸入提醒名稱。", "提示");
        return;
      }

      const nextSeatVal = document.getElementById("srNextSeat").value.trim();
      const daysVal = document.getElementById("srScheduleDays").value.trim();
      const payload = {
        title,
        content: document.getElementById("srContent").value.trim(),
        mode: document.getElementById("srMode").value,
        send_format: document.getElementById("srSendFormat").value || "text",
        count_per_time: parseInt(document.getElementById("srCountPerTime").value, 10) || 1,
        schedule_time: document.getElementById("srScheduleTime").value,
        seat_min: parseInt(document.getElementById("srSeatMin").value, 10) || 1,
        seat_max: parseInt(document.getElementById("srSeatMax").value, 10) || 45,
        exclude_seats: document.getElementById("srExcludeSeats").value.trim(),
        next_seat: nextSeatVal ? parseInt(nextSeatVal, 10) : undefined,
        schedule_days: daysVal,
        is_active: document.getElementById("srIsActive").value === "1" ? 1 : 0
      };

      const btn = document.getElementById("srSubmitBtn");
      btn.disabled = true;
      btn.innerText = "儲存中...";

      try {
        const url = id ? `/api/seat-reminders/${id}` : '/api/seat-reminders';
        const method = id ? 'PUT' : 'POST';
        const res = await fetch(url, {
          method,
          headers: getAdminHeaders(),
          body: JSON.stringify(payload)
        });
        const json = await res.json();
        if (json.success) {
          closeSeatReminderFormModal();
          await loadSeatRemindersList();
          showActionDone(json.message || "座號提醒設定已儲存。", { label: "設定成功" });
        } else {
          await customAlert("儲存失敗：" + (json.error || "未知錯誤"), "儲存失敗");
        }
      } catch (err) {
        await customAlert("網路連線錯誤，請確認後端服務運作中。", "連線錯誤");
      } finally {
        btn.disabled = false;
        btn.innerText = "儲存提醒設定";
      }
    }
    window.handleSaveSeatReminder = handleSaveSeatReminder;

    async function promptSetNextSeat(id, title, currentNext, min, max) {
      const input = await customPrompt(
        `請輸入「${title}」下一次排定要從幾號開始（有效範圍：${min} ~ ${max} 號）：`,
        String(currentNext || min || 1),
        "設定起始座號"
      );
      if (input === null) return;
      const val = parseInt(String(input).trim(), 10);
      if (isNaN(val) || val < min || val > max) {
        await customAlert(`請輸入 ${min} 至 ${max} 之間的有效座號。`, "輸入錯誤");
        return;
      }

      try {
        const res = await fetch(`/api/seat-reminders/${id}/next-seat`, {
          method: 'POST',
          headers: getAdminHeaders(),
          body: JSON.stringify({ nextSeat: val })
        });
        const json = await res.json();
        if (json.success) {
          await loadSeatRemindersList();
          showActionDone(json.message || `已將「${title}」下次起始座號設定為 ${val} 號。`, { label: "設定完成" });
        } else {
          await customAlert("設定失敗：" + (json.error || "未知錯誤"), "失敗");
        }
      } catch (e) {
        await customAlert("伺服器連線錯誤。", "連線錯誤");
      }
    }
    window.promptSetNextSeat = promptSetNextSeat;

    async function triggerSeatReminderPrompt(id) {
      const item = loadedSeatReminders.find(r => r.id == id);
      if (!item) return;

      const manualInput = await customPrompt(
        `即將為「${item.title}」執行排號。\n\n如欲【自訂指定座號】（例如讓 1 號在本週期再當一次值日生），請輸入座號（例：1）；\n若欲【依系統規則自動排定】，請直接點選確認。`,
        "",
        "即刻排定 / 抽籤"
      );
      if (manualInput === null) return;

      let manualSeats = null;
      if (manualInput && String(manualInput).trim() !== '') {
        const parsed = parseInt(String(manualInput).trim(), 10);
        if (isNaN(parsed) || parsed < (item.seat_min || 1) || parsed > (item.seat_max || 45)) {
          await customAlert(`請輸入 ${item.seat_min || 1} 至 ${item.seat_max || 45} 之間的有效座號。`, "座號錯誤");
          return;
        }
        manualSeats = [parsed];
      }

      const targetDesc = manualSeats ? `指定 ${manualSeats[0]} 號` : '系統自動排定號碼';
      const sendLine = await customConfirm(
        `即將以【${targetDesc}】執行「${item.title}」。\n\n是否要【同步推播卡片訊息至 LINE 群組】？\n\n點選「確認」立即發送推播至 LINE\n點選「取消」則僅在系統內更新號碼不推播。`,
        "推播確認"
      );

      try {
        const res = await fetch(`/api/seat-reminders/${id}/trigger`, {
          method: 'POST',
          headers: getAdminHeaders(),
          body: JSON.stringify({ sendLine, manualSeats })
        });
        const json = await res.json();
        if (json.success) {
          await loadSeatRemindersList();
          const assignedStr = json.data.assignedList.map(a => a.label).join('、');
          showActionDone(
            `最新排定號碼：${assignedStr}${sendLine ? '（已推播至 LINE 群組）' : ''}`,
            { label: "排定結果" }
          );
        } else {
          await customAlert("排定失敗：" + (json.error || "未知錯誤"), "失敗");
        }
      } catch (e) {
        await customAlert("伺服器連線錯誤。", "連線錯誤");
      }
    }
    window.triggerSeatReminderPrompt = triggerSeatReminderPrompt;

    async function handleResetSeatReminder(id) {
      const item = loadedSeatReminders.find(r => r.id == id);
      const title = item ? item.title : "";
      const ok = await customConfirm(`確認要重置「${title}」的輪替/抽籤進度紀錄嗎？\n\n重置後，依序輪替將從起始座號重新開始；循環抽籤將清空已抽過名單。`, "重置確認");
      if (!ok) return;

      try {
        const res = await fetch(`/api/seat-reminders/${id}/reset`, {
          method: 'POST',
          headers: getAdminHeaders()
        });
        const json = await res.json();
        if (json.success) {
          await loadSeatRemindersList();
          showActionDone("進度已重置完成。", { label: "重置成功" });
        } else {
          await customAlert("重置失敗：" + (json.error || "未知錯誤"), "失敗");
        }
      } catch (e) {
        await customAlert("伺服器連線錯誤。", "連線錯誤");
      }
    }
    window.handleResetSeatReminder = handleResetSeatReminder;

    async function handleDeleteSeatReminder(id, title) {
      const ok = await customConfirm(`確認要刪除「${title}」這項座號提醒嗎？\n\n刪除後排程將自動停止且無法復原。`, "刪除確認");
      if (!ok) return;

      try {
        const res = await fetch(`/api/seat-reminders/${id}`, {
          method: 'DELETE',
          headers: getAdminHeaders()
        });
        const json = await res.json();
        if (json.success) {
          await loadSeatRemindersList();
          showActionDone("已刪除該座號提醒。", { label: "刪除成功" });
        } else {
          await customAlert("刪除失敗：" + (json.error || "未知錯誤"), "失敗");
        }
      } catch (e) {
        await customAlert("伺服器連線錯誤。", "連線錯誤");
      }
    }
    window.handleDeleteSeatReminder = handleDeleteSeatReminder;

    // --- AI 智慧解析課堂事項 ---
    let aiParsedTasks = [];

    function initOrResetAiTurnstile() {
      currentTurnstileToken = "";
      const container = document.getElementById("aiTurnstileContainer");
      if (!container) return;
      container.classList.remove("turnstile-verified");

      if (window.turnstile) {
        try {
          if (turnstileWidgetId !== null) {
            window.turnstile.reset(turnstileWidgetId);
          } else {
            turnstileWidgetId = window.turnstile.render("#aiTurnstileContainer", {
              sitekey: currentTurnstileSiteKey || "1x00000000000000000000AA",
              theme: "light",
              callback: function (token) {
                currentTurnstileToken = token;
                const c = document.getElementById("aiTurnstileContainer");
                if (c) c.classList.add("turnstile-verified");
              },
              "expired-callback": function () {
                currentTurnstileToken = "";
                const c = document.getElementById("aiTurnstileContainer");
                if (c) c.classList.remove("turnstile-verified");
              },
              "error-callback": function () {
                currentTurnstileToken = "";
                const c = document.getElementById("aiTurnstileContainer");
                if (c) c.classList.remove("turnstile-verified");
              }
            });
          }
        } catch (err) {
          console.error("Turnstile 初始化異常:", err);
        }
      } else {
        let attempts = 0;
        const interval = setInterval(() => {
          attempts++;
          if (window.turnstile) {
            clearInterval(interval);
            initOrResetAiTurnstile();
          } else if (attempts > 30) {
            clearInterval(interval);
          }
        }, 200);
      }
    }

    function openAiImportModal() {
      if (!isUserLoggedIn()) {
        showLoginGate("請先使用 LINE 登入後再使用 AI 解析加入功能。");
        return;
      }
      const modalEl = document.getElementById("aiImportModal");
      const contentEl = document.getElementById("aiImportModalContent");
      modalEl.classList.remove("is-closing");
      contentEl.classList.remove("is-closing");
      contentEl.style.animation = 'none';
      contentEl.offsetHeight; // trigger reflow
      contentEl.style.animation = '';
      modalEl.style.display = "flex";

      backToAiInput();
      setTimeout(initOrResetAiTurnstile, 50);
    }
    window.openAiImportModal = openAiImportModal;

    function closeAiImportModal() {
      const modalEl = document.getElementById("aiImportModal");
      const contentEl = document.getElementById("aiImportModalContent");
      modalEl.classList.add("is-closing");
      contentEl.classList.add("is-closing");
      // 關閉時釋放附件的 base64，避免佔用記憶體
      if (typeof clearAiAttachments === 'function') clearAiAttachments();
      setTimeout(() => {
        modalEl.style.display = "none";
        modalEl.classList.remove("is-closing");
        contentEl.classList.remove("is-closing");
      }, 180);
    }
    window.closeAiImportModal = closeAiImportModal;

    document.getElementById("aiImportModal").onclick = (e) => {
      if (e.target.id === "aiImportModal") closeAiImportModal();
    };

    /* ===== 貢獻分數與排行榜 ===== */
    // 貢獻分數對應的類別（與後端 CATEGORY_POINTS 一致）
    const CONTRIB_POINTS = { exam: 3, homework: 2, bring: 2, course: 1, other: 1 };

    function contribPointsFor(category) {
      return CONTRIB_POINTS[category] || 1;
    }

    // 去除姓名中既有的座號前綴 (如「13號 林祺倫」)
    // 舊資料把座號寫進了 author.name，顯示時又會另外加上座號，造成座號重複出現兩次。
    function stripSeatPrefix(name) {
      return String(name || '').replace(/^\s*\d{1,3}\s*號\s*/, '').trim();
    }
    window.stripSeatPrefix = stripSeatPrefix;

    // 貢獻分數增加動畫：黑底白字卡片 + 分數滾動 + 飛出星芒 (首頁風格)
    let contribBurstLock = false;
    function showContribBurst(points, opts) {
      opts = opts || {};
      const pts = Number(points) || 0;
      if (pts <= 0) return;
      if (!window.anime || typeof anime.animate !== 'function') {
        // 無動畫函式庫時退化為純提示
        showUndoToast(`貢獻分數 +${pts}`);
        return;
      }
      // 連續快速新增時避免動畫重疊過多
      if (contribBurstLock) return;
      contribBurstLock = true;

      let layer = document.getElementById("contribBurstLayer");
      if (!layer) {
        layer = document.createElement("div");
        layer.id = "contribBurstLayer";
        document.body.appendChild(layer);
      }

      const burst = document.createElement("div");
      burst.className = "contrib-burst";

      const flash = document.createElement("div");
      flash.className = "contrib-flash";
      burst.appendChild(flash);

      // 星芒圖示 (星形，無 emoji)
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("class", "contrib-burst-icon");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("fill", "currentColor");
      icon.innerHTML = '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>';
      burst.appendChild(icon);

      const text = document.createElement("div");
      text.className = "contrib-burst-text";

      const label = document.createElement("div");
      label.className = "contrib-burst-label";
      label.textContent = opts.label || "貢獻分數增加";
      text.appendChild(label);

      const value = document.createElement("div");
      value.className = "contrib-burst-value";
      value.textContent = "+0";
      text.appendChild(value);

      if (opts.name) {
        const nameEl = document.createElement("div");
        nameEl.className = "contrib-burst-name";
        nameEl.textContent = opts.name;
        text.appendChild(nameEl);
      }

      burst.appendChild(text);
      layer.appendChild(burst);

      // 飛出星芒
      const sparkCount = 10;
      for (let i = 0; i < sparkCount; i++) {
        const spark = document.createElement("div");
        spark.className = "contrib-spark";
        burst.appendChild(spark);
        const angle = (Math.PI * 2 * i) / sparkCount + (Math.random() - 0.5) * 0.5;
        const dist = 80 + Math.random() * 70;
        const dx = Math.cos(angle) * dist;
        const dy = Math.sin(angle) * dist * 0.55;
        anime.animate(spark, {
          translateX: [0, dx],
          translateY: [0, dy],
          scale: [0.5, 0],
          rotate: [0, (Math.random() > 0.5 ? 1 : -1) * (90 + Math.random() * 120)],
          opacity: [1, 0],
          duration: 720,
          delay: 90 + i * 8,
          ease: 'outExpo',
        });
      }

      // 卡片彈入
      anime.animate(burst, {
        scale: [0.7, 1],
        opacity: [0, 1],
        duration: 480,
        ease: 'outBack',
      });

      // 微光閃爍
      anime.animate(flash, {
        opacity: [0, 1, 0],
        duration: 620,
        ease: 'inOutQuad',
      });

      // 星芒圖標跳動
      anime.animate(icon, {
        scale: [0.6, 1.25, 1],
        rotate: ['0deg', '18deg', '0deg'],
        duration: 620,
        ease: 'outBack',
      });

      // 分數滾動計數
      const counter = { v: 0 };
      anime.animate(counter, {
        v: pts,
        duration: 900,
        delay: 180,
        ease: 'outExpo',
        onUpdate: () => {
          value.textContent = `+${Math.round(counter.v)}`;
        },
      });

      // 自動消失
      anime.animate(burst, {
        opacity: [1, 0],
        scale: [1, 0.92],
        delay: 1500,
        duration: 420,
        ease: 'outQuad',
        onComplete: () => {
          burst.remove();
          contribBurstLock = false;
        },
      });
    }
    window.showContribBurst = showContribBurst;

    // 回收貢獻分數：事項刪除後收回該筆積分。
    // 必須在待辦事項存檔完成「之後」才送出，否則存檔時的自動記分會先把分數補回來。
    function revokeContribScores(items) {
      const list = (Array.isArray(items) ? items : [items]).filter(it => it && it.author && String(it.author.userId || '').trim());
      if (!list.length) return Promise.resolve(0);
      return flushTodos().then(() => fetch('/api/contributions/revoke', {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ items: list })
      }).then(r => r.json()).then(json => {
        return (json && json.data && json.data.removed) || 0;
      }).catch(err => {
        console.warn('回收貢獻分數失敗:', err);
        return 0;
      }));
    }
    window.revokeContribScores = revokeContribScores;

    // 一般動作完成回饋：黑框卡片彈入 + 勾選圖示 (首頁風格)，取代成功類 alert/toast 的視覺回饋
    let actionDoneLock = false;
    function showActionDone(msg, opts) {
      opts = opts || {};
      if (!msg) return;
      if (!window.anime || typeof anime.animate !== 'function') {
        showUndoToast(msg);
        return;
      }
      if (actionDoneLock) return;
      actionDoneLock = true;

      let layer = document.getElementById("contribBurstLayer");
      if (!layer) {
        layer = document.createElement("div");
        layer.id = "contribBurstLayer";
        document.body.appendChild(layer);
      }

      const card = document.createElement("div");
      card.className = "contrib-burst";
      // 成功以勾選圖示呈現
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("class", "contrib-burst-icon");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("fill", "none");
      icon.setAttribute("stroke", "currentColor");
      icon.setAttribute("stroke-width", "3");
      icon.setAttribute("stroke-linecap", "round");
      icon.setAttribute("stroke-linejoin", "round");
      icon.innerHTML = opts.icon || '<polyline points="20 6 9 17 4 12"/>';
      card.appendChild(icon);

      const text = document.createElement("div");
      text.className = "contrib-burst-text";
      const label = document.createElement("div");
      label.className = "contrib-burst-label";
      label.textContent = opts.label || "完成";
      text.appendChild(label);
      const body = document.createElement("div");
      body.className = "contrib-burst-name";
      body.textContent = msg;
      text.appendChild(body);
      card.appendChild(text);
      layer.appendChild(card);

      // 勾選圖示描邊動畫
      anime.animate(icon, {
        scale: [0.4, 1.15, 1],
        rotate: ['-20deg', '0deg'],
        duration: 520,
        ease: 'outBack',
      });

      // 卡片彈入
      anime.animate(card, {
        scale: [0.85, 1],
        opacity: [0, 1],
        duration: 420,
        ease: 'outBack',
      });

      // 自動消失
      anime.animate(card, {
        opacity: [1, 0],
        scale: [1, 0.94],
        delay: 1300,
        duration: 380,
        ease: 'outQuad',
        onComplete: () => {
          card.remove();
          actionDoneLock = false;
        },
      });
    }
    window.showActionDone = showActionDone;

    /* ===== 貢獻分數排行榜 ===== */
    const lbState = { data: null, tab: 'week', loading: false };

    function lbEscape(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function lbDisplayName(row) {
      const base = row.name && String(row.name).trim() ? String(row.name).trim() : '班級成員';
      return base.length > 8 ? base.slice(0, 8) + '…' : base;
    }

    function lbSeatHtml(row) {
      return (row.seatNumber != null && row.seatNumber !== '')
        ? `<span class="lb-seat">${lbEscape(row.seatNumber)}號</span>`
        : '';
    }

    function LbAnim() {
      return (typeof window !== 'undefined' && window.anime && typeof anime.animate === 'function');
    }

    // 數字滾動計數動畫 (anime.js)；無 anime 時直接寫入終值
    function lbCountUp(el, endVal, dur) {
      if (!el) return;
      endVal = Number(endVal) || 0;
      if (!LbAnim()) { el.textContent = String(endVal); return; }
      const state = { v: 0 };
      anime.animate(state, {
        v: endVal,
        duration: dur || 900,
        ease: 'outExpo',
        onUpdate: () => { el.textContent = String(Math.round(state.v)); }
      });
    }

    function openLeaderboardModal() {
      const modalEl = document.getElementById("leaderboardModal");
      const contentEl = document.getElementById("leaderboardModalContent");
      modalEl.classList.remove("is-closing");
      contentEl.classList.remove("is-closing");
      contentEl.style.animation = 'none';
      modalEl.offsetHeight; // trigger reflow
      contentEl.style.animation = '';
      modalEl.style.display = "flex";
      loadLeaderboard();
    }
    window.openLeaderboardModal = openLeaderboardModal;

    function closeLeaderboardModal() {
      const modalEl = document.getElementById("leaderboardModal");
      const contentEl = document.getElementById("leaderboardModalContent");
      modalEl.classList.add("is-closing");
      contentEl.classList.add("is-closing");
      setTimeout(() => {
        modalEl.style.display = "none";
        modalEl.classList.remove("is-closing");
        contentEl.classList.remove("is-closing");
      }, 180);
    }
    window.closeLeaderboardModal = closeLeaderboardModal;

    document.getElementById("leaderboardModal").onclick = (e) => {
      if (e.target.id === "leaderboardModal") closeLeaderboardModal();
    };

    async function loadLeaderboard() {
      if (lbState.loading) return;
      lbState.loading = true;
      const loadingEl = document.getElementById("lbLoading");
      const errorEl = document.getElementById("lbError");
      const contentEl = document.getElementById("lbContent");
      if (loadingEl) loadingEl.style.display = '';
      if (errorEl) errorEl.style.display = 'none';
      if (contentEl) contentEl.style.display = 'none';
      try {
        const res = await fetch('/api/leaderboard', { headers: { 'Cache-Control': 'no-cache' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (!json.success || !json.data) throw new Error('回傳格式錯誤');
        lbState.data = json.data;
        if (loadingEl) loadingEl.style.display = 'none';
        if (contentEl) contentEl.style.display = '';
        renderLeaderboard();
      } catch (err) {
        console.warn('[Leaderboard] 載入失敗:', err.message);
        if (loadingEl) loadingEl.style.display = 'none';
        if (contentEl) {
          contentEl.style.display = '';
          const errorEl2 = document.getElementById("lbError");
          if (errorEl2) {
            errorEl2.style.display = '';
            errorEl2.textContent = '排行榜載入失敗，請稍後再試。';
          }
        }
      } finally {
        lbState.loading = false;
      }
    }

    function setLbTab(tab) {
      if (!lbState.data || (tab !== 'week' && tab !== 'all')) return;
      if (lbState.tab === tab) return;
      lbState.tab = tab;
      document.getElementById("lbTabWeek").classList.toggle('is-active', tab === 'week');
      document.getElementById("lbTabAll").classList.toggle('is-active', tab === 'all');
      // 切換時先淡出再重繪，避免閃跳
      const contentEl = document.getElementById("lbContent");
      if (contentEl && LbAnim()) {
        anime.animate(contentEl, { opacity: [0.25, 1], duration: 320, ease: 'outQuad' });
      }
      renderLeaderboard();
    }
    window.setLbTab = setLbTab;

    function renderLeaderboard() {
      const data = lbState.data;
      if (!data) return;
      const isWeek = lbState.tab === 'week';
      const list = isWeek ? (data.week.list || []) : (data.all.list || []);
      const meta = data.meta || {};

      const subtitle = document.getElementById("lbSubtitle");
      if (subtitle && data.week) {
        subtitle.textContent = `${data.week.label}（${data.week.rangeLabel}）・全班共 ${meta.totalTasks} 筆事項`;
      }

      // 本週無資料時，仍保留統計資訊
      renderLbPodium(list.slice(0, 3));
      renderLbList(list);
      renderLbMyRank(list, isWeek);
    }

    function renderLbPodium(podiumData) {
      const podEl = document.getElementById("lbPodium");
      if (!podEl) return;
      if (podiumData.length === 0) {
        podEl.innerHTML = '';
        return;
      }
      const cards = podiumData.map((row) => {
        const r = row.rank;
        const orderCls = r === 1 ? 'order-1' : r === 2 ? 'order-2' : 'order-3';
        const goldCls = r === 1 ? 'lb-first' : '';
        const meCls = lbIsMe(row) ? 'is-me' : '';
        return `
          <div class="lb-podium-col ${orderCls} ${meCls}" data-podium>
            <div class="lb-podium-card r${r} ${goldCls}">
              <span class="lb-podium-rank">TOP ${r}</span>
              <div class="lb-podium-name">${lbEscape(lbDisplayName(row))}</div>
              <div class="lb-podium-seat">${row.seatNumber != null ? lbEscape(row.seatNumber) + '號' : ''}&nbsp;</div>
              <div class="lb-podium-pts" data-countup>0</div>
              <div class="lb-podium-pts-label">分數</div>
            </div>
          </div>`;
      });
      podEl.innerHTML = cards.join('');
      lbAnimatePodium(podEl.querySelectorAll('[data-podium]'), podiumData);
    }

    function lbAnimatePodium(cols, list) {
      if (!cols || !cols.length) return;
      if (!LbAnim()) {
        cols.forEach((col, i) => {
          const cup = col.querySelector('[data-countup]');
          const row = list[i];
          if (cup && row) cup.textContent = String(row.points || 0);
        });
        return;
      }
      // 前三名依序彈出
      anime.animate(cols, {
        translateY: [26, 0],
        opacity: [0, 1],
        scale: [0.92, 1],
        delay: anime.stagger(90),
        duration: 520,
        ease: 'outBack'
      });
      // 分數滾動計數
      cols.forEach((col, i) => {
        const row = list[i];
        if (!row) return;
        const cup = col.querySelector('[data-countup]');
        if (cup) lbCountUp(cup, row.points, 800);
      });
    }

    function renderLbList(fullList) {
      const listEl = document.getElementById("lbList");
      if (!listEl) return;
      // 清單顯示全部名次（前 3 名也一併列出，方便一覽）
      if (!fullList || fullList.length === 0) {
        listEl.innerHTML = `<div class="lb-empty">本週尚無登記事項，快在群組 @威寶 貼訊息登記吧！</div>`;
        return;
      }
      const maxPoints = Math.max.apply(null, fullList.map(r => Number(r.points) || 0)) || 1;
      const html = fullList.map((row) => {
        const meCls = lbIsMe(row) ? 'is-me' : '';
        return `
          <div class="lb-row ${meCls}" data-lbrow>
            ${rankBadgeHtml(row.rank)}
            <div class="lb-user">
              ${lbSeatHtml(row)}
              <span class="lb-name">${lbEscape(lbDisplayName(row))}${lbIsMe(row) ? '（我）' : ''}</span>
            </div>
            <span class="lb-pts"><span data-countup>0</span><span class="lb-pts-unit"> 分</span></span>
            <div class="lb-bar-wrap">
              <div class="lb-bar"><div class="lb-bar-fill" data-bar style="width:0%"></div></div>
            </div>
          </div>`;
      }).join('');
      listEl.innerHTML = html;
      lbAnimateRows(listEl.querySelectorAll('[data-lbrow]'), fullList);
    }

    function rankBadgeHtml(rank) {
      return `<span class="lb-rank-badge">${lbEscape(String(rank))}</span>`;
    }

    function lbAnimateRows(rows, list) {
      if (!rows || !rows.length) return;
      const maxPts = Math.max.apply(null, list.map(r => Number(r.points) || 0)) || 1;
      if (!LbAnim()) {
        rows.forEach((row, i) => {
          const entry = list[i];
          if (!entry) return;
          const cup = row.querySelector('[data-countup]');
          if (cup) cup.textContent = String(entry.points || 0);
          const bar = row.querySelector('[data-bar]');
          if (bar) bar.style.width = Math.round(((Number(entry.points) || 0) / maxPts) * 100) + '%';
        });
        return;
      }
      // 整列錯落滑入
      anime.animate(rows, {
        translateX: [18, 0],
        opacity: [0, 1],
        delay: anime.stagger(55),
        duration: 450,
        ease: 'outCubic'
      });
      // 分數與橫條動畫
      rows.forEach((row, i) => {
        const entry = list[i];
        if (!entry) return;
        const cup = row.querySelector('[data-countup]');
        const bar = row.querySelector('[data-bar]');
        const pts = Number(entry.points) || 0;
        if (cup) lbCountUp(cup, pts, 700 + i * 30);
        if (bar) {
          const pct = Math.min(100, Math.max(0, Math.round((pts / maxPts) * 100)));
          bar.style.width = pct + '%';
          bar.style.transformOrigin = 'left center';
          bar.style.willChange = 'transform';
          anime.animate(bar, {
            scaleX: [0, 1],
            duration: 800 + i * 30,
            delay: 120 + i * 40,
            ease: 'outExpo'
          });
        }
      });
    }

    function lbIsMe(row) {
      const me = currentUser || {};
      return !!(me.userId && row && String(row.userId) === String(me.userId));
    }

    function renderLbMyRank(list, isWeek) {
      const el = document.getElementById("lbMyRank");
      if (!el) return;
      const me = currentUser || {};
      if (!me.userId) { el.style.display = 'none'; el.innerHTML = ''; return; }
      const myRow = (list || []).find(r => String(r.userId) === String(me.userId));
      if (!myRow) {
        el.style.display = '';
        el.innerHTML = `<div style="display:flex; justify-content:space-between; width:100%;">
          <span>你還沒有貢獻紀錄</span><span>在群組 @威寶 登記事項即可獲得分數</span></div>`;
        return;
      }
      el.innerHTML = `<div style="display:flex; justify-content:space-between; width:100%;">
        <span>我的排名：第 ${myRow.rank} 名</span>
        <span>${lbEscape(myRow.name || '')} ・ ${myRow.points} 分（${myRow.taskCount} 筆）</span></div>`;
      el.style.display = '';
    }

    function backToAiInput() {
      const stepInput = document.getElementById("aiStepInput");
      const stepConfirm = document.getElementById("aiStepConfirm");
      const typingRow = document.getElementById("weibaoTypingRow");
      if (stepInput) stepInput.style.display = "block";
      if (stepConfirm) stepConfirm.style.display = "none";
      if (typingRow) typingRow.style.display = "none";
      initOrResetAiTurnstile();
      const rawInput = document.getElementById("aiRawMessageInput");
      if (rawInput) {
        rawInput.focus();
      }
    }
    window.backToAiInput = backToAiInput;

    function fillWeibaoSamplePrompt(promptText) {
      const rawInput = document.getElementById("aiRawMessageInput");
      if (!rawInput) return;
      rawInput.value = promptText;
      updateAiCharCounter();
      rawInput.focus();
      const chatMessages = document.getElementById("weibaoChatMessages");
      if (chatMessages) {
        chatMessages.scrollTo({ top: chatMessages.scrollHeight, behavior: 'smooth' });
      }
    }
    window.fillWeibaoSamplePrompt = fillWeibaoSamplePrompt;

    function triggerAiAttachClick() {
      const attachInput = document.getElementById("aiAttachInput");
      if (attachInput) attachInput.click();
    }
    window.triggerAiAttachClick = triggerAiAttachClick;

    function updateAiCharCounter() {
      const el = document.getElementById("aiRawMessageInput");
      const counter = document.getElementById("aiCharCounter");
      if (!el || !counter) return;
      const len = el.value.length;
      counter.innerText = `${len} / 500 字`;
      if (len >= 500) {
        counter.style.color = '#ef4444';
      } else if (len >= 450) {
        counter.style.color = '#f59e0b';
      } else {
        counter.style.color = '#64748b';
      }
    }
    window.updateAiCharCounter = updateAiCharCounter;

    /* ===== AI 附件上傳 (圖片 / PDF) ===== */
    // 限制值與後端 normalizeAttachments 一致；後端仍會重新驗證，前端僅為即時回饋
    const AI_ATTACH_MAX_COUNT = 3;
    const AI_ATTACH_MAX_BYTES = 5 * 1024 * 1024;
    const AI_ATTACH_MAX_TOTAL = 10 * 1024 * 1024;
    const AI_ATTACH_MIME = [
      'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/gif',
      'application/pdf'
    ];
    // 待送出附件：{ id, file, mimeType, name, size, dataUrl }
    let aiAttachments = [];

    function formatBytes(n) {
      if (n < 1024) return `${n} B`;
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
      return `${(n / 1024 / 1024).toFixed(1)} MB`;
    }

    function aiAttachTotalBytes() {
      return aiAttachments.reduce((sum, a) => sum + (a.size || 0), 0);
    }

    function updateAiAttachCounter() {
      const counter = document.getElementById("aiAttachCounter");
      if (!counter) return;
      counter.innerText = `${aiAttachments.length} / ${AI_ATTACH_MAX_COUNT} 個`;
      counter.style.color = aiAttachments.length >= AI_ATTACH_MAX_COUNT ? '#ef4444' : '#64748b';
    }

    function renderAiAttachList() {
      const listEl = document.getElementById("aiAttachList");
      if (!listEl) return;
      listEl.innerHTML = '';
      listEl.style.display = aiAttachments.length > 0 ? 'flex' : 'none';
      const attachCounter = document.getElementById("aiAttachCounter");
      if (attachCounter) attachCounter.style.display = aiAttachments.length > 0 ? 'inline-block' : 'none';
      updateAiAttachCounter();

      aiAttachments.forEach((att) => {
        const row = document.createElement("div");
        row.className = "ai-attach-item";

        // 預覽縮圖 (PDF 顯示標籤)
        let thumbHtml;
        if (att.mimeType === 'application/pdf') {
          thumbHtml = `<div class="ai-attach-thumb">PDF</div>`;
        } else {
          thumbHtml = `<img class="ai-attach-thumb" src="${att.dataUrl}" alt="${escapeHtml(att.name)}">`;
        }

        const info = document.createElement("div");
        info.className = "ai-attach-info";
        const nameEl = document.createElement("div");
        nameEl.className = "ai-attach-name";
        nameEl.textContent = att.name;
        nameEl.title = att.name;
        const metaEl = document.createElement("div");
        metaEl.className = "ai-attach-meta";
        metaEl.textContent = `${att.mimeType} ｜ ${formatBytes(att.size)}`;
        info.appendChild(nameEl);
        info.appendChild(metaEl);

        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "ai-attach-remove";
        removeBtn.innerHTML = "&times;";
        removeBtn.title = "移除此附件";
        removeBtn.setAttribute("aria-label", `移除 ${att.name}`);
        removeBtn.onclick = () => removeAiAttachment(att.id);

        row.innerHTML = thumbHtml;
        row.appendChild(info);
        row.appendChild(removeBtn);
        listEl.appendChild(row);

        // 逐張淡入滑入動畫
        if (window.anime && typeof anime.animate === 'function') {
          anime.animate(row, {
            opacity: [0, 1],
            translateX: [-12, 0],
            duration: 260,
            ease: 'outQuad',
          });
        }
      });
    }

    function removeAiAttachment(id) {
      aiAttachments = aiAttachments.filter(a => a.id !== id);
      renderAiAttachList();
    }

    // 將 File 讀成 base64，帶入待送附件陣列
    function acceptAiFiles(fileList) {
      const files = Array.from(fileList || []);
      if (!files.length) return;

      const rejected = [];
      const accepted = [];

      for (const file of files) {
        const mimeType = (file.type || '').toLowerCase();

        if (!AI_ATTACH_MIME.includes(mimeType)) {
          rejected.push(`${file.name}：不支援的格式`);
          continue;
        }
        if (aiAttachments.length + accepted.length >= AI_ATTACH_MAX_COUNT) {
          rejected.push(`${file.name}：超過 ${AI_ATTACH_MAX_COUNT} 個上限`);
          continue;
        }
        if (file.size > AI_ATTACH_MAX_BYTES) {
          rejected.push(`${file.name}：超過單檔 5MB`);
          continue;
        }
        const projectedTotal = aiAttachTotalBytes()
          + accepted.reduce((s, f) => s + f.size, 0) + file.size;
        if (projectedTotal > AI_ATTACH_MAX_TOTAL) {
          rejected.push(`${file.name}：附件總量超過 10MB`);
          continue;
        }
        accepted.push(file);
      }

      if (!accepted.length) {
        if (rejected.length) {
          customAlert(`以下檔案無法加入：\n${rejected.join('\n')}`, "無法上傳");
        }
        return;
      }

      let remaining = accepted.length;
      let failed = 0;
      accepted.forEach((file) => {
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || '');
          const base64 = dataUrl.split(',')[1] || '';
          if (!base64) {
            failed++;
          } else {
            aiAttachments.push({
              id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              name: file.name || '未命名檔案',
              size: file.size,
              mimeType: (file.type || '').toLowerCase(),
              dataUrl,
              base64,
            });
          }
          remaining--;
          if (remaining === 0) {
            renderAiAttachList();
            const msgs = [];
            if (rejected.length) msgs.push(...rejected);
            if (failed) msgs.push(`有 ${failed} 個檔案讀取失敗`);
            if (msgs.length) customAlert(`以下檔案無法加入：\n${msgs.join('\n')}`, "無法上傳");
          }
        };
        reader.onerror = () => {
          failed++;
          remaining--;
          if (remaining === 0) {
            renderAiAttachList();
            const msgs = [...rejected];
            if (failed) msgs.push(`有 ${failed} 個檔案讀取失敗`);
            if (msgs.length) customAlert(`以下檔案無法加入：\n${msgs.join('\n')}`, "無法上傳");
          }
        };
        reader.readAsDataURL(file);
      });
    }

    function handleAiAttachChange(fileList) {
      acceptAiFiles(fileList);
      // 清空 input，允許重複選同一個檔案
      const input = document.getElementById("aiAttachInput");
      if (input) input.value = '';
    }
    window.handleAiAttachChange = handleAiAttachChange;

    function clearAiAttachments() {
      aiAttachments = [];
      renderAiAttachList();
    }
    window.clearAiAttachments = clearAiAttachments;

    // 拖放上傳
    (function initAiAttachDropzone() {
      const dz = document.getElementById("aiAttachDropzone");
      if (!dz) return;
      ['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dz.classList.add('is-dragover');
      }));
      ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dz.classList.remove('is-dragover');
      }));
      dz.addEventListener('drop', (e) => {
        if (e.dataTransfer && e.dataTransfer.files) acceptAiFiles(e.dataTransfer.files);
      });
    })();

    async function startAiParse() {
      if (!isUserLoggedIn()) {
        showLoginGate("請先使用 LINE 登入後再進行 AI 解析。");
        return;
      }
      const inputEl = document.getElementById("aiRawMessageInput") || document.getElementById("aiRawTextInput");
      const text = (inputEl ? inputEl.value : "").trim();
      // 文字與附件至少要有一項
      if (!text && aiAttachments.length === 0) {
        await customAlert("請貼上要解析的訊息文字，或上傳課表／聯絡簿照片！", "提示");
        return;
      }
      if (text.length > 500) {
        await customAlert("文字長度超過 500 字限制，請縮減內容後再試。", "超過字數限制");
        return;
      }

      // 檢查 Cloudflare Turnstile 人機驗證
      let token = currentTurnstileToken;
      if (!token && window.turnstile && turnstileWidgetId !== null) {
        token = window.turnstile.getResponse(turnstileWidgetId);
      }
      if (!token) {
        await customAlert("請先完成 Cloudflare 人機驗證！", "驗證提示");
        return;
      }

      const parseBtn = document.getElementById("btnStartAiParse") || document.getElementById("aiParseBtn");
      let originalHtml = "";
      if (parseBtn) {
        originalHtml = parseBtn.innerHTML;
        parseBtn.disabled = true;
      }

      // 渲染使用者對話氣泡
      const userRow = document.getElementById("weibaoUserMsgRow");
      const userBubble = document.getElementById("weibaoUserMsgBubble");
      const typingRow = document.getElementById("weibaoTypingRow");
      const stepConfirm = document.getElementById("aiStepConfirm");
      const chatMessages = document.getElementById("weibaoChatMessages");
      const currentAttachments = [...aiAttachments];

      if (userBubble && userRow) {
        let userHtml = '';
        if (text) {
          userHtml += `<div style="white-space:pre-wrap; word-break:break-word;">${escapeHtml(text)}</div>`;
        }
        if (currentAttachments.length > 0) {
          userHtml += `<div style="display:flex; flex-wrap:wrap; gap:4px; margin-top:${text ? '6px' : '0'};">`;
          currentAttachments.forEach(att => {
            userHtml += `<span style="font-size:11px; padding:2px 6px; background:#fff; border:1px solid #000; color:#000; font-family:inherit;">[附件] ${escapeHtml(att.name)}</span>`;
          });
          userHtml += `</div>`;
        }
        userBubble.innerHTML = userHtml;
        userRow.style.display = "flex";
      }

      // 顯示威寶思考中動畫，並隱藏舊的確認卡片
      if (typingRow) typingRow.style.display = "flex";
      if (stepConfirm) stepConfirm.style.display = "none";

      if (chatMessages) {
        setTimeout(() => {
          chatMessages.scrollTo({ top: chatMessages.scrollHeight, behavior: 'smooth' });
        }, 30);
      }

      // 清空輸入框
      if (inputEl) {
        inputEl.value = '';
        updateAiCharCounter();
      }

      try {
        const res = await fetch('/api/ai/parse-tasks', {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            message: text,
            text: text,
            turnstileToken: token,
            // 只送出必要欄位，不傳 dataUrl 避免重複傳輸
            attachments: currentAttachments.map(a => ({ mimeType: a.mimeType, data: a.base64 }))
          })
        });

        if (res.status === 401 || res.status === 403) {
          if (typingRow) typingRow.style.display = "none";
          const errJson = await res.json().catch(() => ({}));
          if (errJson && errJson.error && errJson.error.includes("Cloudflare")) {
            await customAlert(errJson.error, "驗證失敗");
            if (window.turnstile && turnstileWidgetId !== null) {
              window.turnstile.reset(turnstileWidgetId);
              currentTurnstileToken = "";
            }
            return;
          }
          showLoginGate("登入已失效，請重新登入後再使用 AI 解析。");
          return;
        }

        const json = await res.json();
        if (!json.success) {
          if (typingRow) typingRow.style.display = "none";
          if (json.code === 'MISSING_API_KEY' || (json.error && json.error.includes('API Key'))) {
            await customAlert("尚未設定 Google Gemini API Key。\n請於伺服器環境變數中設定 GEMINI_API_KEY。", "需要設定 API Key");
          } else {
            await customAlert("AI 解析失敗：" + (json.error || "未知錯誤"), "解析錯誤");
          }
          if (window.turnstile && turnstileWidgetId !== null) {
            window.turnstile.reset(turnstileWidgetId);
            currentTurnstileToken = "";
          }
          return;
        }

        const tasks = json.data?.tasks || json.tasks || [];
        if (!tasks.length) {
          if (typingRow) typingRow.style.display = "none";
          await customAlert(
            currentAttachments.length
              ? "AI 未從這些檔案中解析出具體的課堂待辦事項，請確認照片是否清晰、內容完整，或補充文字說明。"
              : "AI 未在該段文字中解析出具體的課堂待辦事項，請檢查文字內容或補充資訊。",
            "未解析出事項"
          );
          if (window.turnstile && turnstileWidgetId !== null) {
            window.turnstile.reset(turnstileWidgetId);
            currentTurnstileToken = "";
          }
          return;
        }

        aiParsedTasks = tasks.map((t, idx) => ({
          ...t,
          _id: 'task_' + idx,
          selected: true
        }));

        renderAiConfirmList(json.summary || json.data?.summary);
        if (typingRow) typingRow.style.display = "none";
        if (stepConfirm) {
          stepConfirm.style.display = "flex";
          if (chatMessages) {
            setTimeout(() => {
              chatMessages.scrollTo({ top: chatMessages.scrollHeight, behavior: 'smooth' });
            }, 60);
          }
        }
        // 附件僅供本次解析使用，解析完成後即釋放 base64 記憶體
        clearAiAttachments();
      } catch (e) {
        if (typingRow) typingRow.style.display = "none";
        console.error("AI parse error:", e);
        await customAlert("無法連線至伺服器或網路錯誤：" + (e.message || "請稍後再試"), "連線失敗");
      } finally {
        if (parseBtn) {
          parseBtn.disabled = false;
          parseBtn.innerHTML = originalHtml || `
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <line x1="22" y1="2" x2="11" y2="13"/>
              <polygon points="22 2 15 22 11 13 2 9 22 2"/>
            </svg>`;
        }
        if (window.turnstile && turnstileWidgetId !== null) {
          try {
            window.turnstile.reset(turnstileWidgetId);
          } catch (_) { }
        }
        currentTurnstileToken = "";
      }
    }
    window.startAiParse = startAiParse;

    // 支援 Enter 送出訊息、Shift+Enter 換行
    (function initWeibaoChatInputListener() {
      const input = document.getElementById("aiRawMessageInput");
      if (!input) return;
      input.addEventListener("keydown", function(e) {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          startAiParse();
        }
      });
    })();

    function getAllScheduleSlots() {
      const slots = [];
      document.querySelectorAll(".slot-cell").forEach(cell => {
        const slot = cell.getAttribute("data-slot");
        if (!slot) return;
        const [pStr, dStr] = slot.split("-");
        const p = parseInt(pStr, 10);
        const d = parseInt(dStr, 10);
        const subj = cell.querySelector(".slot-content")?.innerText.replace(/\n/g, "") || (p === 9 ? "其他事項" : "課堂");
        const pName = p === 9 ? "其他事項" : (periodNames[p] || `第${p}節`);
        const dayName = ["", "週一", "週二", "週三", "週四", "週五"][d] || `週${d}`;
        slots.push({ slot, p, d, subj, pName, dayName, label: p === 9 ? `${dayName} 其他事項 (非課堂)` : `${dayName} ${pName} (${subj})` });
      });
      const map = new Map();
      slots.forEach(s => {
        if (!map.has(s.slot)) map.set(s.slot, s);
      });
      return Array.from(map.values()).sort((a, b) => {
        if (a.d !== b.d) return a.d - b.d;
        return a.p - b.p;
      });
    }

    function renderAiConfirmList(customSummary) {
      const container = document.getElementById("aiTasksListContainer") || document.getElementById("aiTasksList");
      const summaryEl = document.getElementById("aiParseSummary") || document.getElementById("aiConfirmStats");
      const confirmBtn = document.getElementById("btnConfirmAiAdd") || document.getElementById("aiConfirmAddBtn");
      if (!container) return;

      container.innerHTML = "";
      const allSlots = getAllScheduleSlots();

      const catConfig = {
        exam: { name: '考試', color: '#DC2626', bg: '#FEE2E2' },
        homework: { name: '作業', color: '#D97706', bg: '#FEF3C7' },
        bring: { name: '帶東西', color: '#059669', bg: '#D1FAE5' },
        other: { name: '事項', color: '#475569', bg: '#F1F5F9' }
      };

      aiParsedTasks.forEach((item) => {
        const fullKey = item.full_key || `w${item.week_num || item.week}_${item.slot_key}`;
        const existingList = todosData[fullKey] || [];
        const dupCheck = isTaskDuplicate(item.task_text || item.content || item.text, existingList);
        const isDup = dupCheck.isDuplicate;

        // 初次偵測到重複時自動取消勾選
        if (item._userToggled !== true && isDup) {
          item.selected = false;
        }

        const card = document.createElement("div");
        card.className = "ai-task-card" + (item.selected ? " selected" : "");
        card.id = `ai_card_${item._id}`;

        const curCat = catConfig[item.category] || catConfig.other;

        let slotOptionsHtml = "";
        allSlots.forEach(s => {
          const isSelected = (s.slot === item.slot_key);
          slotOptionsHtml += `<option value="${s.slot}" data-day="${s.d}" data-period="${s.p}" data-subj="${escapeHtml(s.subj)}" ${isSelected ? 'selected' : ''}>${escapeHtml(s.label)}</option>`;
        });

        const dupWarningHtml = isDup ? `
        <div style="background:#fffbeb; color:#b45309; border:1px solid #fde68a; padding:5px 9px; border-radius:4px; font-size:12px; font-weight:700; margin-bottom:8px; display:flex; align-items:center; gap:5px;">
          <span>該項目/時段已存在類似事項：「${escapeHtml(dupCheck.matchedItem.text)}」(已自動取消勾選)</span>
        </div>
      ` : '';

        // 清理預設填入文字，避免殘留 [考] 等標籤
        const cleanContent = cleanTaskText(item.task_text || item.content || item.text || '', item.category);

        card.innerHTML = `
        <div style="display:flex; align-items:flex-start; gap:10px;">
          <input type="checkbox" id="chk_${item._id}" ${item.selected ? 'checked' : ''} style="width:18px; height:18px; margin-top:3px; cursor:pointer;" onchange="toggleAiTaskSelect('${item._id}')" />
          <div style="flex:1; min-width:0;">
            ${dupWarningHtml}
            <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:6px; margin-bottom:8px;">
              <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                <span class="ai-date-badge" style="background:#e0e7ff; color:#3730a3;">${escapeHtml(item.date || '')} (${escapeHtml(item.day_name || '')}) 第${item.week_num || item.week}週</span>
                <span class="ai-date-badge" style="background:${curCat.bg}; color:${curCat.color}; font-weight:700;">${curCat.name}</span>
              </div>
              <div style="display:flex; align-items:center; gap:4px;">
                <button type="button" class="sec-btn" style="padding:2px 8px; font-size:11px;" onclick="cycleAiTaskCategory('${item._id}')" title="點擊切換類別 (考/作/帶/一般)">切換類別</button>
              </div>
            </div>

            <div style="margin-bottom:8px;">
              <label style="font-size:12px; font-weight:600; color:#334155; display:block; margin-bottom:3px;">安排至課程或項目：</label>
              <select class="ai-slot-selector" id="slot_${item._id}" onchange="updateAiTaskSlot('${item._id}', this)">
                ${slotOptionsHtml}
              </select>
            </div>

            <div>
              <label style="font-size:12px; font-weight:600; color:#334155; display:block; margin-bottom:3px;">事項內容 (確認或編輯修正)：</label>
              <input type="text" class="input-text" id="text_${item._id}" value="${escapeHtml(cleanContent)}" style="width:100%; box-sizing:border-box; padding:6px 10px; font-size:13px; font-weight:500;" oninput="updateAiTaskText('${item._id}', this.value)" />
            </div>

            ${item.original_text ? `<div style="font-size:11px; color:#64748b; margin-top:4px; font-style:italic;">原文擷取: "${escapeHtml(item.original_text)}"</div>` : ''}
          </div>
        </div>
      `;
        container.appendChild(card);
      });

      const selectedCount = aiParsedTasks.filter(t => t.selected).length;
      if (summaryEl) {
        summaryEl.innerText = customSummary || `已成功解析出 ${aiParsedTasks.length} 項事項 (已選取 ${selectedCount} 項)，請確認或微調後加入課表：`;
      }
      if (confirmBtn) {
        confirmBtn.innerHTML = `確認加入課表 (${selectedCount} 項)`;
        confirmBtn.disabled = selectedCount === 0;
      }
    }

    function toggleAiTaskSelect(id) {
      const item = aiParsedTasks.find(t => t._id === id);
      if (!item) return;
      item._userToggled = true;
      item.selected = !item.selected;
      const card = document.getElementById(`ai_card_${id}`);
      if (card) {
        if (item.selected) card.classList.add("selected");
        else card.classList.remove("selected");
      }
      const chk = document.getElementById(`chk_${id}`);
      if (chk) chk.checked = item.selected;

      const selectedCount = aiParsedTasks.filter(t => t.selected).length;
      const summaryEl = document.getElementById("aiParseSummary") || document.getElementById("aiConfirmStats");
      const confirmBtn = document.getElementById("btnConfirmAiAdd") || document.getElementById("aiConfirmAddBtn");
      if (summaryEl) {
        summaryEl.innerText = `已解析出 ${aiParsedTasks.length} 項事項 (已選取 ${selectedCount} 項)，請確認或微調後加入課表：`;
      }
      if (confirmBtn) {
        confirmBtn.innerHTML = `確認加入課表 (${selectedCount} 項)`;
        confirmBtn.disabled = selectedCount === 0;
      }
    }
    window.toggleAiTaskSelect = toggleAiTaskSelect;

    function toggleSelectAllAiTasks() {
      const allSelected = aiParsedTasks.every(t => t.selected);
      aiParsedTasks.forEach(t => {
        t._userToggled = true;
        t.selected = !allSelected;
      });
      renderAiConfirmList();
    }
    window.toggleSelectAllAiTasks = toggleSelectAllAiTasks;

    function cycleAiTaskCategory(id) {
      const item = aiParsedTasks.find(t => t._id === id);
      if (!item) return;
      const cats = ['exam', 'homework', 'bring', 'other'];
      const curIdx = cats.indexOf(item.category);
      const nextIdx = (curIdx + 1) % cats.length;
      item.category = cats[nextIdx];
      renderAiConfirmList();
    }
    window.cycleAiTaskCategory = cycleAiTaskCategory;

    function updateAiTaskSlot(id, selectEl) {
      const item = aiParsedTasks.find(t => t._id === id);
      if (!item) return;
      const opt = selectEl.options[selectEl.selectedIndex];
      item.slot_key = selectEl.value;
      item.period_num = parseInt(opt.getAttribute("data-period"), 10);
      item.subject = opt.getAttribute("data-subj") || item.subject;
      item.full_key = `w${item.week_num || item.week}_${item.slot_key}`;
      delete item._userToggled; // 切換時段/項目後重新判斷重複狀態
      renderAiConfirmList();
    }
    window.updateAiTaskSlot = updateAiTaskSlot;

    function updateAiTaskText(id, text) {
      const item = aiParsedTasks.find(t => t._id === id);
      if (item) {
        item.task_text = text;
        item.content = text;
        item.text = text;
      }
    }
    window.updateAiTaskText = updateAiTaskText;

    async function confirmAiTasksAdd() {
      if (!isUserLoggedIn()) {
        showLoginGate("請先登入後再儲存事項。");
        return;
      }

      const chosen = aiParsedTasks.filter(t => t.selected);
      if (!chosen.length) {
        await customAlert("請至少勾選一項要加入的事項！", "提示");
        return;
      }

      const confirmBtn = document.getElementById("btnConfirmAiAdd") || document.getElementById("aiConfirmAddBtn");
      if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.innerText = "加入中...";
      }

      try {
        const nowIso = new Date().toISOString();
        const authorObj = {
          name: currentUser.displayName || currentUser.name || "使用者",
          userId: currentUser.userId || "",
          pictureUrl: currentUser.pictureUrl || ""
        };

        // 正則過濾任何 Emoji 表情符號
        const cleanNoEmoji = (str) => {
          return (str || '').replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '').trim();
        };

        let addedCount = 0;
        let skippedCount = 0;
        let addedPoints = 0;

        chosen.forEach(item => {
          const fullKey = item.full_key || `w${item.week_num || item.week}_${item.slot_key}`;
          if (!todosData[fullKey]) {
            todosData[fullKey] = [];
          }

          let rawText = cleanNoEmoji(item.task_text || item.content || item.text || "");
          rawText = cleanTaskText(rawText, item.category);

          // 寫入前再次防呆檢查是否重複
          const dupCheck = isTaskDuplicate(rawText, todosData[fullKey]);
          if (dupCheck.isDuplicate) {
            skippedCount++;
            return;
          }

          let tagPrefix = "";
          if (item.category === 'exam') tagPrefix = "[考試] ";
          else if (item.category === 'homework') tagPrefix = "[作業] ";
          else if (item.category === 'bring') tagPrefix = "[帶東西] ";

          const finalTaskText = tagPrefix ? (tagPrefix + rawText) : rawText;

          todosData[fullKey].push({
            text: finalTaskText,
            category: item.category,
            done: false,
            author: authorObj,
            createdAt: nowIso
          });
          addedCount++;
          addedPoints += contribPointsFor(item.category);
        });

        saveTodos();
        updateWeekView();
        closeAiImportModal();

        // 貢獻分數增加動畫（累加本批所有事項的分數；無 userId 時後端不計分，故不顯示）
        if (addedPoints > 0 && String(authorObj.userId || "").trim()) {
          try {
            showContribBurst(addedPoints, {
              label: addedCount > 1 ? `貢獻分數增加（${addedCount} 項）` : "貢獻分數增加",
              name: authorObj.name
            });
          } catch (e) {
            // 動畫失敗不影響主要流程
          }
        }

        if (addedCount > 0 && skippedCount > 0) {
          showUndoToast(`已加入 ${addedCount} 項事項（略過 ${skippedCount} 項重複）`);
        } else if (addedCount > 0) {
          showUndoToast(`已將 ${addedCount} 項事項加入課表`);
        } else {
          await customAlert(`所選事項在該時段/項目中皆已存在，未重複加入。`, "略過重複事項");
        }
      } catch (e) {
        console.error("Add AI tasks error:", e);
        await customAlert("加入事項時發生錯誤，請稍後再試。", "錯誤");
      } finally {
        if (confirmBtn) {
          confirmBtn.disabled = false;
          confirmBtn.innerText = `確認加入課表 (${chosen.length} 項)`;
        }
      }
    }
    window.confirmAiTasksAdd = confirmAiTasksAdd;

    try { updateWeekView(); } catch (e) { console.error(e); }
    try { syncWithServer(); } catch (e) { console.error(e); }

    // ── 首次進入功能介紹引導 ──
    (function initOnboarding() {
      const ONBOARDING_KEY = 'ckhs_onboarding_done_v1';
      if (localStorage.getItem(ONBOARDING_KEY)) return;

      const steps = [
        {
          icon: '<svg viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
          title: '查看全班課表',
          desc: '左右滑動或點選上方「<  >」切換週次，點擊課表格子即可查看該節課的待辦事項與考試提醒。'
        },
        {
          icon: '<svg viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
          title: '新增待辦事項',
          desc: '點擊任意課表格子，在彈出視窗中輸入事項內容（考試、作業、帶東西等），全班同學皆可即時看到。需先登入 LINE 帳號。'
        },
        {
          icon: '<svg viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
          title: 'LINE 自動提醒',
          desc: '系統每天下午自動將明日課表與事項推播至 LINE 群組，以 Flex Message 卡片呈現，考試、作業、帶東西分色標示。'
        },
        {
          icon: '<svg viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
          title: 'AI 貼上快速匯入',
          desc: '點下方工具列「AI 貼上」按鈕，直接貼上班級群組訊息，AI 自動解析考試、作業、帶東西等事項並批次加入課表。'
        }
      ];

      let currentStep = 0;
      const overlay = document.getElementById('onboardingOverlay');
      const body = document.getElementById('onboardingBody');
      const stepText = document.getElementById('onboardingStepText');
      const dotsEl = document.getElementById('onboardingDots');
      const nextBtn = document.getElementById('onboardingNextBtn');
      const skipBtn = document.getElementById('onboardingSkipBtn');

      function renderStep() {
        const s = steps[currentStep];
        body.innerHTML = `
        <div class="onboarding-icon">${s.icon}</div>
        <div class="onboarding-title">${s.title}</div>
        <div class="onboarding-desc">${s.desc}</div>
      `;
        stepText.textContent = `${currentStep + 1} / ${steps.length}`;
        dotsEl.innerHTML = steps.map((_, i) =>
          `<div class="onboarding-dot${i === currentStep ? ' active' : ''}"></div>`
        ).join('');
        nextBtn.textContent = currentStep === steps.length - 1 ? '開始使用' : '下一步';
      }

      function closeOnboarding() {
        localStorage.setItem(ONBOARDING_KEY, '1');
        overlay.style.display = 'none';
      }

      nextBtn.addEventListener('click', () => {
        if (currentStep < steps.length - 1) {
          currentStep++;
          renderStep();
        } else {
          closeOnboarding();
        }
      });

      skipBtn.addEventListener('click', closeOnboarding);
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeOnboarding();
      });

      window.triggerOnboardingIfNeed = function() {
        if (!isUserLoggedIn()) return;
        if (localStorage.getItem(ONBOARDING_KEY)) return;
        renderStep();
        overlay.style.display = 'flex';
      };

      // 嚴格限制：僅在已登入時才自動展示功能導覽，未登入前絕對不彈出
      if (isUserLoggedIn()) {
        window.triggerOnboardingIfNeed();
      }
    })();

    // --- 進入網站時要求輸入座號 ---
    (function initSeatCheck() {
      const seatInput = document.getElementById("seatNumberInput");
      if (seatInput) {
        seatInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            handleSeatSubmit();
          }
        });
      }
      const currentSeat = getSeatNumber();
      if (!currentSeat) {
        if (isUserLoggedIn()) {
          setTimeout(() => {
            promptSeatNumber(false);
          }, 150);
        }
      } else {
        updateSeatUI();
      }
    })();

    // 初始化 LIFF 驗證 (失敗時僅紀錄警告，不重設使用者已登入身分)
    initLiff().catch(err => {
      console.warn("initLiff 執行異常:", err);
    });

    // 註冊 Service Worker 支援離線快取
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(err => {
          console.warn('[SW] 註冊失敗:', err);
        });
      });
    }