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
        <p>Morrow 是全班一起寫的課表。考試、作業、要帶的東西，有人登記，大家就都看得到。Mo 是幫忙整理的小幫手。</p>
      </div>

      <h2>一、看這週要注意什麼</h2>
      <ul>
        <li><strong>今天</strong>分頁最上面是整週課表，跟學校的課表一樣，星期排成直的，節次排成橫的。</li>
        <li>有事的那一節會出現彩色小點：紅色是考試，橘色是作業，綠色是帶東西，灰色是其他。明天那一欄會特別亮。</li>
        <li>同一節有好幾件事時，小點旁邊會寫「+2」這樣的數字，點進去就能看到全部。</li>
        <li>課表下面列出明天和接下來幾天要準備的事，照日期排好。</li>
      </ul>

      <h2>二、登記一件事</h2>
      <ul>
        <li>點課表上的任何一節，或點右上角的 ＋，選類別、寫內容，就加進那一節。</li>
        <li>老師的公告很長的話，選「貼公告給 Mo」，把文字或聯絡簿照片貼上，Mo 會拆成一件一件，你勾選、改好再加入。</li>
        <li>登記要先用 LINE 登入，事項上會標出是誰登記的。只看課表不用登入。</li>
        <li>加錯了可以馬上按畫面下方的「復原」。</li>
      </ul>

      <h2>三、結束了就打勾</h2>
      <p>點開一節，在事項前面打勾，表示這件事已經結束，例如考完了或作業交了。打勾是全班一起看的，打勾的事不會再列在要注意的清單裡。</p>

      <h2>四、課表分頁</h2>
      <p>可以切換「整週」和「單日」。單日會列出每一節的時間、科目和事項，左右滑動換一天。左右箭頭換週。</p>

      <h2>五、在 LINE 群組找 Mo</h2>
      <ul>
        <li>在班級群組打 <strong>@Mo</strong> 加上一句話，例如「@Mo 明天要考數學嗎」或「@Mo 下禮拜一第一節考 1-1」。</li>
        <li>問問題，Mo 會直接回答；要登記或刪除事項，一定要標註 @Mo，沒標註的話 Mo 不會改到課表。</li>
        <li>每天晚上，Mo 會在群組傳出明天的課表和要注意的事，時間由管理員設定。</li>
        <li>還沒加 Mo 好友的話，可以先<a href={LINE_ADD_FRIEND}>加入 LINE 好友</a>。</li>
      </ul>

      <h2>六、LINE 指令</h2>
      <p>為了不被平常聊天誤觸，指令都用斜線 / 開頭：</p>
      <dl className="commands">
        {COMMANDS.map((c) => (
          <div key={c.name}>
            <dt><code>{c.name}</code><span className="command-who">{c.who}</span></dt>
            <dd>{c.what}</dd>
          </div>
        ))}
      </dl>

      <h2>七、貢獻排行</h2>
      <p>在<Link href="/me/">我的</Link>分頁可以看到本週和整學期的登記排行。考試 3 分，作業和帶東西 2 分，其他 1 分；刪掉的事項會扣回。</p>
    </Article>
  );
}
