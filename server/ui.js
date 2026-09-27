// 修正為合法的 Node.js 模組
// 重新導出來自 scheduler 的日期/假日工具函式
// 提供預覽卡片函式的基本實作

const scheduler = require('./scheduler');

// 預覽卡片相關函式（基本實作以避免錯誤）
function renderPreviewCardPage(req, res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send('<!DOCTYPE html><html><head><meta charset="utf-8"><title>預覽卡片</title></head><body><h1>預覽卡片頁面</h1><p>此功能尚未完全實作。</p></body></html>');
}

async function getPreviewCardData() {
  // 回傳基本的預覽卡片資料結構
  return {
    targetDateStr: '',
    dayName: '',
    weekNum: 0,
    displayDateTitle: '',
    previewText: { text: '' },
    flexMessage: null,
    classes: [],
    importantTasks: [],
    isHoliday: false,
    holidayName: null,
    exam: null,
    examCountdown: null
  };
}

async function getPreviewCardJson(referenceDate) {
  // 回傳基本的預覽卡片 JSON 資料
  const data = await getPreviewCardData();
  return data;
}

module.exports = {
  // 從 scheduler 重新導出日期/假日工具函式
  formatDateKey: scheduler.formatDateKey,
  isWeekend: scheduler.isWeekend,
  nextBusinessDay: scheduler.nextBusinessDay,
  nextBusinessDayForSend: scheduler.nextBusinessDayForSend,
  applyBusinessDay: scheduler.applyBusinessDay,
  isHoliday: scheduler.isHoliday,
  holidayName: scheduler.holidayName,
  
  // 預覽卡片相關函式
  renderPreviewCardPage,
  getPreviewCardData,
  getPreviewCardJson
};
