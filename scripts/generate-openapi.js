#!/usr/bin/env node
/**
 * 掃描 server/index.js 產生 OpenAPI 3.0 規格
 * 用法: node scripts/generate-openapi.js > openapi.json
 */

const fs = require('fs');
const path = require('path');

const serverPath = path.join(__dirname, '../server/index.js');
const content = fs.readFileSync(serverPath, 'utf8');

// 提取所有路由
const routes = [];

// 正則匹配 Express 路由
const routePatterns = [
  // app.get('/path', ...), app.post('/path', ...)
  /app\.(get|post|put|patch|delete|head|options)\s*\(\s*['"`]([^'"`]+)['"`]/g,
];

let match;
for (const pattern of routePatterns) {
  pattern.lastIndex = 0;
  while ((match = pattern.exec(content)) !== null) {
    const method = match[1]?.toUpperCase();
    const path_ = match[2];
    if (method && path_ && !routes.some(r => r.method === method && r.path === path_)) {
      routes.push({ method, path: path_, summary: '' });
    }
  }
}

// 手動補充 app.use 靜態檔案路由
routes.push(
  { method: 'GET', path: '/vendor/anime.min.js', summary: 'anime.js UMD bundle' },
  { method: 'GET', path: '/_next/static/*', summary: 'Next.js 靜態資源' },
  { method: 'GET', path: '/mo/*', summary: 'Mo 吉祥物素材' },
  { method: 'GET', path: '/fonts/*', summary: '字體檔案' },
);

// 手動補充關鍵 API 的詳細資訊
const apiDetails = {
  // 認證
  'POST /api/auth/line': { summary: 'LINE LIFF 登入/註冊', tags: ['Auth'], auth: false },
  'GET /api/auth/me': { summary: '取得當前用戶資料', tags: ['Auth'], auth: true },
  'POST /api/auth/refresh': { summary: '刷新 Access Token', tags: ['Auth'], auth: true },
  'POST /api/auth/logout': { summary: '登出', tags: ['Auth'], auth: true },

  // 待辦事項
  'GET /api/todos': { summary: '取得待辦清單 (支援日期篩選)', tags: ['Todos'], auth: true },
  'POST /api/todos': { summary: '建立待辦', tags: ['Todos'], auth: true },
  'PUT /api/todos/:id': { summary: '更新待辦', tags: ['Todos'], auth: true },
  'DELETE /api/todos/:id': { summary: '刪除待辦', tags: ['Todos'], auth: true },
  'POST /api/todos/:id/complete': { summary: '完成/取消完成待辦', tags: ['Todos'], auth: true },
  'POST /api/todos/batch': { summary: '批次操作待辦', tags: ['Todos'], auth: true },
  'GET /api/todos/stats': { summary: '取得待辦統計', tags: ['Todos'], auth: true },
  'GET /api/todos/export': { summary: '匯出待辦 (CSV/JSON)', tags: ['Todos'], auth: true },

  // 課表
  'GET /api/timetable': { summary: '取得課表', tags: ['Timetable'], auth: true },
  'POST /api/timetable': { summary: '儲存課表', tags: ['Timetable'], auth: true },
  'DELETE /api/timetable': { summary: '清除課表', tags: ['Timetable'], auth: true },
  'GET /api/timetable/templates': { summary: '取得課表模板', tags: ['Timetable'], auth: true },

  // 排行榜
  'GET /api/leaderboard': { summary: '取得貢獻排行榜', tags: ['Leaderboard'], auth: false },
  'GET /api/leaderboard/me': { summary: '取得我的排名', tags: ['Leaderboard'], auth: true },

  // 貢獻分數
  'POST /api/contributions/revoke': { summary: '回收貢獻分數', tags: ['Contributions'], auth: true },

  // 管理員
  'GET /api/admin/stats': { summary: '系統統計', tags: ['Admin'], auth: 'admin' },
  'GET /api/admin/users': { summary: '用戶管理', tags: ['Admin'], auth: 'admin' },
  'GET /api/admin/groups': { summary: '群組管理', tags: ['Admin'], auth: 'admin' },
  'POST /api/admin/broadcast': { summary: '廣播訊息', tags: ['Admin'], auth: 'admin' },
  'GET /api/admin/logs': { summary: '系統日誌', tags: ['Admin'], auth: 'admin' },
  'GET /api/admin/health': { summary: '健康檢查詳情', tags: ['Admin'], auth: 'admin' },

  // 副機器人
  'GET /api/secondary-bot/status': { summary: '副機器人狀態', tags: ['SecondaryBot'], auth: 'admin' },
  'GET /api/secondary-bot/poll-status': { summary: '輪詢登入狀態', tags: ['SecondaryBot'], auth: 'admin' },
  'POST /api/secondary-bot/trigger': { summary: '觸發發送課表', tags: ['SecondaryBot'], auth: 'admin' },
  'GET /api/secondary-bot/login-qr': { summary: '取得 QR Code 登入', tags: ['SecondaryBot'], auth: 'admin' },
  'POST /api/secondary-bot/logout': { summary: '登出副機器人', tags: ['SecondaryBot'], auth: 'admin' },
  'GET /api/secondary-bot/groups': { summary: '副機器人加入群組', tags: ['SecondaryBot'], auth: 'admin' },

  // LINE Webhook
  'POST /api/line/webhook': { summary: 'LINE Webhook 入口', tags: ['LINE'], auth: false },
  'POST /api/line/callback': { summary: 'LINE OAuth Callback', tags: ['LINE'], auth: false },

  // 推播/排程
  'POST /api/push/test': { summary: '測試推播', tags: ['Push'], auth: 'admin' },
  'GET /api/push/history': { summary: '推播歷史', tags: ['Push'], auth: 'admin' },

  // 設定
  'GET /api/settings': { summary: '取得公開設定', tags: ['Settings'], auth: false },
  'PUT /api/settings': { summary: '更新設定', tags: ['Settings'], auth: 'admin' },

  // 健康檢查
  'GET /health': { summary: '健康檢查 (Render/負載平衡器用)', tags: ['Health'], auth: false },

  // 靜態頁面 (SPA fallback)
  'GET /': { summary: '首頁 (SPA)', tags: ['Pages'], auth: false },
  'GET /timetable/': { summary: '課表頁', tags: ['Pages'], auth: false },
  'GET /me/': { summary: '個人/排行榜頁', tags: ['Pages'], auth: false },
  'GET /admin/': { summary: '管理後台頁', tags: ['Pages'], auth: 'admin' },
  'GET /guide/': { summary: '使用指南頁', tags: ['Pages'], auth: false },
  'GET /confirm-task/': { summary: '確認任務頁', tags: ['Pages'], auth: false },
  'GET /privacy/': { summary: '隱私權政策頁', tags: ['Pages'], auth: false },
  'GET /terms/': { summary: '服務條款頁', tags: ['Pages'], auth: false },
};

// 生成 OpenAPI 文件
const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'SmartReminder API',
    version: '1.5.1',
    description: 'SmartReminder 後端 API 規格 (自動掃描 server/index.js 產生)',
    contact: { name: 'SmartReminder Team' },
  },
  servers: [
    { url: 'https://smartreminder-cwaw.onrender.com', description: 'Render 生產環境' },
    { url: 'http://localhost:3001', description: '本地開發環境' },
  ],
  tags: [
    { name: 'Auth', description: '認證相關' },
    { name: 'Todos', description: '待辦事項 CRUD' },
    { name: 'Timetable', description: '課表管理' },
    { name: 'Leaderboard', description: '排行榜' },
    { name: 'Contributions', description: '貢獻分數' },
    { name: 'Admin', description: '管理員功能' },
    { name: 'SecondaryBot', description: '副機器人控制' },
    { name: 'LINE', description: 'LINE Webhook/OAuth' },
    { name: 'Push', description: '推播/排程' },
    { name: 'Settings', description: '系統設定' },
    { name: 'Health', description: '健康檢查' },
    { name: 'Pages', description: '前端頁面路由' },
  ],
  components: {
    securitySchemes: {
      BearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Authorization: Bearer <access_token>',
      },
      AdminKey: {
        type: 'apiKey',
        in: 'header',
        name: 'X-Admin-Key',
        description: '管理員金鑰',
      },
    },
    schemas: {
      Error: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: false },
          error: { type: 'string', example: '錯誤訊息' },
          code: { type: 'string', example: 'ERROR_CODE' },
        },
      },
      Success: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: true },
          data: { type: 'object' },
        },
      },
      Todo: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          user_id: { type: 'string' },
          title: { type: 'string' },
          description: { type: 'string' },
          completed: { type: 'boolean' },
          due_date: { type: 'string', format: 'date' },
          due_time: { type: 'string', format: 'time' },
          category: { type: 'string' },
          priority: { type: 'integer', minimum: 0, maximum: 3 },
          created_at: { type: 'string', format: 'date-time' },
          updated_at: { type: 'string', format: 'date-time' },
        },
      },
      TimetableEntry: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          user_id: { type: 'string' },
          day_of_week: { type: 'integer', minimum: 1, maximum: 7 },
          period: { type: 'integer', minimum: 1, maximum: 8 },
          subject: { type: 'string' },
          teacher: { type: 'string' },
          classroom: { type: 'string' },
          color: { type: 'string' },
        },
      },
      LeaderboardEntry: {
        type: 'object',
        properties: {
          rank: { type: 'integer' },
          user_id: { type: 'string' },
          display_name: { type: 'string' },
          score: { type: 'integer' },
          completed_count: { type: 'integer' },
        },
      },
      SecondaryBotStatus: {
        type: 'object',
        properties: {
          online: { type: 'boolean' },
          status: { type: 'string', enum: ['idle', 'initializing', 'waiting_scan', 'waiting_pin', 'logged_in', 'error'] },
          login_status: { type: 'string' },
          connectedClients: { type: 'integer' },
          user: {
            type: 'object',
            properties: {
              displayName: { type: 'string' },
              mid: { type: 'string' },
            },
          },
          error: { type: 'string' },
        },
      },
    },
  },
  paths: {},
};

// 將路由轉為 OpenAPI paths
for (const route of routes) {
  const detail = apiDetails[`${route.method} ${route.path}`] || apiDetails[route.path] || {};
  const pathKey = route.path.replace(/:(\w+)/g, '{$1}');

  if (!openapi.paths[pathKey]) {
    openapi.paths[pathKey] = {};
  }

  const security = [];
  if (detail.auth === 'admin') {
    security.push({ BearerAuth: [] }, { AdminKey: [] });
  } else if (detail.auth === true) {
    security.push({ BearerAuth: [] });
  }

  openapi.paths[pathKey][route.method.toLowerCase()] = {
    tags: detail.tags || ['Default'],
    summary: detail.summary || `${route.method} ${route.path}`,
    security: security.length ? security : undefined,
    responses: {
      '200': {
        description: '成功',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/Success' },
          },
        },
      },
      '400': { $ref: '#/components/responses/BadRequest' },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '403': { $ref: '#/components/responses/Forbidden' },
      '500': { $ref: '#/components/responses/InternalError' },
    },
  };
}

// 通用回應
openapi.components.responses = {
  BadRequest: {
    description: '請求參數錯誤',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
  Unauthorized: {
    description: '未授權 / Token 失效',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
  Forbidden: {
    description: '權限不足 (需管理員)',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
  InternalError: {
    description: '伺服器內部錯誤',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
};

console.log(JSON.stringify(openapi, null, 2));