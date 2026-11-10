(function () {
  'use strict';

  // 取得認證 Token (支援 URL 參數、localStorage、sessionStorage)
  function getAdminToken() {
    const urlParams = new URLSearchParams(window.location.search);
    const urlToken = urlParams.get('admin_token');
    if (urlToken) {
      try {
        localStorage.setItem("ckhs_session_token", urlToken);
        sessionStorage.setItem("ckhs_session_token", urlToken);
      } catch (e) {}
      // 清除網址列中的 token 參數避免外洩
      const cleanUrl = window.location.pathname;
      window.history.replaceState({}, document.title, cleanUrl);
      return urlToken;
    }
    return localStorage.getItem("ckhs_session_token") || sessionStorage.getItem("ckhs_session_token") || "";
  }

  function getHeaders() {
    const token = getAdminToken();
    const h = { 'Content-Type': 'application/json' };
    if (token) {
      h['Authorization'] = `Bearer ${token}`;
    }
    return h;
  }

  function escapeHtml(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // 標籤頁切換
  window.switchAdminTab = function (tab) {
    const tabLine = document.getElementById("tabContentLine");
    const tabSeat = document.getElementById("tabContentSeat");
    const btnLine = document.getElementById("tabBtnLine");
    const btnSeat = document.getElementById("tabBtnSeat");

    if (tab === 'seat') {
      tabLine.style.display = "none";
      tabSeat.style.display = "block";
      btnLine.classList.remove("active");
      btnSeat.classList.add("active");
      loadSeatRemindersList();
    } else {
      tabLine.style.display = "block";
      tabSeat.style.display = "none";
      btnLine.classList.add("active");
      btnSeat.classList.remove("active");
    }
  };

  // 登出管理員
  window.handleAdminLogout = async function () {
    if (!confirm("確定要登出管理員帳號嗎？")) return;
    try {
      await fetch('/api/auth/logout', { method: 'POST', headers: getHeaders() });
    } catch (e) {}
    localStorage.removeItem("ckhs_session_token");
    localStorage.removeItem("ckhs_is_admin");
    sessionStorage.removeItem("ckhs_session_token");
    sessionStorage.removeItem("ckhs_is_admin");
    window.location.href = '/';
  };

  // 載入推播額度
  window.fetchAndRenderLineQuota = async function () {
    const badge = document.getElementById("quotaStatusBadge");
    const pBar = document.getElementById("quotaProgressBar");
    const usedText = document.getElementById("quotaUsedText");
    const remText = document.getElementById("quotaRemainingText");
    const limitText = document.getElementById("quotaLimitText");

    try {
      const res = await fetch(`/api/line/quota?_t=${Date.now()}`, { headers: getHeaders() });
      if (res.status === 403) {
        alert("管理員授權失效，請重新登入。");
        window.location.href = '/';
        return;
      }
      const json = await res.json();
      if (json.success && json.data) {
        const d = json.data;
        badge.innerText = d.isUnlimited ? "無上限" : `剩餘 ${d.remaining} 則`;
        usedText.innerText = d.used;
        remText.innerText = d.isUnlimited ? "無限制" : d.remaining;
        limitText.innerText = d.isUnlimited ? "無限制" : d.monthlyLimit;
        const pct = d.isUnlimited ? 0 : Math.min(100, Math.round((d.used / d.monthlyLimit) * 100));
        pBar.style.width = `${pct}%`;
      }
    } catch (e) {
      badge.innerText = "查詢失敗";
    }
  };

  // 載入系統設定
  async function loadSettings() {
    try {
      const res = await fetch(`/api/settings?_t=${Date.now()}`, { headers: getHeaders() });
      if (res.status === 403) {
        alert("需要管理員身分才能存取此頁面。");
        window.location.href = '/';
        return;
      }
      const json = await res.json();
      if (json.success && json.data) {
        const d = json.data;
        document.getElementById("inputRemindTime").value = d.remind_time || "15:00";
        document.getElementById("inputIsActive").value = d.is_active || "1";
        document.getElementById("inputWeatherEnabled").value = (d.weather_enabled !== '0' && d.weather_enabled !== 0) ? "1" : "0";
        document.getElementById("inputWeatherLocation").value = d.weather_location || "臺北市";

        document.getElementById("inputSecondaryBotEnabled").value = d.secondary_bot_enabled === "1" ? "1" : "0";
        document.getElementById("inputSecondaryBotTarget").value = d.secondary_bot_target || "";

        loadGroupsList(d.line_group_id || "");
        loadSecondaryBotGroupsList(d.secondary_bot_target || "");
        checkSecondaryBotStatusUI();
      }
    } catch (e) {
      console.error("載入設定失敗:", e);
    }
    fetchAndRenderLineQuota();
    loadUserList();
    loadPreview();
  }

  // 儲存推播設定
  window.handleSaveSettings = async function (e) {
    e.preventDefault();
    const payload = {
      remind_time: document.getElementById("inputRemindTime").value,
      is_active: document.getElementById("inputIsActive").value,
      weather_enabled: document.getElementById("inputWeatherEnabled").value,
      weather_location: document.getElementById("inputWeatherLocation").value,
      secondary_bot_enabled: document.getElementById("inputSecondaryBotEnabled").value,
      secondary_bot_target: document.getElementById("inputSecondaryBotTarget").value.trim(),
      line_group_id: document.getElementById("groupSelectDropdown").value.trim()
    };

    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify(payload)
      });
      const json = await res.json();
      if (json.success) {
        alert("推播設定已成功儲存！");
        checkSecondaryBotStatusUI();
      } else {
        alert("儲存失敗：" + (json.error || "未知錯誤"));
      }
    } catch (err) {
      alert("連線失敗，請檢查網路。");
    }
  };

  // 群組下拉選單
  async function loadGroupsList(currentVal = "") {
    const sel = document.getElementById("groupSelectDropdown");
    if (!sel) return;
    try {
      const res = await fetch(`/api/groups?_t=${Date.now()}`, { headers: getHeaders() });
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        let html = '<option value="">-- 請選擇推播目標群組 --</option>';
        json.data.forEach(g => {
          const isSel = currentVal && (currentVal === g.group_id);
          html += `<option value="${escapeHtml(g.group_id)}" ${isSel ? 'selected' : ''}>${escapeHtml(g.group_name || g.group_id)}</option>`;
        });
        sel.innerHTML = html;
      }
    } catch (e) {}
  }
  window.onGroupSelectChange = function (val) {};

  // 使用者清單載入
  async function loadUserList() {
    const box = document.getElementById("userListContainer");
    const countEl = document.getElementById("userListCount");
    if (!box) return;
    try {
      const res = await fetch(`/api/users?_t=${Date.now()}`, { headers: getHeaders() });
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        if (countEl) countEl.innerText = `(共 ${json.data.length} 位)`;
        if (json.data.length === 0) {
          box.innerHTML = '<div style="font-size:12px; color:#666; text-align:center; padding:10px;">尚未有已註冊使用者</div>';
          return;
        }
        let html = '';
        json.data.forEach(u => {
          const isAdm = !!u.is_admin;
          const isEnv = !!u.is_env_admin;
          html += `
            <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; border-bottom:1px solid #e2e8f0; font-size:12px;">
              <div>
                <b>${escapeHtml(u.display_name || '未命名')}</b>
                <span style="color:#555; margin-left:4px;">(座號: ${u.seat_number != null ? u.seat_number + '號' : '未設'})</span>
                ${isAdm ? '<span style="background:#000; color:#fff; font-size:10px; padding:1px 4px; margin-left:4px; font-weight:bold;">管理員</span>' : ''}
              </div>
              <div style="display:flex; gap:6px;">
                ${!isEnv ? `<button type="button" class="sec-btn" onclick="toggleAdmin('${escapeHtml(u.user_id)}', ${!isAdm})" style="font-size:11px; padding:2px 8px;">${isAdm ? '取消管理員' : '設為管理員'}</button>` : '<span style="font-size:11px; color:#888;">環境變數</span>'}
                <button type="button" class="sec-btn" onclick="deleteUser('${escapeHtml(u.user_id)}', '${escapeHtml(u.display_name || '此使用者')}')" style="font-size:11px; padding:2px 8px; color:#dc2626; border-color:#dc2626;">刪除</button>
              </div>
            </div>
          `;
        });
        box.innerHTML = html;
      }
    } catch (e) {
      box.innerHTML = '<div style="font-size:12px; color:#dc2626; text-align:center; padding:10px;">載入使用者失敗</div>';
    }
  }

  window.toggleAdmin = async function (uid, makeAdmin) {
    if (!confirm(`確定要${makeAdmin ? '設為' : '移除'}此使用者的管理員權限嗎？`)) return;
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(uid)}/admin`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ isAdmin: makeAdmin })
      });
      const json = await res.json();
      if (json.success) {
        loadUserList();
      } else {
        alert("操作失敗: " + (json.error || "未知錯誤"));
      }
    } catch (e) {
      alert("連線錯誤");
    }
  };

  window.deleteUser = async function (uid, uname) {
    if (!confirm(`確定要刪除使用者「${uname}」嗎？\n刪除後該使用者資料與登入憑證將被移除。`)) return;
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(uid)}`, {
        method: 'DELETE',
        headers: getHeaders()
      });
      const json = await res.json();
      if (json.success) {
        loadUserList();
      } else {
        alert("刪除失敗: " + (json.error || "未知錯誤"));
      }
    } catch (e) {
      alert("連線錯誤");
    }
  };

  window.bindCurrentAdmin = async function () {
    const input = document.getElementById("inputAdminBindUserId");
    const uid = input ? input.value.trim() : "";
    if (!uid) {
      alert("請輸入 LINE User ID (U 開頭)");
      return;
    }
    try {
      const res = await fetch('/api/admin/bind', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ userId: uid })
      });
      const json = await res.json();
      if (json.success) {
        alert("已成功設定管理員！");
        if (input) input.value = "";
        loadUserList();
      } else {
        alert("設定失敗：" + (json.error || "未知錯誤"));
      }
    } catch (e) {
      alert("連線錯誤");
    }
  };

  // 副機器人相關
  let secBotPollTimer = null;

  window.checkSecondaryBotStatusUI = async function () {
    const badge = document.getElementById("secBotStatusBadge");
    if (!badge) return;
    badge.innerText = '檢查中...';
    try {
      const res = await fetch(`/api/secondary-bot/status?_t=${Date.now()}`, { headers: getHeaders() });
      const json = await res.json();
      if (json.success && json.data) {
        if (json.data.online) {
          const name = json.data.user ? json.data.user.displayName : '副帳號';
          badge.innerText = `已就緒 (${name})`;
          badge.style.background = '#fff';
          badge.style.color = '#000';
        } else {
          badge.innerText = '未登入';
          badge.style.color = '#666';
        }
      } else {
        badge.innerText = '離線或無權限';
        badge.style.color = '#dc2626';
      }
    } catch (e) {
      badge.innerText = '無法連線';
      badge.style.color = '#dc2626';
    }
  };

  window.loadSecondaryBotGroupsList = async function (preferredVal = null) {
    const select = document.getElementById("selectSecondaryBotTarget");
    if (!select) return;
    const targetInput = document.getElementById("inputSecondaryBotTarget");
    const currentVal = (preferredVal !== null ? preferredVal : (targetInput ? targetInput.value : "")).trim();
    select.innerHTML = '<option value="">群組載入中...</option>';

    try {
      const res = await fetch(`/api/secondary-bot/groups?_t=${Date.now()}`, { headers: getHeaders() });
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        if (json.data.length === 0) {
          select.innerHTML = '<option value="">-- 副帳號尚未加入任何群組 --</option>';
          return;
        }
        let html = '<option value="">-- 請選擇副帳號所在群組 --</option>';
        let matched = false;
        json.data.forEach(g => {
          const isSel = (currentVal && (currentVal === g.name || currentVal === g.id));
          if (isSel) matched = true;
          html += `<option value="${escapeHtml(g.name)}" ${isSel ? 'selected' : ''}>${escapeHtml(g.name)}</option>`;
        });
        if (currentVal && !matched) {
          html += `<option value="${escapeHtml(currentVal)}" selected>${escapeHtml(currentVal)} (目前設定)</option>`;
        }
        select.innerHTML = html;
      } else {
        select.innerHTML = `<option value="">-- 未取得群組 (${json.error || '未登入'}) --</option>`;
      }
    } catch (e) {
      select.innerHTML = '<option value="">-- 群組載入失敗 --</option>';
    }
  };

  window.onSecondaryBotGroupSelect = function (val) {
    const input = document.getElementById("inputSecondaryBotTarget");
    if (input && val !== undefined) input.value = val;
  };

  window.handleSecondaryBotTestTrigger = async function () {
    const targetInput = document.getElementById("inputSecondaryBotTarget");
    const targetSelect = document.getElementById("selectSecondaryBotTarget");
    const targetVal = (targetInput && targetInput.value.trim()) || (targetSelect && targetSelect.value.trim()) || "";
    if (!targetVal) {
      alert("請先選擇或填寫目標群組名稱。");
      return;
    }
    if (!confirm(`確認要透過副帳號向「${targetVal}」發送課表觸發指令（2.5秒後自動收回）嗎？`)) return;

    try {
      const res = await fetch('/api/secondary-bot/trigger', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ target: targetVal })
      });
      const json = await res.json();
      if (json.success && json.data && !json.data.skipped) {
        alert(json.message || "已成功發送！指令將於 2.5 秒後自動收回。");
      } else {
        alert("發送失敗: " + (json.error || (json.data && json.data.reason) || "未知錯誤"));
      }
    } catch (e) {
      alert("網路連線錯誤");
    }
  };

  window.handleSecondaryBotLogout = async function () {
    if (!confirm("確定要登出副帳號並清除保存的 Token 嗎？")) return;
    try {
      const res = await fetch('/api/secondary-bot/logout', { method: 'POST', headers: getHeaders() });
      const json = await res.json();
      if (json.success) {
        alert("副帳號已成功登出。");
        checkSecondaryBotStatusUI();
      } else {
        alert("登出失敗: " + (json.error || "未知錯誤"));
      }
    } catch (e) {
      alert("網路連線錯誤");
    }
  };

  // 副帳號 QR Code 彈窗
  window.openSecondaryBotQrModal = async function () {
    const modal = document.getElementById("secBotQrModal");
    if (!modal) return;
    modal.style.display = "flex";
    document.getElementById("secBotQrLoading").style.display = "block";
    document.getElementById("secBotQrBox").style.display = "none";
    document.getElementById("secBotQrSuccess").style.display = "none";
    document.getElementById("secBotQrError").style.display = "none";

    await requestSecondaryBotQr(false);
    startSecondaryBotPolling();
  };

  window.closeSecondaryBotQrModal = function () {
    const modal = document.getElementById("secBotQrModal");
    if (modal) modal.style.display = "none";
    if (secBotPollTimer) {
      clearInterval(secBotPollTimer);
      secBotPollTimer = null;
    }
    checkSecondaryBotStatusUI();
  };

  // --- 副帳號測試 @ 標記發送邏輯 ---
  let cachedRosterForMention = [];

  window.openSecondaryBotMentionModal = async function () {
    const modal = document.getElementById("secBotMentionModal");
    if (!modal) return;

    // 自動帶入當前目標群組
    const targetInput = document.getElementById("inputSecondaryBotTarget");
    const targetSelect = document.getElementById("selectSecondaryBotTarget");
    const targetVal = (targetInput && targetInput.value.trim()) || (targetSelect && targetSelect.value.trim()) || "";
    const mentionTargetInput = document.getElementById("secMentionTarget");
    if (mentionTargetInput && targetVal) {
      mentionTargetInput.value = targetVal;
    }

    // 重設提示與回饋
    const feedback = document.getElementById("secMentionFeedback");
    if (feedback) feedback.style.display = "none";
    const btn = document.getElementById("secMentionSubmitBtn");
    if (btn) { btn.disabled = false; btn.innerText = "立即發送測試"; }

    // 載入名冊以供學生選擇
    await loadStudentsForMention();

    modal.style.display = "flex";
  };

  window.closeSecondaryBotMentionModal = function () {
    const modal = document.getElementById("secBotMentionModal");
    if (modal) modal.style.display = "none";
  };

  async function loadStudentsForMention() {
    const sel = document.getElementById("secMentionStudentSelect");
    if (!sel) return;
    try {
      const res = await fetch(`/api/users?_t=${Date.now()}`, { headers: getHeaders() });
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        cachedRosterForMention = json.data;
        let html = '<option value="">-- 請選擇學生 (已顯示 LINE 狀態) --</option>';
        json.data.forEach(u => {
          const seatStr = u.seat_number != null ? `${u.seat_number} 號 ` : '';
          const name = u.display_name || u.real_name || '未命名';
          const hasMid = !!(u.user_id && String(u.user_id).startsWith('U'));
          html += `<option value="${escapeHtml(u.user_id)}" data-name="${escapeHtml(name)}" data-has-mid="${hasMid ? '1' : '0'}">
            ${escapeHtml(seatStr + name)} ${hasMid ? '✓' : '(未綁定LINE)'}
          </option>`;
        });
        sel.innerHTML = html;
      }
    } catch (e) {
      console.warn('載入學生名冊失敗:', e);
    }
  }

  window.onSecMentionTypeChange = function (val) {
    const studentGroup = document.getElementById("secMentionStudentGroup");
    const customGroup = document.getElementById("secMentionCustomGroup");
    if (studentGroup) studentGroup.style.display = val === 'student' ? 'block' : 'none';
    if (customGroup) customGroup.style.display = val === 'custom' ? 'block' : 'none';
  };

  window.onSecMentionStudentSelect = function (uid) {
    const sel = document.getElementById("secMentionStudentSelect");
    const hint = document.getElementById("secMentionStudentHint");
    if (!sel || !hint) return;
    const opt = sel.options[sel.selectedIndex];
    if (!opt || !uid) {
      hint.innerText = '';
      return;
    }
    const hasMid = opt.getAttribute("data-has-mid") === '1';
    if (hasMid) {
      hint.style.color = "#16a34a";
      hint.innerText = `LINE User ID: ${uid} (支援藍字官方 @標註)`;
    } else {
      hint.style.color = "#dc2626";
      hint.innerText = `此帳號非 LINE U 開頭識別碼，將以純文字標註。`;
    }
  };

  window.handleSendSecBotMention = async function (e) {
    if (e) e.preventDefault();
    const target = document.getElementById("secMentionTarget").value.trim();
    const type = document.getElementById("secMentionType").value;
    const message = document.getElementById("secMentionMessage").value.trim();
    const unsendMs = parseInt(document.getElementById("secMentionUnsend").value, 10) || 0;
    const feedback = document.getElementById("secMentionFeedback");
    const btn = document.getElementById("secMentionSubmitBtn");

    if (!target) {
      alert("請輸入目標群組名稱。");
      return;
    }

    let payload = {
      target,
      message,
      unsendAfterMs: unsendMs
    };

    if (type === 'all') {
      payload.mentionType = 'all';
    } else if (type === 'student') {
      const sel = document.getElementById("secMentionStudentSelect");
      const uid = sel.value;
      if (!uid) {
        alert("請選擇要標記的學生。");
        return;
      }
      const opt = sel.options[sel.selectedIndex];
      const name = opt ? opt.getAttribute("data-name") : "同學";
      payload.mentionType = 'user';
      payload.mentionMid = uid;
      payload.mentionName = name;
    } else if (type === 'custom') {
      const mid = document.getElementById("secMentionCustomMid").value.trim();
      const name = document.getElementById("secMentionCustomName").value.trim() || "同學";
      if (!mid || !mid.startsWith("U")) {
        alert("請輸入有效的 LINE User ID (U 開頭)");
        return;
      }
      payload.mentionType = 'user';
      payload.mentionMid = mid;
      payload.mentionName = name;
    }

    if (btn) { btn.disabled = true; btn.innerText = "正在由副帳號發送..."; }
    if (feedback) {
      feedback.style.display = "block";
      feedback.style.color = "#000";
      feedback.innerText = "發送中，請稍候...";
    }

    try {
      const res = await fetch('/api/secondary-bot/send', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify(payload)
      });
      const json = await res.json();
      if (json.success) {
        if (feedback) {
          feedback.style.color = "#16a34a";
          feedback.innerText = `發送成功！\n目標: ${target}\n訊息 ID: ${json.data?.messageId || '已發送'}${unsendMs > 0 ? ` (${unsendMs/1000} 秒後將自動收回)` : ''}`;
        }
      } else {
        if (feedback) {
          feedback.style.color = "#dc2626";
          feedback.innerText = `發送失敗：${json.error || '未知錯誤'}`;
        }
      }
    } catch (err) {
      if (feedback) {
        feedback.style.color = "#dc2626";
        feedback.innerText = `連線失敗：${err.message}`;
      }
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = "立即發送測試"; }
    }
  };

  window.requestNewSecondaryBotQr = async function () {
    document.getElementById("secBotQrLoading").style.display = "block";
    document.getElementById("secBotQrBox").style.display = "none";
    document.getElementById("secBotQrSuccess").style.display = "none";
    document.getElementById("secBotQrError").style.display = "none";
    await requestSecondaryBotQr(true);
  };

  async function requestSecondaryBotQr(force = false) {
    try {
      const res = await fetch(`/api/secondary-bot/login-qr?force=${force ? '1' : '0'}&_t=${Date.now()}`, { headers: getHeaders() });
      const json = await res.json();
      if (json.success && json.data) {
        renderSecondaryBotQrState(json.data);
      } else {
        showSecondaryBotQrError(json.error || "取得條碼失敗");
      }
    } catch (e) {
      showSecondaryBotQrError("連線錯誤: " + e.message);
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
    const directLink = document.getElementById("secBotDirectLink");

    if (data.status === 'error') {
      showSecondaryBotQrError(data.error || "條碼取得異常，請重新整理。");
      return;
    }

    if (data.status === 'logged_in') {
      loadingEl.style.display = "none";
      boxEl.style.display = "none";
      errEl.style.display = "none";
      successEl.style.display = "block";
      const name = data.user ? data.user.displayName : "副帳號";
      document.getElementById("secBotLoggedInUser").innerText = `已登入: ${name} (連線就緒)`;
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

      if (data.url && directLink) {
        directLink.href = data.url;
        directLink.style.display = "inline-block";
      } else if (directLink) {
        directLink.style.display = "none";
      }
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
        const res = await fetch(`/api/secondary-bot/poll-status?_t=${Date.now()}`, { headers: getHeaders() });
        const json = await res.json();
        if (json.success && json.data) {
          renderSecondaryBotQrState(json.data);
          if (json.data.status === 'logged_in') {
            clearInterval(secBotPollTimer);
            secBotPollTimer = null;
          }
        }
      } catch (e) {}
    }, 2000);
  }

  // 明日推播預覽
  window.loadPreview = async function () {
    const cardBody = document.getElementById("flexCardBody");
    const largeDate = document.getElementById("flexCardLargeDate");
    const txtContent = document.getElementById("previewTextContent");

    try {
      const res = await fetch(`/api/reminder/preview?_t=${Date.now()}`, { headers: getHeaders() });
      const json = await res.json();
      if (json.success && json.data) {
        const d = json.data;
        if (largeDate) largeDate.innerText = `${d.date} (${d.dayName})`;
        if (cardBody) {
          let sHtml = '';
          (d.schedules || []).forEach(s => {
            sHtml += `<div style="padding:4px 0; border-bottom:1px solid #f1f5f9; font-size:12px;"><b>第${s.period}節</b> ${escapeHtml(s.title)} <span style="color:#888;">${escapeHtml(s.time || '')}</span></div>`;
          });
          cardBody.innerHTML = sHtml || '<div style="font-size:12px; color:#888;">當日無課程排定</div>';
        }
        if (txtContent) {
          txtContent.innerText = d.textMessage || '當日無行程。';
        }
      }
    } catch (e) {
      if (cardBody) cardBody.innerText = '預覽載入失敗';
    }
  };

  window.switchPreviewMode = function (mode) {
    const cardCont = document.getElementById("previewCardContainer");
    const txtCont = document.getElementById("previewTextContainer");
    const cardBtn = document.getElementById("previewModeCardBtn");
    const txtBtn = document.getElementById("previewModeTextBtn");

    if (mode === 'text') {
      cardCont.style.display = "none";
      txtCont.style.display = "block";
      cardBtn.style.background = "#fff";
      cardBtn.style.color = "#000";
      txtBtn.style.background = "#000";
      txtBtn.style.color = "#fff";
    } else {
      cardCont.style.display = "block";
      txtCont.style.display = "none";
      cardBtn.style.background = "#000";
      cardBtn.style.color = "#fff";
      txtBtn.style.background = "#fff";
      txtBtn.style.color = "#000";
    }
  };

  window.handleSendTest = async function () {
    if (!confirm("確定要立即發送測試訊息至設定的 LINE 群組嗎？")) return;
    try {
      const res = await fetch('/api/reminder/send', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ forceSend: true })
      });
      const json = await res.json();
      if (json.success) {
        alert(json.message || "測試推播已發送！請至 LINE 群組查看。");
        fetchAndRenderLineQuota();
      } else {
        alert("發送失敗: " + (json.error || "未知錯誤"));
      }
    } catch (e) {
      alert("連線錯誤");
    }
  };

  // 客製化座號提醒管理
  let loadedSeatReminders = [];

  window.loadSeatRemindersList = async function () {
    const box = document.getElementById("seatRemindersListContainer");
    if (!box) return;
    try {
      const res = await fetch(`/api/seat-reminders?_t=${Date.now()}`, { headers: getHeaders() });
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        loadedSeatReminders = json.data;
        if (loadedSeatReminders.length === 0) {
          box.innerHTML = '<div style="text-align:center; padding:18px; font-size:12px; color:#666;">尚未設定任何座號提醒項目。點選上方按鈕新增或由 AI 助理直接建立。</div>';
          return;
        }

        let html = '';
        loadedSeatReminders.forEach(r => {
          const modeLabel = r.mode === 'order' ? '依序輪替' : (r.mode === 'random_cycle' ? '循環抽籤' : '隨機抽籤');
          const nextSeatText = r.mode === 'order' && r.current_state ? `(下次: ${(typeof r.current_state === 'string' ? JSON.parse(r.current_state || '{}').next_seat : r.current_state.next_seat) || r.seat_min}號)` : '';
          html += `
            <div style="border:1.5px solid #000; padding:12px; margin-bottom:10px; background:#fff;">
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <div>
                  <b style="font-size:14px;">${escapeHtml(r.title)}</b>
                  <span style="font-size:11px; margin-left:6px; padding:1px 5px; border:1px solid #000; background:#f8fafc;">${modeLabel} ${nextSeatText}</span>
                  ${r.is_active ? '<span style="font-size:10px; background:#000; color:#fff; padding:1px 4px; margin-left:4px;">啟用中</span>' : '<span style="font-size:10px; color:#666; margin-left:4px;">已暫停</span>'}
                </div>
                <div style="display:flex; gap:4px;">
                  <button type="button" class="sec-btn" onclick="openSeatReminderFormModal(${r.id})" style="font-size:11px; padding:2px 8px;">編輯</button>
                  <button type="button" class="sec-btn" onclick="handleTriggerSeatReminder(${r.id})" style="font-size:11px; padding:2px 8px;">立即推播</button>
                  <button type="button" class="sec-btn" onclick="handleResetSeatReminder(${r.id})" style="font-size:11px; padding:2px 8px;">重設進度</button>
                  <button type="button" class="sec-btn" onclick="handleDeleteSeatReminder(${r.id})" style="font-size:11px; padding:2px 8px; color:#dc2626; border-color:#dc2626;">刪除</button>
                </div>
              </div>
              <div style="font-size:12px; color:#444; margin-top:6px;">
                ${escapeHtml(r.content || '無職責說明')}
              </div>
              <div style="font-size:11px; color:#666; margin-top:4px;">
                每次人數: ${r.count_per_time} 人 | 時間: ${r.schedule_time} | 星期: ${r.schedule_days} | 排除: ${r.exclude_seats || '無'}
              </div>
            </div>
          `;
        });
        box.innerHTML = html;
      }
    } catch (e) {
      box.innerHTML = '<div style="text-align:center; padding:18px; font-size:12px; color:#dc2626;">載入排程失敗</div>';
    }
  };

  window.setSrAiLogicPrompt = function (text) {
    const input = document.getElementById("srAiLogicInput");
    if (input) {
      input.value = text;
      input.focus();
    }
  };

  window.handleAiApplySeatReminder = async function () {
    const input = document.getElementById("srAiLogicInput");
    const logic = input ? input.value.trim() : "";
    if (!logic) {
      alert("請輸入排人指令（例如：幫我排平日值日生每天2人，從5號開始輪流，早上07:30提醒）");
      return;
    }

    const btn = document.getElementById("srAiApplyBtn");
    btn.disabled = true;
    btn.innerText = "Gemini Agent 執行中...";

    try {
      const res = await fetch('/api/seat-reminders/ai-apply', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ instruction: logic })
      });
      const json = await res.json();
      if (json.success) {
        if (input) input.value = "";
        await loadSeatRemindersList();
        let msg = json.message || "Gemini 已完成操作。";
        if (json.actionLogs && json.actionLogs.length > 0) {
          const logSummary = json.actionLogs.map(l => {
            if (l.action === 'create') return `新增提醒: ${l.title}`;
            if (l.action === 'update') return `修改提醒: ${l.title}`;
            if (l.action === 'set_next_seat') return `指定起始座號: ${l.title} (下次 ${l.next_seat} 號)`;
            if (l.action === 'delete') return `刪除提醒: ${l.title}`;
            if (l.action === 'reset_state') return `重置進度: ${l.title}`;
            return `${l.action}: ${l.title || ''}`;
          }).join('\n');
          msg = `${msg}\n\n已執行操作：\n${logSummary}`;
        }
        alert(msg);
      } else {
        alert("設定失敗: " + (json.error || "未知錯誤"));
      }
    } catch (e) {
      alert("連線失敗");
    } finally {
      btn.disabled = false;
      btn.innerText = "自動執行設定";
    }
  };

  // 提醒編輯彈窗
  window.openSeatReminderFormModal = function (id = null) {
    const modal = document.getElementById("seatReminderEditModal");
    const titleEl = document.getElementById("srModalTitle");
    const formIdEl = document.getElementById("srFormId");
    if (!modal) return;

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
      document.getElementById("srNextSeat").value = (item.current_state ? (typeof item.current_state === 'string' ? JSON.parse(item.current_state).next_seat : item.current_state.next_seat) : item.seat_min) || 1;
      loadSrDaysPicker(item.schedule_days || "1,2,3,4,5");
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
      document.getElementById("srSeatMax").value = 45;
      document.getElementById("srExcludeSeats").value = "";
      document.getElementById("srNextSeat").value = 1;
      loadSrDaysPicker("1,2,3,4,5");
      document.getElementById("srIsActive").value = "1";
    }
    updateSrNextSeatVisibility();
    modal.style.display = "flex";
  };

  window.closeSeatReminderFormModal = function () {
    const modal = document.getElementById("seatReminderEditModal");
    if (modal) modal.style.display = "none";
  };

  function loadSrDaysPicker(daysStr) {
    const set = new Set((daysStr || "1,2,3,4,5").split(',').map(s => s.trim()));
    document.querySelectorAll("input[name='srDays']").forEach(cb => {
      cb.checked = set.has(cb.value);
    });
  }

  function getSelectedSrDays() {
    const arr = [];
    document.querySelectorAll("input[name='srDays']:checked").forEach(cb => arr.push(cb.value));
    return arr.join(',') || '1,2,3,4,5';
  }

  window.updateSrNextSeatVisibility = function () {
    const mode = document.getElementById("srMode").value;
    const grp = document.getElementById("srNextSeatGroup");
    if (grp) grp.style.display = (mode === 'order') ? 'block' : 'none';
  };

  window.handleSaveSeatReminder = async function (e) {
    e.preventDefault();
    const id = document.getElementById("srFormId").value;
    const payload = {
      title: document.getElementById("srTitle").value.trim(),
      content: document.getElementById("srContent").value.trim(),
      mode: document.getElementById("srMode").value,
      send_format: document.getElementById("srSendFormat").value,
      count_per_time: parseInt(document.getElementById("srCountPerTime").value, 10) || 1,
      schedule_time: document.getElementById("srScheduleTime").value,
      seat_min: parseInt(document.getElementById("srSeatMin").value, 10) || 1,
      seat_max: parseInt(document.getElementById("srSeatMax").value, 10) || 45,
      exclude_seats: document.getElementById("srExcludeSeats").value.trim(),
      next_seat: parseInt(document.getElementById("srNextSeat").value, 10) || 1,
      schedule_days: getSelectedSrDays(),
      is_active: parseInt(document.getElementById("srIsActive").value, 10)
    };

    try {
      const url = id ? `/api/seat-reminders/${id}` : '/api/seat-reminders';
      const method = id ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: getHeaders(),
        body: JSON.stringify(payload)
      });
      const json = await res.json();
      if (json.success) {
        closeSeatReminderFormModal();
        loadSeatRemindersList();
      } else {
        alert("儲存失敗: " + (json.error || "未知錯誤"));
      }
    } catch (err) {
      alert("連線錯誤");
    }
  };

  window.handleDeleteSeatReminder = async function (id) {
    if (!confirm("確定要刪除此提醒項目嗎？")) return;
    try {
      const res = await fetch(`/api/seat-reminders/${id}`, { method: 'DELETE', headers: getHeaders() });
      const json = await res.json();
      if (json.success) {
        loadSeatRemindersList();
      } else {
        alert("刪除失敗: " + (json.error || "未知錯誤"));
      }
    } catch (e) {
      alert("連線錯誤");
    }
  };

  window.handleResetSeatReminder = async function (id) {
    if (!confirm("確定要重設該項目的抽籤/輪替進度嗎？")) return;
    try {
      const res = await fetch(`/api/seat-reminders/${id}/reset`, { method: 'POST', headers: getHeaders() });
      const json = await res.json();
      if (json.success) {
        alert("已重設進度紀錄");
        loadSeatRemindersList();
      } else {
        alert("重設失敗: " + (json.error || "未知錯誤"));
      }
    } catch (e) {
      alert("連線錯誤");
    }
  };

  window.handleTriggerSeatReminder = async function (id) {
    if (!confirm("確定要立即觸發此項目的號碼選取並發送至 LINE 嗎？")) return;
    try {
      const res = await fetch(`/api/seat-reminders/${id}/trigger`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ sendLine: true })
      });
      const json = await res.json();
      if (json.success) {
        alert(json.message || "已成功推播！");
        loadSeatRemindersList();
      } else {
        alert("推播失敗: " + (json.error || "未知錯誤"));
      }
    } catch (e) {
      alert("連線錯誤");
    }
  };

  // 初始化執行
  loadSettings();
})();
