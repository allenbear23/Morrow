/**
 * weather.js
 * 臺灣縣市隔天天氣預報模組 (整合 Open-Meteo 免金鑰氣象 API)
 * 提供氣溫範圍、降雨機率、天氣概況與生活叮嚀 (無表情符號)
 */

const TAIWAN_LOCATIONS = {
  '臺北市': { lat: 25.0375, lon: 121.5637, name: '臺北市' },
  '台北市': { lat: 25.0375, lon: 121.5637, name: '臺北市' },
  '新北市': { lat: 25.0124, lon: 121.4627, name: '新北市' },
  '基隆市': { lat: 25.1276, lon: 121.7392, name: '基隆市' },
  '桃園市': { lat: 24.9936, lon: 121.3010, name: '桃園市' },
  '新竹市': { lat: 24.8138, lon: 120.9675, name: '新竹市' },
  '新竹縣': { lat: 24.8383, lon: 121.0178, name: '新竹縣' },
  '苗栗縣': { lat: 24.5602, lon: 120.8214, name: '苗栗縣' },
  '臺中市': { lat: 24.1477, lon: 120.6736, name: '臺中市' },
  '台中市': { lat: 24.1477, lon: 120.6736, name: '臺中市' },
  '彰化縣': { lat: 24.0818, lon: 120.5385, name: '彰化縣' },
  '南投縣': { lat: 23.9157, lon: 120.6869, name: '南投縣' },
  '雲林縣': { lat: 23.7092, lon: 120.4313, name: '雲林縣' },
  '嘉義市': { lat: 23.4800, lon: 120.4491, name: '嘉義市' },
  '嘉義縣': { lat: 23.4518, lon: 120.2555, name: '嘉義縣' },
  '臺南市': { lat: 22.9997, lon: 120.2270, name: '臺南市' },
  '台南市': { lat: 22.9997, lon: 120.2270, name: '臺南市' },
  '高雄市': { lat: 22.6273, lon: 120.3014, name: '高雄市' },
  '屏東縣': { lat: 22.6761, lon: 120.4885, name: '屏東縣' },
  '宜蘭縣': { lat: 24.7570, lon: 121.7530, name: '宜蘭縣' },
  '花蓮縣': { lat: 23.9772, lon: 121.6044, name: '花蓮縣' },
  '臺東縣': { lat: 22.7583, lon: 121.1444, name: '臺東縣' },
  '台東縣': { lat: 22.7583, lon: 121.1444, name: '臺東縣' },
  '澎湖縣': { lat: 23.5711, lon: 119.5793, name: '澎湖縣' },
  '金門縣': { lat: 24.4492, lon: 118.3766, name: '金門縣' },
  '連江縣': { lat: 26.1602, lon: 119.9515, name: '連江縣' }
};

// WMO 天氣代碼對應文字 (嚴格無表情符號)
const WMO_CODE_MAP = {
  0: '晴朗',
  1: '晴時多雲',
  2: '多雲時晴',
  3: '陰天',
  45: '有霧',
  48: '有濃霧',
  51: '局部短暫毛毛雨',
  53: '短暫毛毛雨',
  55: '密毛毛雨',
  56: '局部凍毛毛雨',
  57: '凍毛毛雨',
  61: '短暫小雨',
  63: '局部陣雨',
  65: '局部大雨',
  66: '局部短暫凍雨',
  67: '凍雨',
  71: '短暫小雪',
  73: '降雪',
  75: '較大降雪',
  77: '冰霰',
  80: '短暫局部陣雨',
  81: '局部陣雨',
  82: '局部豪大雨',
  85: '陣雪',
  86: '局部強陣雪',
  95: '雷陣雨',
  96: '雷雨伴隨冰雹',
  99: '強烈雷陣雨'
};

// 記憶體快取 (TTL: 15 分鐘)
const cache = new Map();
const CACHE_TTL_MS = 15 * 60 * 1000;

/**
 * 取得指定日期與地點的天氣預報
 * @param {string} targetDateStr 格式 YYYY-MM-DD
 * @param {string} locationName 縣市名稱 (預設: '臺北市')
 * @returns {Promise<Object|null>}
 */
async function getWeatherForecast(targetDateStr, locationName = '臺北市') {
  try {
    const loc = TAIWAN_LOCATIONS[locationName] || TAIWAN_LOCATIONS['臺北市'];
    const cacheKey = `${loc.name}_${targetDateStr}`;
    const cached = cache.get(cacheKey);
    if (cached && (Date.now() - cached.timestamp < CACHE_TTL_MS)) {
      return cached.data;
    }

    const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=Asia%2FTaipei`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);

    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'SmartReminder-ClassBot/1.0' }
    });
    clearTimeout(timeoutId);

    if (!res.ok) {
      console.warn(`[Weather] API 回應異常狀態碼: ${res.status}`);
      return null;
    }

    const data = await res.json();
    if (!data.daily || !Array.isArray(data.daily.time)) {
      return null;
    }

    // 尋找符合 targetDateStr 的索引
    let targetIndex = data.daily.time.indexOf(targetDateStr);
    if (targetIndex === -1) {
      // 若超過 7 天預報範圍或剛好交界，預設抓第一筆未來預報
      targetIndex = 1;
      if (targetIndex >= data.daily.time.length) targetIndex = 0;
    }

    const code = data.daily.weather_code[targetIndex] ?? 2;
    const condition = WMO_CODE_MAP[code] || '多雲';
    const tempMax = Math.round(data.daily.temperature_2m_max[targetIndex] ?? 25);
    const tempMin = Math.round(data.daily.temperature_2m_min[targetIndex] ?? 20);
    const rainProb = Math.round(data.daily.precipitation_probability_max[targetIndex] ?? 0);

    // 生活提醒判定 (無表情符號)
    let tip = '';
    if (rainProb >= 60) {
      tip = '降雨機率偏高，出門請務必攜帶雨具';
    } else if (rainProb >= 35) {
      tip = '有局部降雨機率，建議隨身攜帶雨具備用';
    } else if (tempMax - tempMin >= 8) {
      tip = '早晚溫差顯著，建議攜帶薄外套以防著涼';
    } else if (tempMin <= 16) {
      tip = '早晚氣溫偏涼，請注意保暖';
    } else if (tempMax >= 33) {
      tip = '氣溫偏高炎熱，請留意防曬並適時補充水分';
    }

    const result = {
      cityName: loc.name,
      condition,
      tempMin,
      tempMax,
      rainProb,
      tip,
      summary: `${loc.name} ${condition} · ${tempMin}~${tempMax}°C · 降雨率 ${rainProb}%`,
      singleLineText: `${loc.name} ${condition} ${tempMin}~${tempMax}°C · 降雨率 ${rainProb}%${tip ? ` (${tip})` : ''}`
    };

    cache.set(cacheKey, { timestamp: Date.now(), data: result });
    return result;
  } catch (err) {
    console.warn(`[Weather] 取得氣象預報失敗 (${err.message})，略過天氣資訊`);
    return null;
  }
}

module.exports = {
  getWeatherForecast,
  TAIWAN_LOCATIONS,
  WMO_CODE_MAP
};
