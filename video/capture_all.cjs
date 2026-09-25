const puppeteer = require('puppeteer');
const path = require('path');
const fs = require('fs');

async function captureAll() {
  const outDir = path.join(__dirname, 'public', 'screenshots');
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const page = await browser.newPage();
  
  await page.setRequestInterception(true);
  page.on('request', req => {
    const url = req.url();
    if (url.includes('static.line-scdn.net/liff')) {
      req.respond({
        status: 200,
        contentType: 'application/javascript',
        body: 'console.log("Mocked LIFF SDK");'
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
            push_time: '18:00',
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
          data: [{ userId: 'U123', displayName: '林祺倫', isAdmin: true, canEdit: true }]
        })
      });
    } else {
      req.continue();
    }
  });

  const userObj = {
    userId: 'Umock_admin_01',
    displayName: '林祺倫',
    name: '林祺倫',
    pictureUrl: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=100&auto=format&fit=crop&q=80',
    isAdmin: true,
    canEdit: true
  };

  // Inject user mock before load
  await page.evaluateOnNewDocument(user => {
    localStorage.setItem("ckhs_onboarding_done_v1", "1");
    localStorage.setItem("ckhs_line_user", JSON.stringify(user));
    sessionStorage.setItem("ckhs_line_user", JSON.stringify(user));
    sessionStorage.setItem("ckhs_session_token", "mock_admin_token");
    sessionStorage.setItem("ckhs_is_admin", "true");
  }, userObj);

  // Desktop setup
  await page.setViewport({ width: 1280, height: 850, deviceScaleFactor: 2 });
  await page.goto('http://localhost:3001', { waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 1000));

  // Populate mock items
  await page.evaluate(user => {
    window.currentUser = user;
    if (typeof todosData !== 'undefined') {
      todosData['w4_5-2'] = [
        { id: 1, text: '考第三課單字片語', category: 'exam', done: false, creator: '林祺倫', userPicture: user.pictureUrl }
      ];
      todosData['w4_5-3'] = [
        { id: 2, text: '自主學習計畫書繳交', category: 'homework', done: true, creator: '林祺倫', userPicture: user.pictureUrl }
      ];
      todosData['w4_5-5'] = [
        { id: 3, text: '帶剪刀、白膠與水彩', category: 'bring', done: false, creator: '林祺倫', userPicture: user.pictureUrl }
      ];
      todosData['w5_2-6'] = [
        { id: 101, text: '1-3', category: 'exam', done: false, creator: '林祺倫', userPicture: user.pictureUrl },
        { id: 102, text: '習作 1-3', category: 'homework', done: false, creator: '林祺倫', userPicture: user.pictureUrl }
      ];
      if (typeof updateAllBadges === 'function') updateAllBadges();
      if (typeof updateUserUI === 'function') updateUserUI();
      if (typeof renderHeaderUserStatus === 'function') renderHeaderUserStatus();
    }
  }, userObj);

  await new Promise(r => setTimeout(r, 600));

  // 1. Desktop Schedule
  await page.screenshot({ path: path.join(outDir, '01_desktop_schedule.png') });
  console.log('Saved 01_desktop_schedule.png');

  // 2. Desktop Modal (Friday 2nd period: 5-2)
  await page.evaluate(() => {
    if (typeof openModal === 'function') openModal('5-2', '美術', 5, 2);
  });
  await new Promise(r => setTimeout(r, 600));
  await page.screenshot({ path: path.join(outDir, '02_desktop_modal.png') });
  console.log('Saved 02_desktop_modal.png');

  // Close modal
  await page.evaluate(() => {
    if (typeof closeModal === 'function') closeModal();
  });
  await new Promise(r => setTimeout(r, 400));

  // 3. Desktop AI Import Modal
  await page.evaluate(() => {
    if (typeof openAiImportModal === 'function') {
      openAiImportModal();
      const txt = document.getElementById('aiInputText');
      if (txt) {
        txt.value = '下週二數學要考 1-3，並且要交習作 1-3！週五綜合活動記得帶水彩與海報紙。';
      }
    }
  });
  await new Promise(r => setTimeout(r, 600));
  await page.screenshot({ path: path.join(outDir, '03_desktop_ai_modal.png') });
  console.log('Saved 03_desktop_ai_modal.png');

  // Close AI modal
  await page.evaluate(() => {
    const m = document.getElementById('aiImportModal');
    if (m) m.style.display = 'none';
  });
  await new Promise(r => setTimeout(r, 400));

  // 4. Desktop Settings Modal
  await page.evaluate(() => {
    if (typeof openSettingsModal === 'function') openSettingsModal();
  });
  await new Promise(r => setTimeout(r, 800));
  await page.screenshot({ path: path.join(outDir, '04_desktop_settings.png') });
  console.log('Saved 04_desktop_settings.png');

  // Close Settings modal
  await page.evaluate(() => {
    const m = document.getElementById('settingsModal');
    if (m) m.style.display = 'none';
  });
  await new Promise(r => setTimeout(r, 400));

  // 5. Mobile Timetable View (iPhone 14 Pro: 393 x 852)
  await page.setViewport({ width: 393, height: 852, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 1000));
  await page.evaluate(user => {
    window.currentUser = user;
    if (typeof todosData !== 'undefined') {
      todosData['w4_5-2'] = [{ id: 1, text: '考第三課單字片語', category: 'exam', done: false, creator: '林祺倫', userPicture: user.pictureUrl }];
      todosData['w4_5-3'] = [{ id: 2, text: '自主學習計畫書繳交', category: 'homework', done: true, creator: '林祺倫', userPicture: user.pictureUrl }];
      todosData['w4_5-5'] = [{ id: 3, text: '帶剪刀、白膠與水彩', category: 'bring', done: false, creator: '林祺倫', userPicture: user.pictureUrl }];
      todosData['w5_2-6'] = [
        { id: 101, text: '1-3', category: 'exam', done: false, creator: '林祺倫', userPicture: user.pictureUrl },
        { id: 102, text: '習作 1-3', category: 'homework', done: false, creator: '林祺倫', userPicture: user.pictureUrl }
      ];
      if (typeof updateAllBadges === 'function') updateAllBadges();
      if (typeof updateUserUI === 'function') updateUserUI();
      if (typeof renderHeaderUserStatus === 'function') renderHeaderUserStatus();
    }
  }, userObj);
  await new Promise(r => setTimeout(r, 500));
  await page.screenshot({ path: path.join(outDir, '05_mobile_schedule.png') });
  console.log('Saved 05_mobile_schedule.png');

  // 6. Mobile Bottom Sheet Modal (Tuesday 6th period on week 5)
  await page.evaluate(() => {
    if (typeof changeWeekWithAnimation === 'function') {
      changeWeekWithAnimation(0, 5);
    } else {
      window.currentWeek = 5;
    }
    setTimeout(() => {
      if (typeof openModal === 'function') openModal('2-6', '數學', 2, 6);
    }, 100);
  });
  await new Promise(r => setTimeout(r, 700));
  await page.screenshot({ path: path.join(outDir, '06_mobile_bottom_sheet.png') });
  console.log('Saved 06_mobile_bottom_sheet.png');

  // 7. Mobile Editing Mode
  await page.evaluate(() => {
    const editBtn = document.querySelector('.todo-item .btn-edit') || document.querySelector('.todo-item button');
    // find the button with text "編輯"
    const buttons = Array.from(document.querySelectorAll('.todo-item button'));
    const b = buttons.find(btn => btn.innerText.includes('編輯'));
    if (b) b.click();
  });
  await new Promise(r => setTimeout(r, 500));
  await page.screenshot({ path: path.join(outDir, '07_mobile_editing.png') });
  console.log('Saved 07_mobile_editing.png');

  await browser.close();
  console.log('All 7 screenshots generated successfully!');
}

captureAll().catch(err => {
  console.error(err);
  process.exit(1);
});
