const puppeteer = require('puppeteer');

async function testAll() {
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const page = await browser.newPage();
  const consoleErrors = [];
  const pageErrors = [];

  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  page.on('pageerror', err => {
    pageErrors.push(err.toString());
  });

  await page.setRequestInterception(true);
  page.on('request', req => {
    const url = req.url();
    if (url.includes('static.line-scdn.net/liff')) {
      req.respond({
        status: 200,
        contentType: 'application/javascript',
        body: 'console.log("Mock LIFF");'
      });
    } else if (url.includes('/api/settings')) {
      req.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            site_url: 'https://smartreminder-cwaw.onrender.com',
            line_liff_id: '2011704805-ONtwaq84',
            remind_time: '18:00',
            semester_start: '2026-08-31',
            credentials_env_managed: true
          }
        })
      });
    } else if (url.includes('/api/groups')) {
      req.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [{ groupId: 'c123456789', groupName: '高二10班 官方推播群組', active: true }]
        })
      });
    } else if (url.includes('/api/users')) {
      req.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [{ userId: 'U_test_admin', displayName: '林祺倫', isAdmin: true, canEdit: true }]
        })
      });
    } else {
      req.continue();
    }
  });

  const userObj = {
    userId: 'U_test_admin',
    displayName: '林祺倫',
    name: '林祺倫',
    pictureUrl: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=100&auto=format&fit=crop&q=80',
    isAdmin: true,
    canEdit: true
  };

  await page.evaluateOnNewDocument(user => {
    localStorage.setItem("ckhs_onboarding_done_v1", "1");
    localStorage.setItem("ckhs_line_user", JSON.stringify(user));
    sessionStorage.setItem("ckhs_line_user", JSON.stringify(user));
    sessionStorage.setItem("ckhs_session_token", "mock_admin_token");
    sessionStorage.setItem("ckhs_is_admin", "true");
  }, userObj);

  await page.goto('http://localhost:3001', { waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 1000));

  const testResults = await page.evaluate(async () => {
    const logs = [];
    const assert = (condition, message) => {
      logs.push(`${condition ? 'PASS' : 'FAIL'}: ${message}`);
    };

    // 0. 進入網站時要求輸入座號驗證
    const seatOverlay = document.getElementById('seatModalOverlay');
    assert(!!seatOverlay && seatOverlay.style.display !== 'none', '進入網站時自動彈出座號輸入彈窗');
    
    const seatInput = document.getElementById('seatNumberInput');
    const seatSubmitBtn = document.getElementById('seatModalSubmitBtn');
    assert(!!seatInput && !!seatSubmitBtn, '座號輸入框與確認進入按鈕存在');

    if (seatInput && seatSubmitBtn) {
      // 測試無效輸入 (例如 99)
      seatInput.value = '99';
      seatSubmitBtn.click();
      await new Promise(r => setTimeout(r, 100));
      const errEl = document.getElementById('seatInputError');
      assert(errEl && errEl.style.display !== 'none', '輸入無效座號時顯示錯誤提示且彈窗保持開啟');

      // 輸入有效座號 (例如 10 號)
      seatInput.value = '10';
      seatSubmitBtn.click();
      await new Promise(r => setTimeout(r, 250));
      assert(seatOverlay.style.display === 'none', '輸入有效座號後彈窗順利關閉');
      assert(localStorage.getItem('ckhs_seat_number') === '10', '座號 10 號成功儲存至 localStorage');
      
      const badge = document.getElementById('seatNumberBadge');
      assert(badge && badge.innerText.includes('10 號'), '頂部標籤即時更新為 10 號');
      const userChip = document.getElementById('userProfileChip');
      assert(userChip && userChip.innerText.includes('10號'), '個人資訊卡即時附帶 10號 前綴');
    }

    // 1. 週次切換
    const prevBtn = document.getElementById('prevWeekBtn');
    const nextBtn = document.getElementById('nextWeekBtn');
    assert(!!prevBtn && !!nextBtn, '週次切換按鈕存在');
    
    const initialWeek = currentWeek;
    nextBtn.click();
    await new Promise(r => setTimeout(r, 350));
    assert(currentWeek === initialWeek + 1, `點擊下一週 -> 當前週次由 ${initialWeek} 切換為 ${currentWeek}`);

    prevBtn.click();
    await new Promise(r => setTimeout(r, 350));
    assert(currentWeek === initialWeek, `點擊上一週 -> 當前週次順利回至 ${currentWeek}`);

    // 2. 課表點擊開啟事項彈窗
    const slot = document.querySelector('.slot-cell[data-slot="1-1"]');
    assert(!!slot, '課表格子存在');
    if (slot) {
      slot.click();
      await new Promise(r => setTimeout(r, 200));
      const modal = document.getElementById('todoModal');
      assert(modal && modal.style.display !== 'none', '點擊課表格子成功彈出事項清單');
    }

    // 3. 快捷標籤
    const examBtn = document.querySelector('.quick-tag-btn');
    const input = document.getElementById('todoInput');
    assert(!!examBtn, '快捷標籤按鈕存在');
    if (examBtn && input) {
      examBtn.click();
      assert(input.value.length > 0, '快捷標籤成功填入輸入框: ' + input.value);
    }

    // 4. 新增事項 (流暢新增，無需阻擋式二次確認且彈窗保持開啟)
    const addBtn = document.getElementById('addTodoBtn');
    if (input && addBtn) {
      input.value = '[考試] 模擬單元測驗 1';
      addBtn.click();
      await new Promise(r => setTimeout(r, 300));
      const items = Array.from(document.querySelectorAll('.todo-item'));
      const found = items.some(it => it.innerText.includes('模擬單元測驗 1'));
      assert(found, '新增事項成功且即時顯示在清單中');
      const modal = document.getElementById('todoModal');
      assert(modal && modal.style.display !== 'none', '新增事項後彈窗保持開啟以供連續操作');
    }

    // 5. 切換待辦完成狀態 (Checkbox)
    const todoItem = document.querySelector('.todo-item');
    assert(!!todoItem, '清單中有事項');
    if (todoItem) {
      const checkbox = todoItem.querySelector('.todo-checkbox');
      assert(!!checkbox, '事項 Checkbox 存在');
      if (checkbox) {
        checkbox.click();
        await new Promise(r => setTimeout(r, 200));
        assert(todoItem.classList.contains('done'), '點擊 Checkbox 成功切換為已完成');
        checkbox.click();
        await new Promise(r => setTimeout(r, 200));
        assert(!todoItem.classList.contains('done'), '再次點擊 Checkbox 成功恢復為未完成');
      }

      // 6. 就地編輯事項
      const editBtn = todoItem.querySelector('.edit-btn');
      assert(!!editBtn, '編輯按鈕 (.edit-btn) 存在');
      if (editBtn) {
        editBtn.click();
        await new Promise(r => setTimeout(r, 200));
        assert(todoItem.classList.contains('is-editing'), '點擊編輯按鈕後進入編輯狀態 (.is-editing)');
        
        const editInput = todoItem.querySelector('.todo-edit-input');
        const saveEditBtn = todoItem.querySelector('.todo-edit-save-btn');
        assert(!!editInput && !!saveEditBtn, '編輯輸入框與儲存按鈕均正常呈現');
        
        if (editInput && saveEditBtn) {
          editInput.value = '更新後的模擬測驗單元 2';
          saveEditBtn.click();
          await new Promise(r => setTimeout(r, 300));
          assert(!todoItem.classList.contains('is-editing'), '儲存後順利關閉編輯狀態');
          assert(document.getElementById('todoList').innerText.includes('更新後的模擬測驗單元 2'), '編輯後的內容即時更新於清單');
        }
      }

      // 7. 刪除事項防誤觸確認與復原
      const delBtn = document.querySelector('.todo-item .delete-btn');
      assert(!!delBtn, '刪除按鈕 (.delete-btn) 存在');
      if (delBtn) {
        delBtn.click();
        await new Promise(r => setTimeout(r, 200));
        const confirmOverlay = document.getElementById('customConfirmOverlay');
        assert(confirmOverlay && confirmOverlay.style.display !== 'none', '點擊刪除彈出防誤刪確認卡片');
        
        // 測試取消刪除
        const cancelBtn = document.getElementById('customConfirmCancelBtn');
        if (cancelBtn) {
          cancelBtn.click();
          await new Promise(r => setTimeout(r, 200));
          assert(confirmOverlay.style.display === 'none', '點擊取消後關閉確認視窗');
          assert(document.querySelectorAll('.todo-item').length > 0, '取消後事項未被刪除');
        }

        // 正式確認刪除
        delBtn.click();
        await new Promise(r => setTimeout(r, 200));
        const okBtn = document.getElementById('customConfirmOkBtn');
        if (okBtn) {
          okBtn.click();
          await new Promise(r => setTimeout(r, 300));
          assert(confirmOverlay.style.display === 'none', '確認後關閉確認視窗');
        }
      }
    }

    // 8. 關閉事項彈窗
    const closeBtn = document.getElementById('closeModalBtn');
    if (closeBtn) {
      closeBtn.click();
      await new Promise(r => setTimeout(r, 300));
      const modal = document.getElementById('todoModal');
      assert(modal.style.display === 'none', '點擊關閉按鈕事項彈窗順利關閉');
    }

    // 9. AI 貼上辨識彈窗
    const aiBtn = document.getElementById('openAiImportBtn');
    assert(!!aiBtn, 'AI 辨識按鈕存在');
    if (aiBtn) {
      aiBtn.click();
      await new Promise(r => setTimeout(r, 200));
      const aiModal = document.getElementById('aiImportModal');
      assert(aiModal && aiModal.style.display !== 'none', 'AI 貼上彈窗順利開啟');
      const closeAiBtn = document.getElementById('closeAiModalBtn');
      if (closeAiBtn) {
        closeAiBtn.click();
        await new Promise(r => setTimeout(r, 200));
        assert(aiModal.style.display === 'none', 'AI 貼上彈窗順利關閉');
      }
    }

    // 10. 系統設定彈窗
    const settingsBtn = document.querySelector('button[onclick*="SettingsModal"]');
    assert(!!settingsBtn, '設定按鈕存在');
    if (settingsBtn) {
      settingsBtn.click();
      await new Promise(r => setTimeout(r, 400));
      const settingsModal = document.getElementById('settingsModal');
      assert(settingsModal && settingsModal.style.display !== 'none', '設定彈窗順利開啟');
      const closeSettingsBtn = document.querySelector('#settingsModal .close-btn');
      if (closeSettingsBtn) {
        closeSettingsBtn.click();
        await new Promise(r => setTimeout(r, 200));
        assert(settingsModal.style.display === 'none', '設定彈窗順利關閉');
      }
    }

    // 11. 法律條款與頁尾宣告驗證
    const footer = document.querySelector('.app-footer');
    assert(!!footer, '頁面底部法律宣告 Footer 存在');
    const termsLink = document.querySelector('.app-footer a[href="/terms"]');
    const privacyLink = document.querySelector('.app-footer a[href="/privacy"]');
    assert(!!termsLink && !!privacyLink, '頁尾服務條款與隱私權政策連結完整存在');

    const loginGateLegal = document.querySelector('.login-gate-legal');
    assert(!!loginGateLegal, '登入引導卡片包含個資與條款告知聲明');

    return logs;
  });

  console.log('\n--- 電腦版功能驗證報告 ---');
  testResults.forEach(res => console.log(res));

  // --- 手機版 (Mobile Viewport) 測試 ---
  console.log('\n--- 執行手機版功能驗證 ---');
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 1000));

  const mobileResults = await page.evaluate(async () => {
    const logs = [];
    const assert = (condition, message) => {
      logs.push(`${condition ? 'PASS' : 'FAIL'}: ${message}`);
    };

    // 1. 課表點擊打開彈窗 (手機模式底部抽屜)
    const slot = document.querySelector('.slot-cell[data-slot="1-1"]');
    assert(!!slot, '手機版課表格子存在');
    if (slot) {
      slot.click();
      await new Promise(r => setTimeout(r, 300));
      const modal = document.getElementById('todoModal');
      assert(modal && modal.style.display !== 'none', '手機版點擊課表格子成功彈出 Bottom Sheet');
    }

    // 2. 新增事項
    const input = document.getElementById('todoInput');
    const addBtn = document.getElementById('addTodoBtn');
    if (input && addBtn) {
      input.value = '[作業] 手機測試作業';
      addBtn.click();
      await new Promise(r => setTimeout(r, 300));
      assert(document.getElementById('todoList').innerText.includes('手機測試作業'), '手機版新增事項即時顯示');
    }

    // 3. 手機版編輯
    const item = document.querySelector('.todo-item');
    if (item) {
      const editBtn = item.querySelector('.edit-btn');
      if (editBtn) {
        editBtn.click();
        await new Promise(r => setTimeout(r, 200));
        assert(item.classList.contains('is-editing'), '手機版進入就地編輯');
        const editInput = item.querySelector('.todo-edit-input');
        const saveEditBtn = item.querySelector('.todo-edit-save-btn');
        if (editInput && saveEditBtn) {
          editInput.value = '手機測試作業更新完成';
          saveEditBtn.click();
          await new Promise(r => setTimeout(r, 300));
          assert(document.getElementById('todoList').innerText.includes('手機測試作業更新完成'), '手機版編輯成功儲存');
        }
      }
    }

    // 4. 手機版關閉彈窗
    const closeBtn = document.getElementById('closeModalBtn');
    if (closeBtn) {
      closeBtn.click();
      await new Promise(r => setTimeout(r, 300));
      const modal = document.getElementById('todoModal');
      assert(modal.style.display === 'none', '手機版順利關閉事項彈窗');
    }

    return logs;
  });

  mobileResults.forEach(res => console.log(res));

  console.log('\n--- 瀏覽器執行期間錯誤記錄 ---');
  if (consoleErrors.length > 0 || pageErrors.length > 0) {
    consoleErrors.forEach(e => console.error('Console:', e));
    pageErrors.forEach(e => console.error('Page:', e));
  } else {
    console.log('Zero errors logged during full interaction suite.');
  }

  await browser.close();
}

testAll().catch(console.error);
