(function () {
  'use strict';

  // ===== 自訂確認、通知與輸入彈窗 (取代系統原生 alert / confirm) =====
  function customConfirm(message, title = "操作確認") {
    return new Promise((resolve) => {
      const overlay = document.getElementById("customConfirmOverlay");
      const card = document.getElementById("customConfirmCard");
      const titleEl = document.getElementById("customConfirmTitle");
      const bodyEl = document.getElementById("customConfirmBody");
      const badgeEl = document.getElementById("customConfirmBadge");
      const cancelBtn = document.getElementById("customCancelBtn");
      const okBtn = document.getElementById("customOkBtn");

      if (!overlay || !card) {
        // 退水防禦
        resolve(window.confirm ? window.confirm(message) : true);
        return;
      }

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

      if (!overlay || !card) {
        if (typeof window !== 'undefined') alert(message);
        resolve(true);
        return;
      }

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

  function customPrompt(message, defaultValue = "", title = "輸入") {
    return new Promise((resolve) => {
      const overlay = document.getElementById("customPromptOverlay");
      const card = document.getElementById("customPromptCard");
      const titleEl = document.getElementById("customPromptTitle");
      const bodyEl = document.getElementById("customPromptBody");
      const inputEl = document.getElementById("customPromptInput");
      const cancelBtn = document.getElementById("customPromptCancelBtn");
      const okBtn = document.getElementById("customPromptOkBtn");

      if (!overlay || !card || !inputEl) {
        resolve(null);
        return;
      }

      titleEl.innerText = title;
      bodyEl.innerText = message;
      inputEl.value = defaultValue;

      card.classList.remove("is-closing");
      overlay.classList.remove("is-closing");
      card.style.animation = 'none';
      card.offsetHeight;
      card.style.animation = '';

      overlay.style.display = "flex";
      inputEl.focus();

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
        const val = inputEl.value;
        cleanup();
        resolve(val);
      };

      cancelBtn.onclick = () => {
        cleanup();
        resolve(null);
      };
    });
  }

  window.customAlert = customAlert;
  window.customConfirm = customConfirm;
  window.customPrompt = customPrompt;
  // 覆蓋 window.alert 以避免意外漏調
  window.alert = function (msg, title) {
    return customAlert(msg, title);
  };

  // 取得認證 Token (支援 URL 參數、localStorage、sessionStorage)
  function getAdminToken() {
    const urlParams = new URLSearchParams(window.location.search);
    const urlToken = urlParams.get('admin_token');
    if (urlToken) {
      const clean = String(urlToken).trim().replace(/^["']|["']$/g, '');
      try {
        localStorage.setItem("ckhs_session_token", clean);
        sessionStorage.setItem("ckhs_session_token", clean);
      } catch (e) {}
      // 清除網址列中的 token 參數避免外洩
      const cleanUrl = window.location.pathname;
      window.history.replaceState({}, document.title, cleanUrl);
      return clean;
    }
    const token = localStorage.getItem("ckhs_session_token") || sessionStorage.getItem("ckhs_session_token") || "";
    if (token) {
      const clean = String(token).trim().replace(/^["']|["']$/g, '');
      // 清除非 ASCII 髒資料（例如舊版遺留之中文字串，避免引發 WebKit fetch 標頭模式校驗崩潰）
      if (!/^[A-Za-z0-9_\-\.]+$/.test(clean)) {
        try {
          localStorage.removeItem("ckhs_session_token");
          sessionStorage.removeItem("ckhs_session_token");
        } catch (e) {}
        return "";
      }
      return clean;
    }
    return "";
  }

  function getHeaders() {
    const h = { 'Content-Type': 'application/json' };
    try {
      const token = getAdminToken();
      if (token && typeof token === 'string' && /^[A-Za-z0-9_\-\.]+$/.test(token)) {
        h['Authorization'] = `Bearer ${token}`;
      }
    } catch (e) {}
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

  // 去除姓名中既有的座號前綴 (如「13號 林祺倫」)
  function stripSeatPrefix(name) {
    return String(name || '').replace(/^\s*\d{1,3}\s*號\s*/, '').trim();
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

  // 清理重複的類別文字前綴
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
      cleaned = cleaned.replace(/^(帶|帶東西|帶來)[:：\s]*/i, '');
    }
    return cleaned;
  }

  // 分頁切換 (推播設定 / 座號排程 / 名冊管理)
  window.switchAdminTab = function (tab) {
    const tabKey = (tab || 'line').toLowerCase();
    const map = {
      line: { btnId: 'tabBtnLine', contentId: 'tabContentLine' },
      seat: { btnId: 'tabBtnSeat', contentId: 'tabContentSeat' },
      users: { btnId: 'tabBtnUsers', contentId: 'tabContentUsers' }
    };

    // 移除所有按鈕 active 樣式
    document.querySelectorAll('.settings-tab-btn, .tab-btn').forEach(b => {
      b.classList.remove('active');
      b.classList.remove('is-active');
    });

    // 隱藏所有分頁內容
    ['tabContentLine', 'tabContentSeat', 'tabContentUsers', 'tabPane_line', 'tabPane_seat', 'tabPane_users'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.style.display = 'none';
        el.classList.remove('is-active');
      }
    });

    const target = map[tabKey] || map.line;
    const btn = document.getElementById(target.btnId) || document.getElementById(`tabBtn_${tabKey}`);
    const content = document.getElementById(target.contentId) || document.getElementById(`tabPane_${tabKey}`);

    if (btn) {
      btn.classList.add('active');
      btn.classList.add('is-active');
    }
    if (content) {
      content.style.display = 'block';
      content.classList.add('is-active');
    }

    if (tabKey === 'seat') {
      if (typeof loadSeatRemindersList === 'function') loadSeatRemindersList();
    } else if (tabKey === 'users') {
      if (typeof loadUserList === 'function') loadUserList();
    }
  };
  window.switchSettingsTab = window.switchAdminTab;

  // 登出管理員
  window.handleAdminLogout = async function () {
    const ok = await customConfirm("確定要登出管理員帳號嗎？", "登出確認");
    if (!ok) return;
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
      const res = await fetch(`/api/line-quota?_t=${Date.now()}`, { headers: getHeaders() });
      if (res.status === 403) {
        await customAlert("管理員授權失效，請重新登入。", "授權過期");
        window.location.href = '/';
        return;
      }
      const json = await res.json();
      if (json.success && json.data) {
        const { official, local } = json.data;
        let limit = 200;
        let used = local ? (local.thisMonthSuccess || 0) : 0;
        let isUnlimited = false;

        if (official) {
          if (official.limit === -1 || official.type === 'none') {
            isUnlimited = true;
          } else if (typeof official.limit === 'number' && official.limit >= 0) {
            limit = official.limit;
          }
          if (typeof official.used === 'number') {
            used = official.used;
          }
        }

        if (isUnlimited) {
          badge.innerText = "無上限";
          usedText.innerText = `${used}`;
          remText.innerText = "無限制";
          limitText.innerText = "無限制";
          pBar.style.width = "0%";
        } else {
          const remaining = Math.max(0, limit - used);
          badge.innerText = `剩餘 ${remaining} 則`;
          usedText.innerText = `${used}`;
          remText.innerText = `${remaining}`;
          limitText.innerText = `${limit}`;
          const pct = Math.min(100, Math.round((used / limit) * 100));
          pBar.style.width = `${pct}%`;
        }
      }
    } catch (e) {
      if (badge) badge.innerText = "查詢失敗";
    }
  };

  // 載入系統設定
  async function loadSettings() {
    try {
      const res = await fetch(`/api/settings?_t=${Date.now()}`, { headers: getHeaders() });
      if (res.status === 403) {
        await customAlert("需要管理員身分才能存取此頁面。", "存取受限");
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

        await loadGroupsList(d.line_group_id || "");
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
      secondary_bot_target: "",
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
        await customAlert("推播設定已成功儲存！", "儲存成功");
        checkSecondaryBotStatusUI();
      } else {
        await customAlert("儲存失敗：" + (json.error || "未知錯誤"), "儲存失敗");
      }
    } catch (err) {
      await customAlert("連線失敗，請檢查網路。", "連線錯誤");
    }
  };

  let _mainGroupNames = {};

  function getSelectedMainGroupInfo() {
    const sel = document.getElementById("groupSelectDropdown");
    const id = sel ? sel.value.trim() : "";
    const optText = (sel && sel.selectedIndex >= 0 && sel.options[sel.selectedIndex])
      ? sel.options[sel.selectedIndex].text.trim()
      : "";
    const name = (_mainGroupNames[id] || (id ? optText : "")).trim();
    return { id, name };
  }

  function syncSecBotFollowDisplay() {
    const el = document.getElementById("secBotFollowGroupDisplay");
    if (!el) return;
    const { id, name } = getSelectedMainGroupInfo();
    if (!id) {
      el.innerText = "自動跟隨上方「推播目標群組」（尚未選擇）";
    } else if (name && name !== id) {
      el.innerText = `自動跟隨：${name}`;
    } else {
      el.innerText = `自動跟隨：${id}`;
    }
  }

  // 群組下拉選單
  async function loadGroupsList(currentVal = "") {
    const sel = document.getElementById("groupSelectDropdown");
    if (!sel) return;
    try {
      const res = await fetch(`/api/groups?_t=${Date.now()}`, { headers: getHeaders() });
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        _mainGroupNames = {};
        let html = '<option value="">-- 請選擇推播目標群組 --</option>';
        json.data.forEach(g => {
          _mainGroupNames[g.group_id] = g.group_name || "";
          const isSel = currentVal && (currentVal === g.group_id);
          html += `<option value="${escapeHtml(g.group_id)}" ${isSel ? 'selected' : ''}>${escapeHtml(g.group_name || g.group_id)}</option>`;
        });
        sel.innerHTML = html;
        syncSecBotFollowDisplay();
      }
    } catch (e) {}
  }
  window.onGroupSelectChange = function () {
    syncSecBotFollowDisplay();
  };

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
          box.innerHTML = '<div style="font-size:12px; color:var(--text-tertiary); text-align:center; padding:10px;">尚未有已註冊使用者</div>';
          return;
        }
        let html = '';
        json.data.forEach(u => {
          const isAdm = !!u.is_admin;
          const isEnv = !!u.is_env_admin;
          html += `
            <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; border-bottom:1px solid var(--border-secondary); font-size:12px;">
              <div>
                <b>${escapeHtml(u.display_name || '未命名')}</b>
                <span style="color:var(--text-tertiary); margin-left:4px;">(座號: ${u.seat_number != null ? u.seat_number + '號' : '未設'})</span>
                ${isAdm ? '<span style="background:var(--button-primary-bg); color:var(--button-primary-fg); font-size:10px; padding:1px 4px; margin-left:4px; font-weight:bold;">管理員</span>' : ''}
              </div>
              <div style="display:flex; gap:6px;">
                ${!isEnv ? `<button type="button" class="sec-btn" onclick="toggleAdmin('${escapeHtml(u.user_id)}', ${!isAdm})" style="font-size:11px; padding:2px 8px;">${isAdm ? '取消管理員' : '設為管理員'}</button>` : '<span style="font-size:11px; color:var(--text-tertiary);">環境變數</span>'}
                <button type="button" class="sec-btn" onclick="deleteUser('${escapeHtml(u.user_id)}', '${escapeHtml(u.display_name || '此使用者')}')" style="font-size:11px; padding:2px 8px; color:var(--danger); border-color:var(--danger);">刪除</button>
              </div>
            </div>
          `;
        });
        box.innerHTML = html;
      }
    } catch (e) {
      box.innerHTML = '<div style="font-size:12px; color:var(--danger); text-align:center; padding:10px;">載入使用者失敗</div>';
    }
  }

  window.toggleAdmin = async function (uid, makeAdmin) {
    const ok = await customConfirm(`確定要${makeAdmin ? '設為' : '移除'}此使用者的管理員權限嗎？`, "管理員權限調整");
    if (!ok) return;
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
        await customAlert("操作失敗: " + (json.error || "未知錯誤"), "錯誤");
      }
    } catch (e) {
      await customAlert("連線錯誤", "連線錯誤");
    }
  };

  window.deleteUser = async function (uid, uname) {
    const ok = await customConfirm(`確定要刪除使用者「${uname}」嗎？\n刪除後該使用者資料與登入憑證將被移除。`, "刪除使用者確認");
    if (!ok) return;
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(uid)}`, {
        method: 'DELETE',
        headers: getHeaders()
      });
      const json = await res.json();
      if (json.success) {
        loadUserList();
      } else {
        await customAlert("刪除失敗: " + (json.error || "未知錯誤"), "刪除失敗");
      }
    } catch (e) {
      await customAlert("連線錯誤", "連線錯誤");
    }
  };

  window.bindCurrentAdmin = async function () {
    const input = document.getElementById("inputAdminBindUserId");
    const uid = input ? input.value.trim() : "";
    if (!uid) {
      await customAlert("請輸入 LINE User ID (U 開頭)", "提示");
      return;
    }
    try {
      const res = await fetch('/api/auth/claim-admin', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ targetUserId: uid })
      });
      const json = await res.json();
      if (json.success) {
        await customAlert(json.alreadyAdmin ? "此使用者已是管理員！" : "已成功設定管理員！", "完成");
        if (input) input.value = "";
        loadUserList();
      } else {
        await customAlert("設定失敗：" + (json.error || "未知錯誤"), "設定失敗");
      }
    } catch (e) {
      await customAlert("連線錯誤", "連線錯誤");
    }
  };

  // 副機器人相關
  let secBotPollTimer = null;

  window.checkSecondaryBotStatusUI = async function () {
    const badge = document.getElementById("secBotStatusBadge");
    if (!badge) return;
    try {
      const res = await fetch(`/api/secondary-bot/status?_t=${Date.now()}`, { headers: getHeaders() });
      const json = await res.json();
      if (json.success && json.data) {
        const st = json.data;
        const loginStatus = st.login_status || st.status;
        if (st.online || loginStatus === 'logged_in') {
          const uName = st.user?.displayName || st.profile?.displayName || '副帳號';
          badge.innerText = `已登入 (${uName})`;
          badge.style.background = "var(--success)";
        } else if (loginStatus === 'qr_ready') {
          badge.innerText = "等待掃碼登入";
          badge.style.background = "var(--warning)";
        } else if (loginStatus === 'logging_in') {
          badge.innerText = "登入中...";
          badge.style.background = "var(--info)";
        } else {
          badge.innerText = "未登入";
          badge.style.background = "var(--danger)";
        }
      }
    } catch (e) {
      badge.innerText = "離線";
      badge.style.background = "var(--text-tertiary)";
    }
  };

  window.handleTestSecondaryBotTrigger = async function () {
    const { id: targetId, name: targetName } = getSelectedMainGroupInfo();
    const targetVal = targetId || "";
    if (!targetVal) {
      await customAlert("請先於上方「推播目標群組」選擇群組。", "提示");
      return;
    }
    const displayLabel = targetName || targetVal;
    const ok = await customConfirm(`確認要透過副帳號向「${displayLabel}」發送課表觸發指令（2.5秒後自動收回）嗎？`, "發送確認");
    if (!ok) return;

    try {
      const res = await fetch('/api/secondary-bot/trigger', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ target: targetVal })
      });
      const json = await res.json();
      if (json.success && json.data && !json.data.skipped) {
        await customAlert(json.message || "已成功發送！指令將於 2.5 秒後自動收回。", "發送成功");
      } else {
        await customAlert("發送失敗: " + (json.error || (json.data && json.data.reason) || "未知錯誤"), "發送失敗");
      }
    } catch (e) {
      await customAlert("網路連線錯誤", "連線錯誤");
    }
  };
  window.handleSecondaryBotTestTrigger = window.handleTestSecondaryBotTrigger;

  window.handleSecondaryBotLogout = async function () {
    const ok = await customConfirm("確定要登出副帳號並清除保存的 Token 嗎？", "副帳號登出");
    if (!ok) return;
    try {
      const res = await fetch('/api/secondary-bot/logout', { method: 'POST', headers: getHeaders() });
      const json = await res.json();
      if (json.success) {
        await customAlert("副帳號已成功登出。", "登出成功");
        checkSecondaryBotStatusUI();
      } else {
        await customAlert("登出失敗: " + (json.error || "未知錯誤"), "登出失敗");
      }
    } catch (e) {
      await customAlert("網路連線錯誤", "連線錯誤");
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
    await requestSecondaryBotQr();
    startPollingSecondaryBotQr();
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

  async function requestSecondaryBotQr(force = false) {
    try {
      const qs = force ? '?force=1&_t=' + Date.now() : '?_t=' + Date.now();
      const res = await fetch(`/api/secondary-bot/login-qr${qs}`, {
        method: 'GET',
        headers: getHeaders()
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      renderSecondaryBotQrState(json.data || json);
    } catch (e) {
      renderSecondaryBotQrState({ status: 'error', error: e.message });
    }
  }

  function renderSecondaryBotQrState(data) {
    const loading = document.getElementById("secBotQrLoading");
    const box = document.getElementById("secBotQrBox");
    const img = document.getElementById("secBotQrImg");
    const directLink = document.getElementById("secBotDirectLink");
    const pinBox = document.getElementById("secBotPinBox");
    const pinCode = document.getElementById("secBotPinCode");
    const success = document.getElementById("secBotQrSuccess");
    const loggedInUser = document.getElementById("secBotLoggedInUser");
    const err = document.getElementById("secBotQrError");

    if (!data) return;

    if (data.status === 'initializing' || data.status === 'idle') {
      if (loading) loading.style.display = "block";
      if (box) box.style.display = "none";
      if (success) success.style.display = "none";
      if (err) err.style.display = "none";
      return;
    }

    if (loading) loading.style.display = "none";

    if (data.status === 'logged_in') {
      if (box) box.style.display = "none";
      if (err) err.style.display = "none";
      if (success) success.style.display = "block";
      const userObj = data.user || data.profile;
      if (loggedInUser) {
        loggedInUser.innerText = userObj && userObj.displayName ? `已登入: ${userObj.displayName}` : '登入完成！';
      }
      return;
    }

    if (data.status === 'waiting_scan' || data.status === 'waiting_pin' || data.status === 'qr_ready') {
      if (success) success.style.display = "none";
      if (err) err.style.display = "none";
      if (box) box.style.display = "block";
      if (img && data.qrDataUrl) {
        img.src = data.qrDataUrl;
      }
      const qrUrl = data.url || data.loginUrl;
      if (directLink) {
        if (qrUrl) {
          directLink.href = qrUrl;
          directLink.style.display = "inline-block";
        } else {
          directLink.style.display = "none";
        }
      }
      const pinVal = data.pin || data.pinCode;
      if (pinBox && pinCode) {
        if (pinVal) {
          pinBox.style.display = "block";
          pinCode.innerText = pinVal;
        } else {
          pinBox.style.display = "none";
        }
      }
      return;
    }

    if (data.status === 'error' || data.error) {
      if (box) box.style.display = "none";
      if (success) success.style.display = "none";
      if (err) {
        err.style.display = "block";
        err.innerText = data.error || 'QR Code 產生失敗，請稍後重試。';
      }
    }
  }

  // 測試副機器人 @ 標記發送彈窗
  window.openSecondaryBotMentionModal = async function () {
    const modal = document.getElementById("secBotMentionModal");
    if (!modal) return;
    modal.style.display = "flex";

    const targetInput = document.getElementById("secMentionTarget");
    const { id: mainGroupId, name: mainGroupName } = getSelectedMainGroupInfo();
    const curTarget = mainGroupName || mainGroupId || "";
    if (targetInput && curTarget) {
      targetInput.value = curTarget;
    }

    const fb = document.getElementById("secMentionFeedback");
    if (fb) {
      fb.style.display = "none";
      fb.innerText = "";
    }

    // 載入學生清單供選擇
    await loadSecMentionStudents();
  };

  window.closeSecondaryBotMentionModal = function () {
    const modal = document.getElementById("secBotMentionModal");
    if (modal) modal.style.display = "none";
  };

  async function loadSecMentionStudents() {
    const sel = document.getElementById("secMentionStudentSelect");
    if (!sel) return;
    try {
      const res = await fetch(`/api/users?_t=${Date.now()}`, { headers: getHeaders() });
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        let html = '<option value="">-- 請選擇班級學生 (顯示 LINE User ID) --</option>';
        const sorted = json.data.slice().sort((a, b) => {
          const sa = a.seat_number != null ? a.seat_number : 999;
          const sb = b.seat_number != null ? b.seat_number : 999;
          return sa - sb;
        });

        sorted.forEach(u => {
          const seatLabel = u.seat_number != null ? `${u.seat_number} 號 ` : '';
          const name = u.display_name || '未具名';
          const uid = u.user_id || '';
          const hasMid = /^U[0-9a-fA-F]{32}$/i.test(uid);
          html += `<option value="${escapeHtml(uid)}" data-name="${escapeHtml(name)}" data-has-mid="${hasMid ? '1' : '0'}">
            ${escapeHtml(seatLabel)}${escapeHtml(name)} ${hasMid ? '✓' : '(非官方 ID)'}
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
      hint.style.color = "var(--success)";
      hint.innerText = `LINE User ID: ${uid} (支援藍字官方 @標註)`;
    } else {
      hint.style.color = "var(--danger)";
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
      await customAlert("請輸入目標群組名稱。", "提示");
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
        await customAlert("請選擇要標記的學生。", "提示");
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
        await customAlert("請輸入有效的 LINE User ID (U 開頭)", "格式錯誤");
        return;
      }
      payload.mentionType = 'user';
      payload.mentionMid = mid;
      payload.mentionName = name;
    }

    if (btn) { btn.disabled = true; btn.innerText = "正在由副帳號發送..."; }
    if (feedback) {
      feedback.style.display = "block";
      feedback.style.color = "var(--text-primary)";
      feedback.innerText = "發送中，請稍候...";
    }

    try {
      const res = await fetch('/api/secondary-bot/send', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify(payload)
      });
      let json;
      const cType = res.headers.get('content-type') || '';
      if (cType.includes('application/json')) {
        json = await res.json();
      } else {
        const raw = await res.text();
        const cleanMsg = raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        json = { success: false, error: `伺服器回應錯誤 (HTTP ${res.status}): ${cleanMsg.slice(0, 120) || '非 JSON 回應'}` };
      }
      if (json.success) {
        if (feedback) {
          feedback.style.color = "var(--success)";
          feedback.innerText = `發送成功！\n目標: ${target}\n訊息 ID: ${json.data?.messageId || '已發送'}${unsendMs > 0 ? ` (${unsendMs/1000} 秒後將自動收回)` : ''}`;
        }
      } else {
        if (feedback) {
          feedback.style.color = "var(--danger)";
          feedback.innerText = `發送失敗：${json.error || '未知錯誤'}`;
        }
      }
    } catch (err) {
      if (feedback) {
        feedback.style.color = "var(--danger)";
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

  function startPollingSecondaryBotQr() {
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

  // ===== 明日推播預覽 (100% 還原原版 LINE Flex 卡片視覺) =====
  window.loadPreview = async function () {
    const cardBody = document.getElementById("flexCardBody");
    const largeDate = document.getElementById("flexCardLargeDate");
    const txtContent = document.getElementById("previewTextContent");
    const weatherBar = document.getElementById("flexCardWeatherBar");

    if (largeDate) largeDate.innerText = "載入中...";
    if (weatherBar) weatherBar.style.display = "none";
    if (cardBody) cardBody.innerHTML = '<div style="color:var(--text-tertiary); font-size:12px; text-align:center; padding:16px 0;">載入明日資料中...</div>';
    if (txtContent) txtContent.innerText = "載入明日預覽中...";

    try {
      const res = await fetch(`/api/preview-tomorrow?_t=${Date.now()}`, { headers: getHeaders() });
      const data = await res.json();
      if (data.success) {
        if (txtContent) {
          txtContent.innerText = data.previewText || data.textMessage || '當日無行程。';
        }

        // 大字日期與星期幾 (例如：11月11日 星期三)
        const dateTitle = data.displayDateTitle || (() => {
          if (data.targetDate) {
            const parts = data.targetDate.split("-");
            const m = parseInt(parts[1], 10);
            const d = parseInt(parts[2], 10);
            const fullDay = (data.dayName || '').replace("週", "星期");
            return `${m}月${d}日 ${fullDay}`;
          }
          return '明日課表';
        })();
        if (largeDate) largeDate.innerText = dateTitle;

        // 天氣橫條
        if (data.weather && weatherBar) {
          weatherBar.style.display = "block";
          weatherBar.innerHTML = `
            <div style="background:var(--bg-secondary); border-radius:8px; padding:8px 10px; border:1px solid var(--border-tertiary);">
              <div style="font-size:11.5px; font-weight:700; color:var(--text-primary); line-height:1.4;">
                ${escapeHtml(data.weather.cityName)} ${escapeHtml(data.weather.condition)} · ${data.weather.tempMin}~${data.weather.tempMax}°C · <span style="color:${data.weather.rainProb >= 40 ? '#0284c7' : '#64748b'};">降雨率 ${data.weather.rainProb}%</span>
              </div>
              ${data.weather.tip ? `<div style="font-size:10.5px; color:${data.weather.rainProb >= 50 ? '#0284c7' : '#64748b'}; margin-top:3px;">${escapeHtml(data.weather.tip)}</div>` : ''}
            </div>
          `;
        } else if (weatherBar) {
          weatherBar.style.display = "none";
        }

        // 卡片主體
        let bodyHtml = "";
        if (data.isHoliday) {
          bodyHtml += `
            <div class="line-flex-exam-banner" style="background:var(--bg-secondary); padding:8px; font-weight:bold; font-size:12px; margin-bottom:8px; border-radius:4px;">
              明日為 ${escapeHtml(data.holidayName || '國定假日')}，國定假日放假
            </div>
          `;
        } else if (data.exam) {
          bodyHtml += `
            <div class="line-flex-exam-banner" style="background:color-mix(in srgb, var(--danger) 14%, transparent); color:var(--danger); padding:8px; font-weight:bold; font-size:12px; margin-bottom:8px; border-radius:4px;">
              明日為 ${escapeHtml(data.exam.name)}
            </div>
          `;
        }

        const classList = data.classes || data.schedules || [];
        if (!data.isHoliday && classList.length > 0) {
          classList.forEach((c, idx) => {
            // 第 9 節只顯示「其他事項」，不重複科目名稱
            const classTitle = c.period === 9 ? '其他事項' : `${c.periodName || `第${c.period}節`} ${c.subject || ''}`.trim();
            const timeStr = c.time ? `<span class="line-flex-class-time" style="font-size:11px; color:var(--text-tertiary); margin-left:6px; font-weight:normal;">${escapeHtml(c.time)}</span>` : '';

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

            const separatorHtml = idx < classList.length - 1 ? '<div class="line-flex-separator"></div>' : '';

            bodyHtml += `
              <div class="line-flex-period-block">
                <div class="line-flex-period-title" style="display:flex; align-items:center; gap:6px;">
                  <span style="display:inline-block; width:3px; height:13px; background:var(--button-primary-bg); border-radius:2px; flex-shrink:0;"></span>
                  <span>${escapeHtml(classTitle)}</span>
                  ${timeStr}
                </div>
                ${todosHtml}
              </div>
              ${separatorHtml}
            `;
          });
        } else if (!data.isHoliday) {
          bodyHtml = `
            <div class="line-flex-empty-notice" style="background:var(--bg-secondary); border-radius:8px; padding:16px; text-align:center; color:var(--text-tertiary); font-size:13px;">
              明日無排定待辦事項
            </div>
          `;
        }

        if (cardBody) cardBody.innerHTML = bodyHtml;
      }
    } catch (e) {
      if (cardBody) cardBody.innerHTML = '<div style="color:var(--danger); font-size:12px; text-align:center; padding:16px 0;">預覽載入失敗</div>';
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
      cardBtn.style.background = "var(--bg-raised)";
      cardBtn.style.color = "var(--text-primary)";
      txtBtn.style.background = "var(--button-primary-bg)";
      txtBtn.style.color = "var(--button-primary-fg)";
    } else {
      cardCont.style.display = "block";
      txtCont.style.display = "none";
      cardBtn.style.background = "var(--button-primary-bg)";
      cardBtn.style.color = "var(--button-primary-fg)";
      txtBtn.style.background = "var(--bg-raised)";
      txtBtn.style.color = "var(--text-primary)";
    }
  };

  window.handleSendTest = async function () {
    const ok = await customConfirm("確定要立即發送測試訊息至設定的 LINE 群組嗎？", "發送測試推播");
    if (!ok) return;
    try {
      const res = await fetch('/api/send-test', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ forceSend: true })
      });
      const json = await res.json();
      if (json.success) {
        await customAlert(json.message || "測試推播已發送！請至 LINE 群組查看。", "推播成功");
        fetchAndRenderLineQuota();
      } else {
        await customAlert("發送失敗: " + (json.error || "未知錯誤"), "發送失敗");
      }
    } catch (e) {
      await customAlert("連線錯誤", "連線錯誤");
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
          box.innerHTML = '<div style="text-align:center; padding:18px; font-size:12px; color:var(--text-tertiary);">尚未設定任何座號提醒項目。點選上方按鈕新增或由 AI 助理直接建立。</div>';
          return;
        }

        let html = '';
        loadedSeatReminders.forEach(r => {
          const modeLabel = r.mode_label || (r.mode === 'order' ? '依序輪替' : (r.mode === 'fixed_groups' ? '固定分組每週輪替' : (r.mode === 'random_cycle' ? '循環抽籤' : '隨機抽籤')));
          const resolvedNextSeat = r.next_seat ?? r.seat_min ?? 1;
          const previewArr = Array.isArray(r.preview_next_seats) && r.preview_next_seats.length > 0
            ? r.preview_next_seats.map(s => `${s}號`).join('、')
            : `${resolvedNextSeat}號`;
          let statusDetail = '';
          if (Array.isArray(r.today_assigned) && r.today_assigned.length > 0) {
            const todayText = r.today_assigned.map(s => `${s}號`).join('、');
            statusDetail = r.mode === 'order'
              ? `今日已推播：<b>${todayText}</b> ｜ 下次輪替起號：<b>${resolvedNextSeat} 號</b>（預計 ${previewArr}）`
              : `今日已推播：<b>${todayText}</b>`;
          } else if (r.mode === 'order') {
            statusDetail = `待排定／下次將從 <b>${resolvedNextSeat} 號</b> 開始（預計本次：<b>${previewArr}</b>）`;
          } else if (r.mode === 'fixed_groups') {
            statusDetail = Array.isArray(r.preview_next_seats) && r.preview_next_seats.length > 0
              ? `今日排定組別：<b>${previewArr}</b>`
              : `今日非輪值工作日`;
          }
          const metaLine = r.mode === 'fixed_groups'
            ? `固定分組: ${(r.current_state && Array.isArray(r.current_state.fixed_groups) ? r.current_state.fixed_groups.length : 0)} 組（每週順延一天） | 時間: ${r.schedule_time} | 星期: ${r.schedule_days}`
            : `座號範圍: ${r.seat_min || 1}~${r.seat_max || 45} 號 | 每次人數: ${r.count_per_time} 人 | 時間: ${r.schedule_time} | 星期: ${r.schedule_days} | 排除: ${r.exclude_seats || '無'}`;
          html += `
            <div style="border:1.5px solid var(--border-primary); padding:12px; margin-bottom:10px; background:var(--bg-raised);">
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <div>
                  <b style="font-size:14px;">${escapeHtml(r.title)}</b>
                  <span style="font-size:11px; margin-left:6px; padding:1px 5px; border:1px solid var(--border-primary); background:var(--bg-secondary);">${modeLabel}</span>
                  ${r.is_active ? '<span style="font-size:10px; background:var(--button-primary-bg); color:var(--button-primary-fg); padding:1px 4px; margin-left:4px;">啟用中</span>' : '<span style="font-size:10px; color:var(--text-tertiary); margin-left:4px;">已暫停</span>'}
                </div>
                <div style="display:flex; gap:4px;">
                  <button type="button" class="sec-btn" onclick="openSeatReminderFormModal(${r.id})" style="font-size:11px; padding:2px 8px;">編輯</button>
                  <button type="button" class="sec-btn" onclick="handleTriggerSeatReminder(${r.id})" style="font-size:11px; padding:2px 8px;">立即推播</button>
                  <button type="button" class="sec-btn" onclick="handleResetSeatReminder(${r.id})" style="font-size:11px; padding:2px 8px;">重設進度</button>
                  <button type="button" class="sec-btn" onclick="handleDeleteSeatReminder(${r.id})" style="font-size:11px; padding:2px 8px; color:var(--danger); border-color:var(--danger);">刪除</button>
                </div>
              </div>
              <div style="font-size:12px; color:var(--text-secondary); margin-top:6px;">
                ${escapeHtml(r.content || '無職責說明')}
              </div>
              ${statusDetail ? `<div style="font-size:12px; color:var(--text-primary); margin-top:5px; background:var(--bg-secondary); border-left:3px solid var(--border-primary); padding:4px 8px;">${statusDetail}</div>` : ''}
              <div style="font-size:11px; color:var(--text-tertiary); margin-top:4px;">
                ${metaLine}
              </div>
            </div>
          `;
        });
        box.innerHTML = html;
      }
    } catch (e) {
      box.innerHTML = '<div style="text-align:center; padding:18px; font-size:12px; color:var(--danger);">載入排程失敗</div>';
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
      await customAlert("請輸入排人指令（例如：幫我排平日值日生每天2人，從5號開始輪流，早上07:30提醒）", "提示");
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
        await customAlert(msg, "Gemini 設定完成");
      } else {
        await customAlert("設定失敗: " + (json.error || "未知錯誤"), "設定失敗");
      }
    } catch (e) {
      await customAlert("連線失敗", "連線錯誤");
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
      let parsedCurState = {};
      try {
        parsedCurState = item.current_state ? (typeof item.current_state === 'string' ? JSON.parse(item.current_state) : item.current_state) : {};
      } catch (e) {}
      document.getElementById("srNextSeat").value = item.next_seat ?? parsedCurState.next_seat ?? item.seat_min ?? 1;
      loadSrDaysPicker(item.schedule_days || "1,2,3,4,5");
      document.getElementById("srIsActive").value = item.is_active ? "1" : "0";
      const fgEl = document.getElementById("srFixedGroups");
      const anchorEl = document.getElementById("srAnchorWeekStart");
      if (fgEl) {
        const groups = item.current_state && Array.isArray(item.current_state.fixed_groups) ? item.current_state.fixed_groups : [];
        fgEl.value = groups.map(g => g.join(',')).join('\n');
      }
      if (anchorEl) {
        anchorEl.value = (item.current_state && item.current_state.anchor_week_start) || '2026-11-09';
      }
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
      const fgEl = document.getElementById("srFixedGroups");
      const anchorEl = document.getElementById("srAnchorWeekStart");
      if (fgEl) fgEl.value = "";
      if (anchorEl) anchorEl.value = "2026-11-09";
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
    const fgBox = document.getElementById("srFixedGroupsContainer");
    if (fgBox) fgBox.style.display = (mode === 'fixed_groups') ? 'block' : 'none';
  };

  window.handleSaveSeatReminder = async function (e) {
    e.preventDefault();
    const id = document.getElementById("srFormId").value;
    const seatMinVal = parseInt(document.getElementById("srSeatMin").value, 10) || 1;
    const seatMaxVal = Math.max(seatMinVal, parseInt(document.getElementById("srSeatMax").value, 10) || 45);
    const modeVal = document.getElementById("srMode").value;
    const rawNextSeat = document.getElementById("srNextSeat").value.trim();
    const nextSeatVal = rawNextSeat ? parseInt(rawNextSeat, 10) : seatMinVal;

    if (modeVal === 'order' && (isNaN(nextSeatVal) || nextSeatVal < seatMinVal || nextSeatVal > seatMaxVal)) {
      await customAlert(`「下次起始座號」(${rawNextSeat || nextSeatVal}) 必須介於最小座號 (${seatMinVal}) 與最大座號 (${seatMaxVal}) 之間。`, "座號範圍錯誤");
      return;
    }

    const payload = {
      title: document.getElementById("srTitle").value.trim(),
      content: document.getElementById("srContent").value.trim(),
      mode: modeVal,
      send_format: 'text',
      count_per_time: parseInt(document.getElementById("srCountPerTime").value, 10) || 1,
      schedule_time: document.getElementById("srScheduleTime").value,
      seat_min: seatMinVal,
      seat_max: seatMaxVal,
      exclude_seats: document.getElementById("srExcludeSeats").value.trim(),
      next_seat: nextSeatVal,
      schedule_days: getSelectedSrDays(),
      is_active: parseInt(document.getElementById("srIsActive").value, 10)
    };
    if (modeVal === 'fixed_groups') {
      const fgEl = document.getElementById("srFixedGroups");
      const anchorEl = document.getElementById("srAnchorWeekStart");
      payload.fixed_groups = fgEl ? fgEl.value : '';
      payload.anchor_week_start = anchorEl ? anchorEl.value : '2026-11-09';
    }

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
        await customAlert("儲存失敗: " + (json.error || "未知錯誤"), "儲存失敗");
      }
    } catch (err) {
      await customAlert("連線錯誤", "連線錯誤");
    }
  };

  window.handleDeleteSeatReminder = async function (id) {
    const ok = await customConfirm("確定要刪除此提醒項目嗎？", "刪除提醒確認");
    if (!ok) return;
    try {
      const res = await fetch(`/api/seat-reminders/${id}`, { method: 'DELETE', headers: getHeaders() });
      const json = await res.json();
      if (json.success) {
        loadSeatRemindersList();
      } else {
        await customAlert("刪除失敗: " + (json.error || "未知錯誤"), "刪除失敗");
      }
    } catch (e) {
      await customAlert("連線錯誤", "連線錯誤");
    }
  };

  window.handleResetSeatReminder = async function (id) {
    const ok = await customConfirm("確定要重設該項目的抽籤/輪替進度嗎？", "重設進度確認");
    if (!ok) return;
    try {
      const res = await fetch(`/api/seat-reminders/${id}/reset`, { method: 'POST', headers: getHeaders() });
      const json = await res.json();
      if (json.success) {
        await customAlert("已重設進度紀錄", "完成");
        loadSeatRemindersList();
      } else {
        await customAlert("重設失敗: " + (json.error || "未知錯誤"), "重設失敗");
      }
    } catch (e) {
      await customAlert("連線錯誤", "連線錯誤");
    }
  };

  window.handleTriggerSeatReminder = async function (id) {
    const ok = await customConfirm("確定要立即觸發此項目的號碼選取並發送至 LINE 嗎？", "推播確認");
    if (!ok) return;
    try {
      const res = await fetch(`/api/seat-reminders/${id}/trigger`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ sendLine: true })
      });
      const json = await res.json();
      if (json.success) {
        await customAlert(json.message || "已成功推播！", "推播成功");
        loadSeatRemindersList();
      } else {
        await customAlert("推播失敗: " + (json.error || "未知錯誤"), "推播失敗");
      }
    } catch (e) {
      await customAlert("連線錯誤", "連線錯誤");
    }
  };

  // 初始化執行
  loadSettings();
})();
