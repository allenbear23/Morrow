import type { Metadata } from 'next';
import Link from 'next/link';
import { Article } from '../../components/Article';

export const metadata: Metadata = { title: '使用教學・Morrow' };

const LINE_ADD_FRIEND = 'https://line.me/R/ti/p/@294jcxic';

const COMMANDS = [
  { name: '/課表', who: '所有人', what: '看明天的課表和要注意的事。也可以打 /明天課表、/明日課表。' },
  { name: '/介紹', who: '所有人', what: '傳出功能介紹卡片。也可以打 /help、/功能、/說明。' },
  { name: '/群組ID', who: '所有人', what: '看這個群組的代號和推播狀態，不會改到任何設定。' },
  { name: '/綁定', who: '管理員', what: '把這個群組設成每晚推播的群組。' },
];

export default function GuidePage() {
  return (
    <Article title="使用教學" next={{ href: '/', label: '回到課表' }}>
      <p>{'Morrow 是全班一起維護的課表。考試、作業、要帶的東西，有人登記，大家就都看得到。Mo 是幫忙整理的小幫手。'}</p>

      <h2>{'一、首頁就是課表'}</h2>
      <ul>
        <li>{'一打開就是本週的週一到週五課表；左右滑動或按上方箭頭，可切換第 1–21 週，也能一鍵回到本週。'}</li>
        <li>{'今天、明天、假日與段考都有標示，一眼就能看出哪一節有事。'}</li>
      </ul>

      <h2>{'二、天空那句話就是重點'}</h2>
      <ul>
        <li>{'課表上方那句話會告訴你接下來最重要的事。點下面的「共幾件」，可以看那天所有的事和值日生。'}</li>
        <li>{'點任何一節就能新增事項，自己建立的事項或管理員可以編輯、打勾完成或刪除；刪錯了 6 秒內可按「復原」救回來。'}</li>
      </ul>

      <h2>{'三、貼給 Mo 整理公告'}</h2>
      <ul>
        <li>{'點「Mo」，貼上老師的長篇公告、聯絡簿截圖（支援 Ctrl/Cmd+V 貼上圖片）、語音或 PDF，Mo 會自動拆成一條條事項。'}</li>
        <li>{'核對後勾選要加入的項目，週次、節次與分類都能先調整再一鍵寫入課表。'}</li>
      </ul>

      <h2>{'四、結束了就打勾'}</h2>
      <p>{'點開一節，在事項前面打勾，表示這件事已經結束（例如考完了或作業交了）。只有自己新增的事項或管理員可以勾選與修改，打勾後會畫上刪除線並略過晚間推播。'}</p>

      <h2>{'五、簡報繳交、點歌與值日'}</h2>
      <ul>
        <li>
          {'在'}
          <Link href="/slides/">{'簡報'}</Link>
          {'分頁可直接上傳報告檔案（PPTX、PDF 等）或貼上簡報連結；教室講台電腦可透過限時金鑰在班級講台頁一鍵開啟與標記進度。'}
        </li>
        <li>
          {'在'}
          <Link href="/music/">{'點歌'}</Link>
          {'分頁可點歌、投票切歌、查看排行或請 AI 推薦；大螢幕播放端會顯示限時 QR Code，同學免登入也能掃碼點歌。'}
        </li>
        <li>
          {'設定座號後，課表上方焦點列會顯示今日值日生，在'}
          <Link href="/me/">{'我的'}</Link>
          {'分頁也能查看自己下次值日日期。'}
        </li>
      </ul>

      <h2>{'六、在 LINE 群組找 Mo'}</h2>
      <ul>
        <li>{'在班級群組打 @Mo 加上一句話，例如「@Mo 明天要考數學嗎」或「@Mo 下禮拜一第一節考 1-1」。'}</li>
        <li>{'問問題，Mo 會直接回答；要登記或刪除事項，一定要標註 @Mo，沒標註的話 Mo 不會改到課表。'}</li>
        <li>{'每天晚上，Mo 會在群組傳出明天的課表和要注意的事，時間由管理員設定。'}</li>
        <li>
          {'還沒加 Mo 好友的話，可以先'}
          <a href={LINE_ADD_FRIEND}>{'加入 LINE 好友'}</a>
          {'。'}
        </li>
      </ul>

      <h2>{'七、LINE 指令'}</h2>
      <p>{'為了不被平常聊天誤觸，指令都用斜線 / 開頭：'}</p>
      <dl className="commands">
        {COMMANDS.map((c) => (
          <div key={c.name}>
            <dt><code>{c.name}</code><span className="command-who">{c.who}</span></dt>
            <dd>{c.what}</dd>
          </div>
        ))}
      </dl>

      <h2>{'八、貢獻排行'}</h2>
      <p>
        {'在'}
        <Link href="/me/">{'我的'}</Link>
        {'分頁可以看班級的貢獻排行（考試 +3 分、作業與帶東西 +2 分、其他 +1 分；刪掉的事項會扣回）。'}
      </p>
    </Article>
  );
}
