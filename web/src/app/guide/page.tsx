import type { Metadata } from 'next';
import Link from 'next/link';
import { Article } from '../../components/Article';
import { MoFace } from '../../components/MoFace';

export const metadata: Metadata = { title: '使用教學・Morrow' };

const LINE_ADD_FRIEND = 'https://line.me/R/ti/p/@294jcxic';
const MO_FACE_SIZE = 64;

const COMMANDS = [
  { name: '/課表', who: '所有人', what: '看明天的課表和要注意的事。也可以打 /明天課表、/明日課表。' },
  { name: '/介紹', who: '所有人', what: '傳出功能介紹卡片。也可以打 /help、/功能、/說明。' },
  { name: '/群組ID', who: '所有人', what: '看這個群組的代號和推播狀態，不會改到任何設定。' },
  { name: '/綁定', who: '管理員', what: '把這個群組設成每晚推播的群組。' },
];

export default function GuidePage() {
  return (
    <Article title="使用教學" next={{ href: '/', label: '回到今天' }}>
      <div className="guide-hero">
        <MoFace size={MO_FACE_SIZE} />
        <p>{'Morrow 是全班一起維護的課表。考試、作業、要帶的東西，有人登記，大家就都看得到。Mo 是幫忙整理的小幫手。'}</p>
      </div>

      <h2>{'一、「今天」焦點頁'}</h2>
      <ul>
        <li>{'首頁「今天」專注在當下該看的事：今日（或下個上課日）的單日節次時間軸、今日值日橫幅、段考倒數，以及可展開的「明天要注意」清單。'}</li>
        <li>{'點開任何一節就能新增、修改、打勾完成或刪除事項；加錯了可以馬上按畫面下方的「復原」。'}</li>
      </ul>

      <h2>{'二、「課表」整週與單日檢視'}</h2>
      <ul>
        <li>{'切換到「課表」分頁，可以用上方按鈕切換「整週」或「單日」，也能左右切換第 1–21 週或一鍵回到本週。'}</li>
        <li>{'電腦版點擊任何一節，會在右側檢視欄直接展開詳情，不用跳出視窗遮住課表。'}</li>
        <li>{'有事的那一節會出現彩色標記：紅色是考試，橘色是作業，綠色是帶東西，灰色是事項。'}</li>
      </ul>

      <h2>{'三、「Mo 助理」一鍵整理公告'}</h2>
      <ul>
        <li>{'點導覽列的「Mo 助理」，貼上老師的長篇公告、聯絡簿截圖（支援 Ctrl/Cmd+V 貼上圖片）或 PDF，Mo 會自動拆成一條條事項。'}</li>
        <li>{'核對後勾選要加入的項目，週次、節次與分類都能先調整再一鍵寫入課表。'}</li>
      </ul>

      <h2>{'四、結束了就打勾'}</h2>
      <p>{'點開一節，在事項前面打勾，表示這件事已經結束，例如考完了或作業交了。打勾是全班共用的，打勾的事不會再列在「明天要注意」清單裡。'}</p>

      <h2>{'五、在 LINE 群組找 Mo'}</h2>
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

      <h2>{'六、LINE 指令'}</h2>
      <p>{'為了不被平常聊天誤觸，指令都用斜線 / 開頭：'}</p>
      <dl className="commands">
        {COMMANDS.map((c) => (
          <div key={c.name}>
            <dt><code>{c.name}</code><span className="command-who">{c.who}</span></dt>
            <dd>{c.what}</dd>
          </div>
        ))}
      </dl>

      <h2>{'七、貢獻排行與外觀設定'}</h2>
      <p>
        {'在'}
        <Link href="/me/">{'我的'}</Link>
        {'分頁可以切換「跟隨系統 / 淺色 / 深色」外觀，並展開完整班級貢獻排行榜（考試 +3 分、作業與帶東西 +2 分、其他 +1 分；刪掉的事項會扣回）。'}
      </p>
    </Article>
  );
}
