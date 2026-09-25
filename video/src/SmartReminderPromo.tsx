import React from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
  Sequence,
  staticFile,
  Img,
} from "remotion";
import {
  Calendar,
  Sparkles,
  ArrowRight,
  BellRing,
  Smartphone,
  Sliders,
  CheckCircle,
  Layers,
} from "lucide-react";

const COLORS = {
  bg: "#FAF6ED",
  dark: "#121214",
  yellow: "#FFD027",
  coral: "#FF5E5B",
  cyan: "#00CECB",
  green: "#2EC4B6",
  purple: "#845EC2",
  orange: "#FF9671",
  white: "#FFFFFF",
};

const brutalBox = (bg = COLORS.white) => ({
  backgroundColor: bg,
  border: `3px solid ${COLORS.dark}`,
  boxShadow: `6px 6px 0px ${COLORS.dark}`,
  borderRadius: "14px",
});

// Scene 1: Real Desktop Schedule Overview (0 - 100 frames, 0s - 3.3s)
const Scene1ScheduleOverview: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const titleSpring = spring({
    frame,
    fps,
    config: { damping: 12, stiffness: 100 },
  });

  const cardSpring = spring({
    frame: frame - 10,
    fps,
    config: { damping: 14, stiffness: 80 },
  });

  const badgeSpring = spring({
    frame: frame - 5,
    fps,
    config: { damping: 10, stiffness: 120 },
  });

  return (
    <AbsoluteFill
      style={{
        display: "flex",
        flexDirection: "column",
        padding: "40px 60px",
        justifyContent: "space-between",
      }}
    >
      {/* Top Banner */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
          <div
            style={{
              ...brutalBox(COLORS.yellow),
              padding: "8px 20px",
              fontWeight: 900,
              fontSize: "22px",
              display: "flex",
              alignItems: "center",
              gap: "8px",
              transform: `scale(${badgeSpring})`,
            }}
          >
            <Sparkles size={22} />
            <span>真實系統展示</span>
          </div>
          <h1
            style={{
              fontSize: "42px",
              fontWeight: 900,
              margin: 0,
              color: COLORS.dark,
              transform: `scale(${titleSpring})`,
            }}
          >
            班級課表提醒系統 × LINE MINI App
          </h1>
        </div>

        <div
          style={{
            ...brutalBox(COLORS.white),
            padding: "8px 18px",
            fontSize: "18px",
            fontWeight: 800,
          }}
        >
          高二10班・週次課表可視化
        </div>
      </div>

      {/* Main Real Screenshot with Brutalist Browser Frame */}
      <div
        style={{
          ...brutalBox(COLORS.white),
          flex: 1,
          marginTop: "20px",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          transform: `scale(${Math.max(0, cardSpring)})`,
          boxShadow: `10px 10px 0px ${COLORS.dark}`,
        }}
      >
        {/* Browser Top Bar */}
        <div
          style={{
            background: "#EBEBEB",
            borderBottom: `3px solid ${COLORS.dark}`,
            padding: "10px 20px",
            display: "flex",
            alignItems: "center",
            gap: "10px",
          }}
        >
          <div style={{ width: 14, height: 14, borderRadius: "50%", background: "#FF5F56", border: "1.5px solid #111" }} />
          <div style={{ width: 14, height: 14, borderRadius: "50%", background: "#FFBD2E", border: "1.5px solid #111" }} />
          <div style={{ width: 14, height: 14, borderRadius: "50%", background: "#27C93F", border: "1.5px solid #111" }} />
          <div
            style={{
              background: "#FFF",
              padding: "4px 16px",
              borderRadius: "6px",
              border: "1.5px solid #111",
              fontSize: "15px",
              fontWeight: 700,
              marginLeft: "12px",
              flex: 1,
              maxWidth: "480px",
            }}
          >
            https://smartreminder-cwaw.onrender.com
          </div>
        </div>

        {/* Screenshot Image */}
        <div style={{ flex: 1, overflow: "hidden", position: "relative" }}>
          <Img
            src={staticFile("screenshots/01_desktop_schedule.png")}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              objectPosition: "top center",
            }}
          />
        </div>
      </div>

      {/* Bottom Features Pill */}
      <div
        style={{
          display: "flex",
          gap: "16px",
          marginTop: "16px",
          justifyContent: "center",
        }}
      >
        {[
          "一秒切換 1~21 全學期週次",
          "當天專屬高亮提醒",
          "課堂待辦圓形角標 (🔴考試 / 🟠作業 / 🟢物品)",
          "LINE 官方帳號免下載直接開",
        ].map((feat) => (
          <div
            key={feat}
            style={{
              ...brutalBox(COLORS.yellow),
              padding: "6px 16px",
              fontSize: "16px",
              fontWeight: 800,
            }}
          >
            ✓ {feat}
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
};

// Scene 2: Real Lesson Modal & Mobile Bottom Sheet (90 - 210 frames, 3.0s - 7.0s)
const Scene2Modals: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const entrance = spring({
    frame,
    fps,
    config: { damping: 13, stiffness: 90 },
  });

  const panY = interpolate(frame, [0, 120], [0, -30], {
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill
      style={{
        display: "flex",
        flexDirection: "column",
        padding: "40px 60px",
      }}
    >
      {/* Title */}
      <div style={{ display: "flex", alignItems: "center", gap: "16px", marginBottom: "16px" }}>
        <div
          style={{
            ...brutalBox(COLORS.coral),
            color: "#FFF",
            padding: "8px 20px",
            fontWeight: 900,
            fontSize: "22px",
          }}
        >
          功能 01
        </div>
        <h2 style={{ fontSize: "40px", fontWeight: 900, margin: 0, color: COLORS.dark }}>
          課堂事項管理：四大標籤、週次防呆指引
        </h2>
      </div>

      {/* Two Showcase Columns: Left Desktop Modal, Right Mobile Bottom Sheet */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1.1fr 0.9fr",
          gap: "36px",
          flex: 1,
          transform: `scale(${Math.max(0, entrance)})`,
        }}
      >
        {/* Left: Desktop Lesson Modal */}
        <div
          style={{
            ...brutalBox(COLORS.white),
            padding: "16px",
            display: "flex",
            flexDirection: "column",
            boxShadow: `8px 8px 0px ${COLORS.dark}`,
          }}
        >
          <div
            style={{
              ...brutalBox(COLORS.yellow),
              padding: "6px 14px",
              fontWeight: 800,
              fontSize: "17px",
              alignSelf: "flex-start",
              marginBottom: "10px",
            }}
          >
            電腦端彈窗：點擊任意課堂立即查看
          </div>
          <div style={{ flex: 1, overflow: "hidden", borderRadius: "8px", border: "2px solid #222" }}>
            <Img
              src={staticFile("screenshots/02_desktop_modal.png")}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                objectPosition: "center 30%",
                transform: `translateY(${panY}px)`,
              }}
            />
          </div>
        </div>

        {/* Right: Mobile Bottom Sheet */}
        <div
          style={{
            ...brutalBox(COLORS.white),
            padding: "16px",
            display: "flex",
            flexDirection: "column",
            boxShadow: `8px 8px 0px ${COLORS.dark}`,
          }}
        >
          <div
            style={{
              ...brutalBox(COLORS.cyan),
              padding: "6px 14px",
              fontWeight: 800,
              fontSize: "17px",
              alignSelf: "flex-start",
              marginBottom: "10px",
            }}
          >
            手機端體驗：原生抽屜 Bottom Sheet
          </div>
          <div style={{ flex: 1, overflow: "hidden", borderRadius: "8px", border: "2px solid #222" }}>
            <Img
              src={staticFile("screenshots/06_mobile_bottom_sheet.png")}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "contain",
                objectPosition: "center center",
              }}
            />
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
};

// Scene 3: In-Place Editing & Mobile Keyboard Optimization (200 - 320 frames, 6.7s - 10.7s)
const Scene3Editing: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const entrance = spring({
    frame,
    fps,
    config: { damping: 13, stiffness: 90 },
  });

  return (
    <AbsoluteFill
      style={{
        display: "flex",
        flexDirection: "column",
        padding: "40px 60px",
      }}
    >
      {/* Title */}
      <div style={{ display: "flex", alignItems: "center", gap: "16px", marginBottom: "16px" }}>
        <div
          style={{
            ...brutalBox(COLORS.green),
            color: "#FFF",
            padding: "8px 20px",
            fontWeight: 900,
            fontSize: "22px",
          }}
        >
          功能 02
        </div>
        <h2 style={{ fontSize: "40px", fontWeight: 900, margin: 0, color: COLORS.dark }}>
          就地編輯功能 & 手機鍵盤防破版優化
        </h2>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1.1fr",
          gap: "36px",
          flex: 1,
          transform: `scale(${Math.max(0, entrance)})`,
        }}
      >
        {/* Real Editing Screenshot */}
        <div
          style={{
            ...brutalBox(COLORS.white),
            padding: "16px",
            display: "flex",
            flexDirection: "column",
            boxShadow: `8px 8px 0px ${COLORS.dark}`,
          }}
        >
          <div
            style={{
              ...brutalBox(COLORS.yellow),
              padding: "6px 14px",
              fontWeight: 800,
              fontSize: "17px",
              alignSelf: "flex-start",
              marginBottom: "10px",
            }}
          >
            真實畫面：點擊「編輯」就地切換類別與文字
          </div>
          <div style={{ flex: 1, overflow: "hidden", borderRadius: "8px", border: "2px solid #222" }}>
            <Img
              src={staticFile("screenshots/07_mobile_editing.png")}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "contain",
                objectPosition: "center center",
              }}
            />
          </div>
        </div>

        {/* Feature Explanations */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-around",
            padding: "10px 0",
          }}
        >
          {[
            {
              title: "就地修改類別與內容",
              desc: "無需開啟多層對話框，直接在列表內切換「考試、作業、帶東西、事項」，修改後立即同步伺服器。",
              color: COLORS.yellow,
            },
            {
              title: "手機鍵盤自適應防破版",
              desc: "整合 iOS/Android visualViewport，動態調整底部抽屜高度，鍵盤彈出時不遮擋輸入框與儲存按鈕。",
              color: COLORS.cyan,
            },
            {
              title: "自訂確認視窗與防呆",
              desc: "重大操作（如刪除事項）提供確認與復原防護，防止學生誤觸刪除重要課業日程。",
              color: COLORS.coral,
              textWhite: true,
            },
          ].map((item) => (
            <div
              key={item.title}
              style={{
                ...brutalBox(item.color),
                padding: "24px 30px",
                color: item.textWhite ? "#FFF" : COLORS.dark,
              }}
            >
              <h3 style={{ fontSize: "28px", fontWeight: 900, margin: "0 0 10px 0" }}>
                {item.title}
              </h3>
              <p style={{ fontSize: "19px", fontWeight: 700, margin: 0, lineHeight: 1.5 }}>
                {item.desc}
              </p>
            </div>
          ))}
        </div>
      </div>
    </AbsoluteFill>
  );
};

// Scene 4: Gemini AI Auto-Parsing (310 - 430 frames, 10.3s - 14.3s)
const Scene4AiParsing: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const entrance = spring({
    frame,
    fps,
    config: { damping: 13, stiffness: 90 },
  });

  return (
    <AbsoluteFill
      style={{
        display: "flex",
        flexDirection: "column",
        padding: "40px 60px",
      }}
    >
      {/* Title */}
      <div style={{ display: "flex", alignItems: "center", gap: "16px", marginBottom: "16px" }}>
        <div
          style={{
            ...brutalBox(COLORS.purple),
            color: "#FFF",
            padding: "8px 20px",
            fontWeight: 900,
            fontSize: "22px",
          }}
        >
          功能 03
        </div>
        <h2 style={{ fontSize: "40px", fontWeight: 900, margin: 0, color: COLORS.dark }}>
          ☆ AI 貼上：Gemini 智慧解析群組聯絡簿訊息
        </h2>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1.2fr 0.8fr",
          gap: "36px",
          flex: 1,
          transform: `scale(${Math.max(0, entrance)})`,
        }}
      >
        {/* Real Screenshot of AI Modal */}
        <div
          style={{
            ...brutalBox(COLORS.white),
            padding: "16px",
            display: "flex",
            flexDirection: "column",
            boxShadow: `8px 8px 0px ${COLORS.dark}`,
          }}
        >
          <div
            style={{
              ...brutalBox(COLORS.yellow),
              padding: "6px 14px",
              fontWeight: 800,
              fontSize: "17px",
              alignSelf: "flex-start",
              marginBottom: "10px",
            }}
          >
            真實系統截圖：AI 待辦事項智慧解析視窗
          </div>
          <div style={{ flex: 1, overflow: "hidden", borderRadius: "8px", border: "2px solid #222" }}>
            <Img
              src={staticFile("screenshots/03_desktop_ai_modal.png")}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                objectPosition: "center center",
              }}
            />
          </div>
        </div>

        {/* AI Capabilities Callout */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-around",
          }}
        >
          <div
            style={{
              ...brutalBox(COLORS.white),
              padding: "26px",
              boxShadow: `6px 6px 0px ${COLORS.dark}`,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "12px" }}>
              <Sparkles size={28} color={COLORS.purple} />
              <h3 style={{ fontSize: "26px", fontWeight: 900, margin: 0 }}>自然語言秒轉課表事項</h3>
            </div>
            <p style={{ fontSize: "18px", fontWeight: 700, color: "#444", lineHeight: 1.5 }}>
              直接把班級群組或老師發送的整段文字貼上，Gemini 模型自動辨識「星期、節次、科目、是考試還是作業」。
            </p>
          </div>

          <div
            style={{
              ...brutalBox(COLORS.yellow),
              padding: "26px",
              boxShadow: `6px 6px 0px ${COLORS.dark}`,
            }}
          >
            <h4 style={{ fontSize: "20px", fontWeight: 900, margin: "0 0 8px 0" }}>範例訊息：</h4>
            <div
              style={{
                background: "#FFF",
                border: "2px solid #111",
                padding: "12px",
                borderRadius: "8px",
                fontFamily: "monospace",
                fontSize: "16px",
                fontWeight: 700,
              }}
            >
              「下週二數學要考 1-3，並且要交習作 1-3！週五綜合活動記得帶水彩。」
            </div>
            <div style={{ marginTop: "12px", fontWeight: 800, fontSize: "16px", color: "#222" }}>
              ➔ 一鍵解析並自動歸入週二第 6 節與週五第 5 節！
            </div>
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
};

// Scene 5: Settings & LINE Push Notification (420 - 540 frames, 14.0s - 18.0s)
const Scene5SettingsAndPush: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const entrance = spring({
    frame,
    fps,
    config: { damping: 13, stiffness: 90 },
  });

  return (
    <AbsoluteFill
      style={{
        display: "flex",
        flexDirection: "column",
        padding: "40px 60px",
      }}
    >
      {/* Title */}
      <div style={{ display: "flex", alignItems: "center", gap: "16px", marginBottom: "16px" }}>
        <div
          style={{
            ...brutalBox(COLORS.orange),
            color: "#FFF",
            padding: "8px 20px",
            fontWeight: 900,
            fontSize: "22px",
          }}
        >
          功能 04
        </div>
        <h2 style={{ fontSize: "40px", fontWeight: 900, margin: 0, color: COLORS.dark }}>
          LINE 群組自動推播 & 權限設定
        </h2>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1.2fr 0.8fr",
          gap: "36px",
          flex: 1,
          transform: `scale(${Math.max(0, entrance)})`,
        }}
      >
        {/* Real Screenshot of Settings Modal */}
        <div
          style={{
            ...brutalBox(COLORS.white),
            padding: "16px",
            display: "flex",
            flexDirection: "column",
            boxShadow: `8px 8px 0px ${COLORS.dark}`,
          }}
        >
          <div
            style={{
              ...brutalBox(COLORS.yellow),
              padding: "6px 14px",
              fontWeight: 800,
              fontSize: "17px",
              alignSelf: "flex-start",
              marginBottom: "10px",
            }}
          >
            真實系統截圖：LINE 自動提醒與推播設定視窗
          </div>
          <div style={{ flex: 1, overflow: "hidden", borderRadius: "8px", border: "2px solid #222" }}>
            <Img
              src={staticFile("screenshots/04_desktop_settings.png")}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                objectPosition: "center center",
              }}
            />
          </div>
        </div>

        {/* Feature Cards */}
        <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-around" }}>
          <div
            style={{
              ...brutalBox(COLORS.white),
              padding: "24px",
              boxShadow: `6px 6px 0px ${COLORS.dark}`,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "8px" }}>
              <BellRing size={26} color="#06C755" />
              <h3 style={{ fontSize: "24px", fontWeight: 900, margin: 0 }}>每日定時推播明天課表</h3>
            </div>
            <p style={{ fontSize: "17px", fontWeight: 700, color: "#444", lineHeight: 1.5, margin: 0 }}>
              自訂每天下午推播時間（如 17:00 / 18:00），自動彙整明日課堂、作業繳交與小考項目至 LINE 班級群組。
            </p>
          </div>

          <div
            style={{
              ...brutalBox(COLORS.green),
              color: "#FFF",
              padding: "24px",
              boxShadow: `6px 6px 0px ${COLORS.dark}`,
            }}
          >
            <h3 style={{ fontSize: "24px", fontWeight: 900, margin: "0 0 8px 0" }}>
              管理員分級與安全防護
            </h3>
            <p style={{ fontSize: "17px", fontWeight: 700, margin: 0, lineHeight: 1.5 }}>
              唯有經授權的管理員能調整課表與推播設定；同學可在群組中即時查看卡片與完成事項，保障課表安全。
            </p>
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
};

// Scene 6: Outro & Call to Action (530 - 600 frames, 17.7s - 20.0s)
const Scene6Outro: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const entrance = spring({
    frame,
    fps,
    config: { damping: 12, stiffness: 100 },
  });

  const pulse = 1 + Math.sin(frame / 6) * 0.04;

  return (
    <AbsoluteFill
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: "60px",
      }}
    >
      <div
        style={{
          ...brutalBox(COLORS.white),
          width: "1000px",
          padding: "50px",
          textAlign: "center",
          transform: `scale(${entrance})`,
          boxShadow: `12px 12px 0px ${COLORS.dark}`,
        }}
      >
        <div
          style={{
            ...brutalBox(COLORS.yellow),
            display: "inline-block",
            padding: "8px 24px",
            fontSize: "22px",
            fontWeight: 900,
            marginBottom: "20px",
          }}
        >
          ⚡ 全功能真實整合・LINE MINI APP 立即啟用
        </div>

        <h1
          style={{
            fontSize: "64px",
            fontWeight: 900,
            color: COLORS.dark,
            margin: "0 0 16px 0",
            letterSpacing: "-1px",
          }}
        >
          SMART REMINDER
        </h1>

        <p
          style={{
            fontSize: "26px",
            fontWeight: 700,
            color: "#555",
            margin: "0 0 36px 0",
          }}
        >
          週課表視覺化 × 四大事項分類 × 手機鍵盤防破版 × Gemini AI 自動解析
        </p>

        <div
          style={{
            ...brutalBox(COLORS.coral),
            color: "#FFF",
            padding: "20px 48px",
            fontSize: "32px",
            fontWeight: 900,
            display: "inline-flex",
            alignItems: "center",
            gap: "16px",
            transform: `scale(${pulse})`,
            boxShadow: `8px 8px 0px ${COLORS.dark}`,
          }}
        >
          <span>開始使用 Smart Reminder</span>
          <ArrowRight size={36} />
        </div>
      </div>
    </AbsoluteFill>
  );
};

// Canvas Background
const Background: React.FC = () => {
  return (
    <AbsoluteFill
      style={{
        backgroundColor: COLORS.bg,
        backgroundImage: `radial-gradient(${COLORS.dark}22 2px, transparent 2px)`,
        backgroundSize: "32px 32px",
      }}
    />
  );
};

export const SmartReminderPromo: React.FC = () => {
  return (
    <AbsoluteFill style={{ fontFamily: "system-ui, -apple-system, sans-serif" }}>
      <Background />

      {/* 0.0s - 3.3s: Real Desktop Schedule Overview */}
      <Sequence from={0} durationInFrames={100}>
        <Scene1ScheduleOverview />
      </Sequence>

      {/* 3.0s - 7.0s: Real Lesson Modal & Mobile Bottom Sheet */}
      <Sequence from={90} durationInFrames={120}>
        <Scene2Modals />
      </Sequence>

      {/* 6.7s - 10.7s: Mobile In-Place Editing & Optimization */}
      <Sequence from={200} durationInFrames={120}>
        <Scene3Editing />
      </Sequence>

      {/* 10.3s - 14.3s: Gemini AI Auto-Parsing Modal */}
      <Sequence from={310} durationInFrames={120}>
        <Scene4AiParsing />
      </Sequence>

      {/* 14.0s - 18.0s: Settings Modal & LINE Push Notifications */}
      <Sequence from={420} durationInFrames={120}>
        <Scene5SettingsAndPush />
      </Sequence>

      {/* 17.7s - 20.0s: Outro CTA */}
      <Sequence from={530} durationInFrames={70}>
        <Scene6Outro />
      </Sequence>
    </AbsoluteFill>
  );
};
