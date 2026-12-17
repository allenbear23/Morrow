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
        badgeEl.style.background = "var(--bg-secondary)";
        badgeEl.style.color = "var(--text-primary)";
        badgeEl.style.borderColor = "var(--border-primary)";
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
        badgeEl.style.background = "var(--button-primary-bg)";
        badgeEl.style.color = "var(--button-primary-fg)";
        badgeEl.style.borderColor = "var(--border-primary)";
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
      const adminToolbarBtn = document.getElementById("tbAdminBtn");
      if (adminToolbarBtn) adminToolbarBtn.style.display = isCurrentUserAdmin() ? "" : "none";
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
          if (typeof loadTodayDuties === 'function') {
            loadTodayDuties().catch(() => {});
          }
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
          if (typeof loadTodayDuties === 'function') {
            loadTodayDuties().catch(() => {});
          }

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

          // 若Mo聊天室開啟中且鍵盤彈出，自動滾動對話歷史到底部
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

      if (nameEl) {
        nameEl.innerText = isUserLoggedIn() ? currentName : "訪客 (未登入)";
      }
      if (roleBadge) {
        if (!isUserLoggedIn()) {
          roleBadge.innerText = "未登入";
          roleBadge.style.background = "var(--bg-secondary)";
          roleBadge.style.color = "var(--text-secondary)";
        } else if (isCurrentUserAdmin()) {
          roleBadge.innerText = "管理員";
          roleBadge.style.background = "var(--button-primary-bg)";
          roleBadge.style.color = "var(--button-primary-fg)";
        } else {
          roleBadge.innerText = "已登入";
          roleBadge.style.background = "var(--button-primary-bg)";
          roleBadge.style.color = "var(--button-primary-fg)";
        }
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

      const adminEntryBox = document.getElementById("adminPortalEntryBox");
      const adminPortalBtn = document.getElementById("goToAdminPortalBtn");
      const adminStatusBadge = document.getElementById("adminPortalStatusBadge");
      if (adminEntryBox) {
        adminEntryBox.style.display = "block";
        const isAdmin = isCurrentUserAdmin();
        if (isAdmin) {
          if (adminStatusBadge) {
            adminStatusBadge.innerText = "已授權管理員";
            adminStatusBadge.style.background = "var(--button-primary-bg)";
            adminStatusBadge.style.color = "var(--button-primary-fg)";
          }
          if (adminPortalBtn) {
            const token = getSessionToken();
            adminPortalBtn.innerText = "開啟系統與推播管理後台";
            adminPortalBtn.className = "add-btn";
            adminPortalBtn.style.background = "var(--button-clay-bg)";
            adminPortalBtn.style.color = "var(--button-clay-fg)";
            adminPortalBtn.href = token ? ("/admin?admin_token=" + encodeURIComponent(token)) : "/admin";
          }
        } else {
          if (adminStatusBadge) {
            adminStatusBadge.innerText = "需管理員權限";
            adminStatusBadge.style.background = "var(--bg-secondary)";
            adminStatusBadge.style.color = "var(--text-secondary)";
          }
          if (adminPortalBtn) {
            adminPortalBtn.innerText = "管理員登入 / 進入管理後台";
            adminPortalBtn.className = "sec-btn";
            adminPortalBtn.style.background = "var(--button-secondary-bg)";
            adminPortalBtn.style.color = "var(--button-secondary-fg)";
            adminPortalBtn.href = "#";
          }
        }
      }
    }
    window.updateProfileSettingsTabUI = updateProfileSettingsTabUI;

    async function handleAdminPortalClick(event) {
      if (event) event.preventDefault();
      const token = getSessionToken();

      // 若前端已是管理員，直接導向 /admin
      if (isCurrentUserAdmin()) {
        const dest = token ? ("/admin?admin_token=" + encodeURIComponent(token)) : "/admin";
        window.location.href = dest;
        return;
      }

      // 若有 Session Token，向伺服器驗證是否已為管理員
      if (token) {
        try {
          const res = await fetch('/api/auth/check-admin', {
            headers: { 'Authorization': `Bearer ${token}` }
          });
          const json = await res.json();
          if (json && json.isAdmin) {
            setIsAdmin(true);
            updateProfileSettingsTabUI();
            window.location.href = "/admin?admin_token=" + encodeURIComponent(token);
            return;
          }
        } catch (e) { }
      }

      // 尚未取得管理員授權：提示輸入管理員金鑰 (ADMIN_KEY)
      const key = await customPrompt("此頁面僅供管理員使用。\n請輸入管理員金鑰 (ADMIN_KEY) 登入：", "", "管理員登入驗證");
      if (!key) return;

      try {
        const res = await fetch('/api/auth/login-admin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            adminKey: key.trim(),
            customName: currentUser ? (currentUser.displayName || currentUser.name) : '管理員'
          })
        });
        const json = await res.json();
        if (json.success && json.sessionToken) {
          setSessionToken(json.sessionToken);
          setIsAdmin(true);
          updateUserUI();
          updateProfileSettingsTabUI();
          await customAlert("管理員金鑰驗證成功，即將前往管理頁面。", "驗證通過");
          window.location.href = "/admin?admin_token=" + encodeURIComponent(json.sessionToken);
        } else {
          await customAlert("驗證失敗：" + (json.error || "金鑰不正確"), "存取拒絕");
        }
      } catch (err) {
        await customAlert("連線錯誤：" + err.message, "錯誤");
      }
    }
    window.handleAdminPortalClick = handleAdminPortalClick;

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

      const statusSummary = document.getElementById("statusSummary");
      if (statusSummary) {
        statusSummary.innerText = isCurrentUserAdmin()
          ? "個人帳號與座號設定（管理員）"
          : "個人帳號與班級座號設定";
      }

      // 背景向伺服器同步管理員最新權限狀態
      const token = getSessionToken();
      if (token) {
        fetch('/api/auth/check-admin', {
          headers: { 'Authorization': `Bearer ${token}` }
        }).then(r => r.json()).then(data => {
          if (data && typeof data.isAdmin === 'boolean') {
            setIsAdmin(data.isAdmin);
            updateProfileSettingsTabUI();
            if (statusSummary) {
              statusSummary.innerText = data.isAdmin
                ? "個人帳號與座號設定（管理員）"
                : "個人帳號與班級座號設定";
            }
          }
        }).catch(() => {});
      }
    }
    window.openSettingsModal = openSettingsModal;

    function closeSettingsModal() {
      const modalEl = document.getElementById("settingsModal");
      const contentEl = document.getElementById("settingsModalContent");
      if (!modalEl || !contentEl) return;
      modalEl.classList.add("is-closing");
      contentEl.classList.add("is-closing");
      setTimeout(() => {
        modalEl.style.display = "none";
        modalEl.classList.remove("is-closing");
        contentEl.classList.remove("is-closing");
      }, 180);
    }
    window.closeSettingsModal = closeSettingsModal;

    const settingsModalBackdrop = document.getElementById("settingsModal");
    if (settingsModalBackdrop) {
      settingsModalBackdrop.onclick = (e) => {
        if (e.target.id === "settingsModal") closeSettingsModal();
      };
    }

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
        listEl.innerHTML = `<div class="lb-empty">本週尚無登記事項，快在群組 @Mo 貼訊息登記吧！</div>`;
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
          <span>你還沒有貢獻紀錄</span><span>在群組 @Mo 登記事項即可獲得分數</span></div>`;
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
        counter.style.color = 'var(--danger)';
      } else if (len >= 450) {
        counter.style.color = 'var(--warning)';
      } else {
        counter.style.color = 'var(--text-tertiary)';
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
      counter.style.color = aiAttachments.length >= AI_ATTACH_MAX_COUNT ? 'var(--danger)' : 'var(--text-tertiary)';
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
            userHtml += `<span style="font-size:11px; padding:2px 6px; background:var(--bg-raised); border:1px solid var(--border-primary); color:var(--text-primary); font-family:inherit;">[附件] ${escapeHtml(att.name)}</span>`;
          });
          userHtml += `</div>`;
        }
        userBubble.innerHTML = userHtml;
        userRow.style.display = "flex";
      }

      // 顯示Mo思考中動畫，並隱藏舊的確認卡片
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
        exam: { name: '考試', color: 'var(--danger)', bg: 'color-mix(in srgb, var(--danger) 14%, transparent)' },
        homework: { name: '作業', color: 'var(--warning)', bg: 'color-mix(in srgb, var(--warning) 14%, transparent)' },
        bring: { name: '帶東西', color: 'var(--success)', bg: 'color-mix(in srgb, var(--success) 14%, transparent)' },
        other: { name: '事項', color: 'var(--text-secondary)', bg: 'var(--bg-secondary)' }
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
        <div style="background:var(--tomorrow-tint); color:var(--warning); border:1px solid color-mix(in srgb, var(--warning) 14%, transparent); padding:5px 9px; border-radius:4px; font-size:12px; font-weight:700; margin-bottom:8px; display:flex; align-items:center; gap:5px;">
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
                <span class="ai-date-badge" style="background:color-mix(in srgb, var(--clay) 14%, transparent); color:var(--clay-interactive);">${escapeHtml(item.date || '')} (${escapeHtml(item.day_name || '')}) 第${item.week_num || item.week}週</span>
                <span class="ai-date-badge" style="background:${curCat.bg}; color:${curCat.color}; font-weight:700;">${curCat.name}</span>
              </div>
              <div style="display:flex; align-items:center; gap:4px;">
                <button type="button" class="sec-btn" style="padding:2px 8px; font-size:11px;" onclick="cycleAiTaskCategory('${item._id}')" title="點擊切換類別 (考/作/帶/一般)">切換類別</button>
              </div>
            </div>

            <div style="margin-bottom:8px;">
              <label style="font-size:12px; font-weight:600; color:var(--text-secondary); display:block; margin-bottom:3px;">安排至課程或項目：</label>
              <select class="ai-slot-selector" id="slot_${item._id}" onchange="updateAiTaskSlot('${item._id}', this)">
                ${slotOptionsHtml}
              </select>
            </div>

            <div>
              <label style="font-size:12px; font-weight:600; color:var(--text-secondary); display:block; margin-bottom:3px;">事項內容 (確認或編輯修正)：</label>
              <input type="text" class="input-text" id="text_${item._id}" value="${escapeHtml(cleanContent)}" style="width:100%; box-sizing:border-box; padding:6px 10px; font-size:13px; font-weight:500;" oninput="updateAiTaskText('${item._id}', this.value)" />
            </div>

            ${item.original_text ? `<div style="font-size:11px; color:var(--text-tertiary); margin-top:4px; font-style:italic;">原文擷取: "${escapeHtml(item.original_text)}"</div>` : ''}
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

    // ── 載入並渲染主頁今日輪值 ──
    async function loadTodayDuties() {
      const banner = document.getElementById('todayDutyBar');
      const itemsContainer = document.getElementById('todayDutyItems');
      if (!banner || !itemsContainer) return;

      try {
        const res = await fetch(`/api/duties/today?_t=${Date.now()}`, { cache: 'no-store' });
        const json = await res.json();
        if (!json || !json.success || !Array.isArray(json.data) || json.data.length === 0) {
          const now = new Date();
          const day = now.getDay();
          const isWeekend = (day === 0 || day === 6);
          itemsContainer.innerHTML = `<span class="duty-tag-empty">${isWeekend ? '週末無排定輪值' : '本日無排定輪值'}</span>`;
          banner.style.display = 'flex';
          return;
        }

        const duties = json.data;
        const html = duties.map(d => {
          const namesStr = (d.assignedList && d.assignedList.length > 0)
            ? d.assignedList.map(a => a.name ? `${a.seat} 號 ${a.name}` : `${a.seat} 號`).join('、')
            : (d.pickedSeats && d.pickedSeats.length > 0 ? d.pickedSeats.map(s => `${s} 號`).join('、') : '未排定');

          return `
            <div class="duty-tag">
              <span class="duty-tag-title">${escapeHtml(d.title)}:</span>
              <span class="duty-tag-names">${escapeHtml(namesStr)}</span>
            </div>
          `;
        }).join('');

        itemsContainer.innerHTML = html;
        banner.style.display = 'flex';
      } catch (err) {
        console.warn('載入今日輪值失敗:', err);
      }
    }
    window.loadTodayDuties = loadTodayDuties;

    try { updateWeekView(); } catch (e) { console.error(e); }
    try { syncWithServer(); } catch (e) { console.error(e); }
    try { loadTodayDuties(); } catch (e) { console.error(e); }

    // ── 首次進入功能介紹引導 ──
    (function initOnboarding() {
      const ONBOARDING_KEY = 'ckhs_onboarding_done_v1';
      if (localStorage.getItem(ONBOARDING_KEY)) return;

      const steps = [
        {
          icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
          title: '查看全班課表',
          desc: '左右滑動或點選上方「<  >」切換週次，點擊課表格子即可查看該節課的待辦事項與考試提醒。'
        },
        {
          icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
          title: '新增待辦事項',
          desc: '點擊任意課表格子，在彈出視窗中輸入事項內容（考試、作業、帶東西等），全班同學皆可即時看到。需先登入 LINE 帳號。'
        },
        {
          icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
          title: 'LINE 自動提醒',
          desc: '系統每天下午自動將明日課表與事項推播至 LINE 群組，以 Flex Message 卡片呈現，考試、作業、帶東西分色標示。'
        },
        {
          icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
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