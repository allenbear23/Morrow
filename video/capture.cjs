const puppeteer = require('puppeteer');
const path = require('path');
const fs = require('fs');

async function capture() {
  const outDir = path.join(__dirname, 'public', 'screenshots');
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--force-device-scale-factor=2']
  });

  const page = await browser.newPage();
  
  // Set mock logged in admin state
  await page.goto('http://localhost:3001', { waitUntil: 'networkidle2' });

  await page.evaluate(() => {
    // mock admin session
    sessionStorage.setItem("ckhs_session_token", "mock_admin_token");
    sessionStorage.setItem("ckhs_is_admin", "true");
    
    const userObj = {
      userId: 'Umock_admin_01',
      displayName: '林祺倫',
      pictureUrl: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&auto=format&fit=crop&q=80',
      isAdmin: true,
      canEdit: true
    };
    
    sessionStorage.setItem("ckhs_current_user", JSON.stringify(userObj));
    localStorage.setItem("ckhs_user_profile", JSON.stringify(userObj));
    if (window.currentUser !== undefined) {
      window.currentUser = userObj;
    }
  });

  // Inject some rich mock items into todosData to look exactly like the screenshot
  await page.evaluate(() => {
    // Current week is 4, next week is 5
    // Tuesday (day 2), 6th period -> slotKey "2-6"
    // w5-2-6
    if (typeof todosData !== 'undefined') {
      todosData['w5-2-6'] = [
        {
          id: 101,
          text: '1-3',
          type: 'exam',
          done: false,
          creator: '林祺倫',
          userPicture: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&auto=format&fit=crop&q=80'
        },
        {
          id: 102,
          text: '習作 1-3',
          type: 'homework',
          done: false,
          creator: '林祺倫',
          userPicture: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&auto=format&fit=crop&q=80'
        }
      ];

      todosData['w4-5-2'] = [
        {
          id: 201,
          text: '考第三課單字片語',
          type: 'exam',
          done: false,
          creator: '林祺倫',
          userPicture: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&auto=format&fit=crop&q=80'
        }
      ];

      todosData['w4-5-3'] = [
        {
          id: 202,
          text: '交自主學習計畫書',
          type: 'homework',
          done: true,
          creator: '林祺倫',
          userPicture: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&auto=format&fit=crop&q=80'
        }
      ];

      todosData['w4-5-5'] = [
        {
          id: 203,
          text: '帶雙面膠、剪刀與海報紙',
          type: 'bring',
          done: false,
          creator: '林祺倫',
          userPicture: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&auto=format&fit=crop&q=80'
        }
      ];

      if (typeof updateAllBadges === 'function') updateAllBadges();
      if (typeof renderHeaderUserStatus === 'function') renderHeaderUserStatus();
    }
  });

  await new Promise(r => setTimeout(r, 600));

  // 1. Desktop Schedule (1440x900)
  await page.setViewport({ width: 1280, height: 820, deviceScaleFactor: 2 });
  await page.screenshot({ path: path.join(outDir, '1_desktop_timetable.png') });
  console.log('1. Saved 1_desktop_timetable.png');

  // 2. Desktop Modal (Tuesday 6th period, week 5)
  await page.evaluate(() => {
    if (typeof openModal === 'function') {
      openModal('2-6', '數學', 2, 6);
    }
  });
  await new Promise(r => setTimeout(r, 600));
  await page.screenshot({ path: path.join(outDir, '2_desktop_modal.png') });
  console.log('2. Saved 2_desktop_modal.png');

  // Close modal
  await page.evaluate(() => {
    if (typeof closeModal === 'function') closeModal();
  });
  await new Promise(r => setTimeout(r, 300));

  // 3. AI Import Modal
  await page.evaluate(() => {
    if (typeof openAiImportModal === 'function') openAiImportModal();
  });
  await new Promise(r => setTimeout(r, 600));
  await page.screenshot({ path: path.join(outDir, '3_desktop_ai_modal.png') });
  console.log('3. Saved 3_desktop_ai_modal.png');

  // Close AI modal
  await page.evaluate(() => {
    const m = document.getElementById('aiImportModal');
    if (m) m.style.display = 'none';
  });
  await new Promise(r => setTimeout(r, 300));

  // 4. Settings Modal
  await page.evaluate(() => {
    if (typeof openSettingsModal === 'function') openSettingsModal();
  });
  await new Promise(r => setTimeout(r, 600));
  await page.screenshot({ path: path.join(outDir, '4_desktop_settings_modal.png') });
  console.log('4. Saved 4_desktop_settings_modal.png');

  // Close Settings modal
  await page.evaluate(() => {
    const m = document.getElementById('settingsModal');
    if (m) m.style.display = 'none';
  });
  await new Promise(r => setTimeout(r, 300));

  // 5. Mobile Viewport (iPhone 14/15 Pro: 393 x 852)
  await page.setViewport({ width: 393, height: 852, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.screenshot({ path: path.join(outDir, '5_mobile_timetable.png') });
  console.log('5. Saved 5_mobile_timetable.png');

  // 6. Mobile Bottom Sheet Modal (Tuesday 6th period, week 5)
  await page.evaluate(() => {
    if (typeof openModal === 'function') {
      openModal('2-6', '數學', 2, 6);
    }
  });
  await new Promise(r => setTimeout(r, 600));
  await page.screenshot({ path: path.join(outDir, '6_mobile_modal.png') });
  console.log('6. Saved 6_mobile_modal.png');

  await browser.close();
  console.log('Completed capturing real website screenshots.');
}

capture().catch(err => {
  console.error(err);
  process.exit(1);
});
