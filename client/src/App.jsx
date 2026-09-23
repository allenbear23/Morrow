import React, { useState, useEffect } from 'react';
import {
  Calendar,
  Clock,
  Settings,
  Plus,
  Send,
  Trash2,
  X,
  CheckCircle2,
  AlertCircle,
  MapPin,
  User,
  RotateCw,
  LayoutGrid,
  List,
  Sparkles,
  FileText,
  AlertTriangle,
  Briefcase,
  BookOpen
} from 'lucide-react';

const DAYS = [
  { id: 1, name: '週一', short: '一' },
  { id: 2, name: '週二', short: '二' },
  { id: 3, name: '週三', short: '三' },
  { id: 4, name: '週四', short: '四' },
  { id: 5, name: '週五', short: '五' },
  { id: 6, name: '週六', short: '六' },
  { id: 7, name: '週日', short: '日' },
];

const CATEGORIES = [
  { id: 'course', name: '課程', icon: '📘', color: '#4F46E5', badgeClass: 'badge-course' },
  { id: 'exam', name: '考試', icon: '🚨', color: '#EF4444', badgeClass: 'badge-exam' },
  { id: 'homework', name: '作業', icon: '📝', color: '#F59E0B', badgeClass: 'badge-homework' },
  { id: 'bring', name: '帶東西', icon: '🎒', color: '#10B981', badgeClass: 'badge-bring' },
  { id: 'other', name: '其他', icon: '📌', color: '#8B5CF6', badgeClass: 'badge-other' },
];

const TIME_SLOTS = [
  { hour: 8, label: '08:00', period: '第 1 節 (08:10-09:00)' },
  { hour: 9, label: '09:00', period: '第 2 節 (09:10-10:00)' },
  { hour: 10, label: '10:00', period: '第 3 節 (10:10-11:00)' },
  { hour: 11, label: '11:00', period: '第 4 節 (11:10-12:00)' },
  { hour: 12, label: '12:00', period: '午休 (12:00-13:20)' },
  { hour: 13, label: '13:00', period: '第 5 節 (13:20-14:10)' },
  { hour: 14, label: '14:00', period: '第 6 節 (14:20-15:10)' },
  { hour: 15, label: '15:00', period: '第 7 節 (15:20-16:10)' },
  { hour: 16, label: '16:00', period: '第 8 節 (16:20-17:10)' },
  { hour: 17, label: '17:00', period: '第 9 節 (17:20-18:10)' },
  { hour: 18, label: '18:00', period: '第 10 節 (18:20-19:10)' },
  { hour: 19, label: '19:00', period: '第 11 節 (19:20-20:10)' },
  { hour: 20, label: '20:00', period: '第 12 節 (20:20-21:10)' },
  { hour: 21, label: '21:00', period: '夜間 (21:00-22:00)' },
];

const PRESET_COLORS = [
  '#4F46E5', '#EF4444', '#F59E0B', '#10B981',
  '#2563EB', '#0D9488', '#8B5CF6', '#EC4899'
];

const QUICK_PERIODS = [
  { name: '第1節', start: '08:10', end: '09:00' },
  { name: '第2節', start: '09:10', end: '10:00' },
  { name: '第3節', start: '10:10', end: '11:00' },
  { name: '第4節', start: '11:10', end: '12:00' },
  { name: '第5節', start: '13:20', end: '14:10' },
  { name: '第6節', start: '14:20', end: '15:10' },
  { name: '第7節', start: '15:20', end: '16:10' },
  { name: '第8節', start: '16:20', end: '17:10' },
  { name: '第9節', start: '17:20', end: '18:10' },
  { name: '晚上1', start: '18:30', end: '20:00' },
  { name: '晚上2', start: '20:10', end: '21:40' },
];

export default function App() {
  const [schedules, setSchedules] = useState([]);
  const [settings, setSettings] = useState({
    line_channel_access_token: '',
    line_group_id: '',
    remind_time: '17:00',
    is_active: '1',
    last_detected_group_id: ''
  });
  const [viewMode, setViewMode] = useState('timetable'); // 'timetable' | 'agenda'
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState(null);

  // Modals
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [previewData, setPreviewData] = useState(null);

  // Form State
  const [formData, setFormData] = useState({
    id: null,
    title: '',
    category: 'course',
    day_of_week: 1,
    start_time: '09:00',
    end_time: '10:00',
    location: '',
    instructor: '',
    color: '#4F46E5',
    note: '',
    is_recurring: 1,
    specific_date: ''
  });

  const [testSending, setTestSending] = useState(false);

  // 當前星期計算
  const todayJs = new Date().getDay();
  const todayDayOfWeek = todayJs === 0 ? 7 : todayJs;
  const tomorrowDayOfWeek = todayDayOfWeek === 7 ? 1 : todayDayOfWeek + 1;

  // 顯示提示訊息
  const showToast = (message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  };

  // 載入行程資料
  const fetchSchedules = async () => {
    try {
      const res = await fetch('/api/schedules');
      const json = await res.json();
      if (json.success) {
        setSchedules(json.data);
      }
    } catch (err) {
      showToast('無法取得課表資料', 'error');
    }
  };

  // 載入系統設定
  const fetchSettings = async () => {
    try {
      const res = await fetch('/api/settings');
      const json = await res.json();
      if (json.success) {
        setSettings(prev => ({ ...prev, ...json.data }));
      }
    } catch (err) {
      console.error('取得設定失敗', err);
    }
  };

  useEffect(() => {
    Promise.all([fetchSchedules(), fetchSettings()]).finally(() => setLoading(false));
  }, []);

  // 開啟新增視窗
  const handleOpenCreate = (dayOfWeek = 1, defaultHour = 9, cat = 'course') => {
    const startStr = `${String(defaultHour).padStart(2, '0')}:00`;
    const endStr = `${String(defaultHour + 1).padStart(2, '0')}:00`;
    const defaultColor = CATEGORIES.find(c => c.id === cat)?.color || '#4F46E5';

    setFormData({
      id: null,
      title: '',
      category: cat,
      day_of_week: dayOfWeek,
      start_time: startStr,
      end_time: endStr,
      location: '',
      instructor: '',
      color: defaultColor,
      note: '',
      is_recurring: 1,
      specific_date: ''
    });
    setIsEditOpen(true);
  };

  // 開啟編輯視窗
  const handleOpenEdit = (item, e) => {
    if (e) e.stopPropagation();
    const itemCat = item.category || 'course';
    setFormData({
      id: item.id,
      title: item.title,
      category: itemCat,
      day_of_week: item.day_of_week || 1,
      start_time: item.start_time,
      end_time: item.end_time,
      location: item.location || '',
      instructor: item.instructor || '',
      color: item.color || CATEGORIES.find(c => c.id === itemCat)?.color || '#4F46E5',
      note: item.note || '',
      is_recurring: item.is_recurring,
      specific_date: item.specific_date || ''
    });
    setIsEditOpen(true);
  };

  // 切換類別時，自動套用專屬代表色
  const handleSelectCategory = (catId) => {
    const matched = CATEGORIES.find(c => c.id === catId);
    setFormData(prev => ({
      ...prev,
      category: catId,
      color: matched ? matched.color : prev.color
    }));
  };

  // 儲存行程 (新增或更新)
  const handleSaveSchedule = async (e) => {
    e.preventDefault();
    if (!formData.title.trim()) {
      showToast('請填寫項目名稱', 'error');
      return;
    }

    try {
      const url = formData.id ? `/api/schedules/${formData.id}` : '/api/schedules';
      const method = formData.id ? 'PUT' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData)
      });
      const json = await res.json();

      if (json.success) {
        showToast(formData.id ? '項目已更新' : '已新增行程項目');
        setIsEditOpen(false);
        fetchSchedules();
      } else {
        showToast(json.error || '儲存失敗', 'error');
      }
    } catch (err) {
      showToast('網路錯誤，無法儲存', 'error');
    }
  };

  // 刪除行程
  const handleDeleteSchedule = async () => {
    if (!formData.id) return;
    if (!confirm(`確定要刪除「${formData.title}」嗎？`)) return;

    try {
      const res = await fetch(`/api/schedules/${formData.id}`, { method: 'DELETE' });
      const json = await res.json();
      if (json.success) {
        showToast('已刪除項目');
        setIsEditOpen(false);
        fetchSchedules();
      } else {
        showToast(json.error || '刪除失敗', 'error');
      }
    } catch (err) {
      showToast('刪除失敗', 'error');
    }
  };

  // 儲存系統設定
  const handleSaveSettings = async (e) => {
    e.preventDefault();
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings)
      });
      const json = await res.json();
      if (json.success) {
        showToast('LINE 推播設定已更新並套用排程');
        setIsSettingsOpen(false);
      } else {
        showToast(json.error || '設定更新失敗', 'error');
      }
    } catch (err) {
      showToast('網路連線失敗', 'error');
    }
  };

  // 預覽明日課表
  const handleOpenPreview = async () => {
    try {
      const res = await fetch('/api/preview-tomorrow');
      const json = await res.json();
      if (json.success) {
        setPreviewData(json);
        setIsPreviewOpen(true);
      } else {
        showToast('載入預覽失敗', 'error');
      }
    } catch (err) {
      showToast('無法取得明日預覽', 'error');
    }
  };

  // 立即發送測試訊息到 LINE
  const handleSendTest = async () => {
    setTestSending(true);
    try {
      const res = await fetch('/api/send-test', { method: 'POST' });
      const json = await res.json();
      if (json.success) {
        showToast('🎉 明日行程已成功推播至 LINE 群組！');
      } else {
        showToast(`發送失敗: ${json.error}`, 'error');
      }
    } catch (err) {
      showToast('發送失敗，請檢查網路或後端狀態', 'error');
    } finally {
      setTestSending(false);
    }
  };

  // 依據類別過濾項目
  const filteredSchedules = schedules.filter(item => {
    if (selectedCategory === 'all') return true;
    return (item.category || 'course') === selectedCategory;
  });

  // 依據時間與星期過濾行程
  const getSchedulesAtSlot = (dayId, hour) => {
    return filteredSchedules.filter(item => {
      if (item.is_recurring && item.day_of_week === dayId) {
        const itemHour = parseInt(item.start_time.split(':')[0], 10);
        return itemHour === hour;
      }
      return false;
    });
  };

  return (
    <div className="app-container">
      {/* Toast Alert */}
      {toast && (
        <div style={{
          position: 'fixed',
          top: '20px',
          right: '20px',
          zIndex: 100,
          display: 'flex',
          alignItems: 'center',
          gap: '0.5rem',
          padding: '0.75rem 1.25rem',
          borderRadius: '10px',
          backgroundColor: toast.type === 'error' ? '#ef4444' : '#10b981',
          color: '#ffffff',
          boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
          fontSize: '0.875rem',
          fontWeight: '600'
        }}>
          {toast.type === 'error' ? <AlertCircle size={18} /> : <CheckCircle2 size={18} />}
          {toast.message}
        </div>
      )}

      {/* Top Navigation */}
      <header className="navbar">
        <div className="brand-section">
          <div className="brand-logo">
            <Calendar size={22} />
          </div>
          <div>
            <div className="brand-title">
              智慧課表行事曆
              <span className="status-tag">
                <span className="status-dot"></span>
                {settings.is_active === '1' ? `每日 ${settings.remind_time} 自動提醒` : '提醒已暫停'}
              </span>
            </div>
            <div className="brand-subtitle">Smart Timetable & LINE Auto Reminder System</div>
          </div>
        </div>

        <div className="nav-actions">
          <button className="btn btn-outline" onClick={handleOpenPreview} title="預覽明天要發送的訊息">
            <Send size={15} />
            明日推播預覽
          </button>
          <button className="btn btn-outline" onClick={() => setIsSettingsOpen(true)}>
            <Settings size={15} />
            LINE 設定
          </button>
          <button className="btn btn-primary" onClick={() => handleOpenCreate(todayDayOfWeek, 9)}>
            <Plus size={16} />
            新增行程
          </button>
        </div>
      </header>

      {/* Controls & Filter Bar */}
      <div className="control-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', flexWrap: 'wrap' }}>
          <div className="view-toggle">
            <button
              className={`view-toggle-btn ${viewMode === 'timetable' ? 'active' : ''}`}
              onClick={() => setViewMode('timetable')}
            >
              <LayoutGrid size={15} />
              週課表格
            </button>
            <button
              className={`view-toggle-btn ${viewMode === 'agenda' ? 'active' : ''}`}
              onClick={() => setViewMode('agenda')}
            >
              <List size={15} />
              清單日程
            </button>
          </div>

          {/* 類別篩選器與代表色圖例 */}
          <div className="category-filters">
            <span style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b' }}>類別：</span>
            <button
              className={`cat-filter-btn ${selectedCategory === 'all' ? 'active' : ''}`}
              onClick={() => setSelectedCategory('all')}
            >
              全部 ({schedules.length})
            </button>
            {CATEGORIES.map(cat => {
              const count = schedules.filter(s => (s.category || 'course') === cat.id).length;
              return (
                <button
                  key={cat.id}
                  className={`cat-filter-btn ${selectedCategory === cat.id ? 'active' : ''}`}
                  onClick={() => setSelectedCategory(cat.id)}
                  style={{
                    borderColor: selectedCategory === cat.id ? cat.color : undefined,
                    backgroundColor: selectedCategory === cat.id ? cat.color : undefined,
                    color: selectedCategory === cat.id ? '#ffffff' : undefined
                  }}
                >
                  <span>{cat.icon}</span>
                  <span>{cat.name}</span>
                  <span style={{ opacity: 0.8, fontSize: '0.7rem' }}>({count})</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="notice-pill">
          <Clock size={14} color="#4F46E5" />
          <span>今天是 <strong>{DAYS.find(d => d.id === todayDayOfWeek)?.name}</strong>，系統將於每日 <strong>{settings.remind_time}</strong> 自動發送明日（{DAYS.find(d => d.id === tomorrowDayOfWeek)?.name}）行程到 LINE。</span>
        </div>
      </div>

      {/* Main Content */}
      <main className="main-content">
        {loading ? (
          <div style={{ textAlign: 'center', padding: '4rem', color: '#64748b' }}>
            <RotateCw size={24} className="spin" style={{ animation: 'spin 1s linear infinite' }} />
            <div style={{ marginTop: '0.75rem', fontWeight: 600 }}>載入行程資料中...</div>
          </div>
        ) : viewMode === 'timetable' ? (
          /* 週課表格視圖 */
          <div className="timetable-container">
            <div className="timetable-header">
              <div className="th-time-label">時間</div>
              {DAYS.map(day => (
                <div
                  key={day.id}
                  className={`th-day ${day.id === todayDayOfWeek ? 'is-today' : ''} ${day.id === tomorrowDayOfWeek ? 'is-tomorrow' : ''}`}
                >
                  <div className="th-day-name">{day.name}</div>
                  {day.id === todayDayOfWeek && <span className="th-day-badge">今天</span>}
                  {day.id === tomorrowDayOfWeek && <span className="th-day-badge">明日提醒</span>}
                </div>
              ))}
            </div>

            <div className="timetable-body">
              {TIME_SLOTS.map(slot => (
                <div key={slot.hour} className="time-row">
                  <div className="time-cell-label">
                    <span>{slot.label}</span>
                  </div>

                  {DAYS.map(day => {
                    const slotItems = getSchedulesAtSlot(day.id, slot.hour);
                    return (
                      <div
                        key={day.id}
                        className={`time-cell-slot ${day.id === todayDayOfWeek ? 'is-today-col' : ''}`}
                        onClick={() => handleOpenCreate(day.id, slot.hour)}
                      >
                        {slotItems.map(item => {
                          const cat = CATEGORIES.find(c => c.id === item.category) || CATEGORIES[0];
                          const itemBg = item.color || cat.color;

                          return (
                            <div
                              key={item.id}
                              className="schedule-card"
                              style={{ backgroundColor: itemBg }}
                              onClick={(e) => handleOpenEdit(item, e)}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                                <span style={{ fontSize: '0.75rem' }}>{cat.icon}</span>
                                <span className="schedule-title">{item.title}</span>
                              </div>
                              <div className="schedule-time">{item.start_time} - {item.end_time}</div>
                              {item.location && (
                                <div className="schedule-meta">
                                  <MapPin size={11} /> {item.location}
                                </div>
                              )}
                              {item.note && (
                                <div className="schedule-meta" style={{ opacity: 0.9 }}>
                                  📝 {item.note}
                                </div>
                              )}
                            </div>
                          );
                        })}

                        <button className="slot-add-btn" title="新增此時段行程">
                          <Plus size={14} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        ) : (
          /* 清單日程視圖 */
          <div className="agenda-grid">
            {DAYS.map(day => {
              const dayItems = filteredSchedules.filter(s => s.is_recurring && s.day_of_week === day.id);
              return (
                <div key={day.id} className="agenda-day-card">
                  <div className="agenda-day-header">
                    <div className="agenda-day-title">
                      {day.name}
                      {day.id === todayDayOfWeek && <span className="th-day-badge" style={{ marginLeft: '6px' }}>今天</span>}
                      {day.id === tomorrowDayOfWeek && <span className="th-day-badge" style={{ marginLeft: '6px', background: '#06b6d4' }}>明日推播</span>}
                    </div>
                    <button
                      className="btn btn-outline btn-sm"
                      onClick={() => handleOpenCreate(day.id, 9)}
                    >
                      <Plus size={12} /> 新增
                    </button>
                  </div>

                  <div className="agenda-day-body">
                    {dayItems.length === 0 ? (
                      <div className="agenda-empty">今日無排定項目</div>
                    ) : (
                      dayItems.map(item => {
                        const cat = CATEGORIES.find(c => c.id === item.category) || CATEGORIES[0];
                        return (
                          <div
                            key={item.id}
                            className="agenda-item"
                            style={{ borderLeftColor: item.color || cat.color }}
                            onClick={() => handleOpenEdit(item)}
                          >
                            <div className="agenda-item-header">
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <span className={`category-badge ${cat.badgeClass}`}>
                                  {cat.icon} {cat.name}
                                </span>
                                <span className="agenda-item-title">{item.title}</span>
                              </div>
                              <span className="agenda-item-time">{item.start_time} - {item.end_time}</span>
                            </div>
                            {item.location && (
                              <div style={{ fontSize: '0.75rem', color: '#64748b', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                <MapPin size={12} /> {item.location}
                              </div>
                            )}
                            {item.instructor && (
                              <div style={{ fontSize: '0.75rem', color: '#64748b', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                <User size={12} /> {item.instructor}
                              </div>
                            )}
                            {item.note && (
                              <div style={{ fontSize: '0.75rem', color: '#475569', marginTop: '2px', background: '#f1f5f9', padding: '2px 6px', borderRadius: '4px' }}>
                                備註：{item.note}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* 新增 / 編輯行程 Modal */}
      {isEditOpen && (
        <div className="modal-overlay" onClick={() => setIsEditOpen(false)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <form onSubmit={handleSaveSchedule}>
              <div className="modal-header">
                <div className="modal-title">
                  <Calendar size={18} color="#4F46E5" />
                  {formData.id ? '編輯行程 / 事項' : '新增行程 / 事項'}
                </div>
                <button type="button" className="modal-close-btn" onClick={() => setIsEditOpen(false)}>
                  <X size={18} />
                </button>
              </div>

              <div className="modal-body">
                {/* 代表色分類選擇器 */}
                <div className="form-group">
                  <label className="form-label">選擇類型（自動套用代表色）*</label>
                  <div className="category-btn-group">
                    {CATEGORIES.map(cat => {
                      const isSelected = formData.category === cat.id;
                      return (
                        <button
                          type="button"
                          key={cat.id}
                          className={`category-select-btn ${isSelected ? 'selected' : ''}`}
                          style={{
                            borderColor: isSelected ? cat.color : undefined,
                            backgroundColor: isSelected ? `${cat.color}15` : undefined,
                            color: isSelected ? cat.color : undefined
                          }}
                          onClick={() => handleSelectCategory(cat.id)}
                        >
                          <span style={{ fontSize: '1.25rem' }}>{cat.icon}</span>
                          <span>{cat.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label">名稱 / 課程 / 事項 *</label>
                  <input
                    type="text"
                    required
                    className="form-input"
                    placeholder={
                      formData.category === 'exam' ? '例如：微積分期中考、線性代數小考' :
                      formData.category === 'homework' ? '例如：繳交演算法作業、專案進度報告' :
                      formData.category === 'bring' ? '例如：帶筆電、帶計算機、帶實驗衣' :
                      '例如：演算法、計算機組織、專案會議'
                    }
                    value={formData.title}
                    onChange={e => setFormData({ ...formData, title: e.target.value })}
                  />
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label className="form-label">每週星期幾</label>
                    <select
                      className="form-select"
                      value={formData.day_of_week}
                      onChange={e => setFormData({ ...formData, day_of_week: parseInt(e.target.value, 10) })}
                    >
                      {DAYS.map(d => (
                        <option key={d.id} value={d.id}>{d.name}</option>
                      ))}
                    </select>
                  </div>

                  <div className="form-group">
                    <label className="form-label">自訂卡片顏色</label>
                    <div className="color-picker" style={{ marginTop: '4px' }}>
                      {PRESET_COLORS.map(c => (
                        <div
                          key={c}
                          className={`color-option ${formData.color === c ? 'selected' : ''}`}
                          style={{ backgroundColor: c }}
                          onClick={() => setFormData({ ...formData, color: c })}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                {/* 常用節次快速填寫 */}
                <div className="form-group">
                  <label className="form-label">常用節次快速填寫</label>
                  <div className="quick-periods">
                    {QUICK_PERIODS.map(p => (
                      <button
                        type="button"
                        key={p.name}
                        className="period-chip"
                        onClick={() => setFormData({ ...formData, start_time: p.start, end_time: p.end })}
                      >
                        {p.name} ({p.start})
                      </button>
                    ))}
                  </div>
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label className="form-label">開始時間 *</label>
                    <input
                      type="time"
                      required
                      className="form-input"
                      value={formData.start_time}
                      onChange={e => setFormData({ ...formData, start_time: e.target.value })}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">結束時間 *</label>
                    <input
                      type="time"
                      required
                      className="form-input"
                      value={formData.end_time}
                      onChange={e => setFormData({ ...formData, end_time: e.target.value })}
                    />
                  </div>
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label className="form-label">地點 / 教室</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="例如：資電館 201、工程館 102"
                      value={formData.location}
                      onChange={e => setFormData({ ...formData, location: e.target.value })}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">講師 / 相關人員</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="例如：林教授、助教"
                      value={formData.instructor}
                      onChange={e => setFormData({ ...formData, instructor: e.target.value })}
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label">備註資訊 (會於 LINE 提醒中呈現)</label>
                  <textarea
                    className="form-textarea"
                    rows={2}
                    placeholder="例如：需繳交紙本報告、帶筆電、包含第 1 至 4 章..."
                    value={formData.note}
                    onChange={e => setFormData({ ...formData, note: e.target.value })}
                  />
                </div>
              </div>

              <div className="modal-footer">
                <div>
                  {formData.id && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={handleDeleteSchedule}
                    >
                      <Trash2 size={14} /> 刪除
                    </button>
                  )}
                </div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button type="button" className="btn btn-outline" onClick={() => setIsEditOpen(false)}>
                    取消
                  </button>
                  <button type="submit" className="btn btn-primary">
                    儲存項目
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 明日推播預覽 & 手動發送 Modal */}
      {isPreviewOpen && previewData && (
        <div className="modal-overlay" onClick={() => setIsPreviewOpen(false)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title">
                <Sparkles size={18} color="#06b6d4" />
                明日行程 LINE 推播預覽
              </div>
              <button type="button" className="modal-close-btn" onClick={() => setIsPreviewOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="modal-body">
              <div className="hint-box">
                以下為系統即將於每日 <strong>{settings.remind_time}</strong> 自動推播到指定 LINE 群組的內容（包含考試、作業與帶東西的標籤）。
              </div>

              <div>
                <div style={{ fontSize: '0.8rem', fontWeight: 600, color: '#64748b', marginBottom: '0.4rem' }}>
                  目標日期：{previewData.targetDate} ({previewData.dayName})
                </div>

                <div className="line-chat-mockup">
                  <div className="line-badge">LINE 訊息預覽</div>
                  <div className="line-bubble">
                    {previewData.previewText}
                  </div>
                </div>
              </div>
            </div>

            <div className="modal-footer">
              <button type="button" className="btn btn-outline" onClick={() => setIsPreviewOpen(false)}>
                關閉
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={testSending}
                onClick={handleSendTest}
              >
                <Send size={15} />
                {testSending ? '發送中...' : '立即發送測試訊息到 LINE'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* LINE 與排程設定 Modal */}
      {isSettingsOpen && (
        <div className="modal-overlay" onClick={() => setIsSettingsOpen(false)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <form onSubmit={handleSaveSettings}>
              <div className="modal-header">
                <div className="modal-title">
                  <Settings size={18} color="#4F46E5" />
                  LINE 機器人與自動提醒設定
                </div>
                <button type="button" className="modal-close-btn" onClick={() => setIsSettingsOpen(false)}>
                  <X size={18} />
                </button>
              </div>

              <div className="modal-body">
                <div className="hint-box">
                  <div style={{ fontWeight: 600, marginBottom: '4px' }}>📌 設定指引：</div>
                  1. 登入 <a href="https://developers.line.biz/" target="_blank" rel="noreferrer" style={{ color: '#0284c7' }}>LINE Developers</a> 建立 Messaging API Channel。<br />
                  2. 在 Messaging API 頁籤取得 <strong>Channel access token (long-lived)</strong>。<br />
                  3. 將 Bot 加入您的目標群組，並輸入該群組的 <strong>Group ID</strong>。
                </div>

                <div className="form-group">
                  <label className="form-label">LINE Channel Access Token *</label>
                  <input
                    type="password"
                    className="form-input"
                    placeholder="貼上 LINE Channel Access Token"
                    value={settings.line_channel_access_token || ''}
                    onChange={e => setSettings({ ...settings, line_channel_access_token: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">目標 LINE Group ID / User ID *</label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="例如：C1234567890abcdef..."
                    value={settings.line_group_id || ''}
                    onChange={e => setSettings({ ...settings, line_group_id: e.target.value })}
                  />
                  {settings.last_detected_group_id && (
                    <div style={{ fontSize: '0.75rem', color: '#059669', marginTop: '3px' }}>
                      💡 最近偵測到的群組 ID: <code>{settings.last_detected_group_id}</code>{' '}
                      <button
                        type="button"
                        style={{ border: 'none', background: 'none', color: '#4F46E5', cursor: 'pointer', textDecoration: 'underline' }}
                        onClick={() => setSettings({ ...settings, line_group_id: settings.last_detected_group_id })}
                      >
                        直接填入
                      </button>
                    </div>
                  )}
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label className="form-label">每日下午提醒時間</label>
                    <input
                      type="time"
                      className="form-input"
                      value={settings.remind_time || '17:00'}
                      onChange={e => setSettings({ ...settings, remind_time: e.target.value })}
                    />
                  </div>

                  <div className="form-group">
                    <label className="form-label">自動提醒狀態</label>
                    <select
                      className="form-select"
                      value={settings.is_active || '1'}
                      onChange={e => setSettings({ ...settings, is_active: e.target.value })}
                    >
                      <option value="1">🟢 啟用每日自動推播</option>
                      <option value="0">⚪ 暫停自動推播</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="modal-footer">
                <button type="button" className="btn btn-outline" onClick={() => setIsSettingsOpen(false)}>
                  取消
                </button>
                <button type="submit" className="btn btn-primary">
                  儲存並套用設定
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
