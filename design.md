# Morrow design

How every Morrow screen looks and behaves. Change this file in the same commit as a change to the design.

Status: approved on 2026-12-24 as a sample. The code in `web/` still has the previous design and moves to this one page by page, starting with the timetable.

## The scene

Morrow is one picture: a sky, a horizon line, and Mo, who is the sun.

- **Sky** (top): says one thing, the most important one now, such as "明天考化學". It may hold one small key under that sentence.
- **Horizon**: a 3 px line across the whole width. Mo rests on it.
- **Ground** (below): everything the person can do.

After school the sky is peach; during lessons it is light blue. In dark mode both are night skies and Mo is the light.

## Mo

- One size on every page: 108 px wide.
- Three motions, the same on every page: he rises when the app opens, glides along the horizon when his place changes, and blinks now and then. No hop, no overshoot.
- On the timetable he stands above the day the page is about. On other pages he stands in the middle, and on the class screen beside the queue.

## Colour

Light and dark follow the system. There is no switch.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--eve` | `#ffd8c4` | `#33345c` | sky after school |
| `--day` | `#cfe6fb` | `#274868` | sky during lessons |
| `--ground` | `#ffffff` | `#13151c` | page |
| `--ink` | `#1b1a19` | `#f1f1f6` | text |
| `--mid` | `#5b5854` | `#adb1c0` | quieter text |
| `--line` | `#1b1a19` | `#13151c` | horizon, Mo's outline |
| `--key` / `--key-e` | `#efedea` / `#d3cec7` | `#282c38` / `#1b1e27` | a key and its edge |
| `--go` / `--go-e` | `#bf4f29` / `#8a3516` | `#bf4f29` / `#7d3218` | the main action, with white text |
| `--exam` / `--exam-e` / `--exam-t` | `#ffd9d6` / `#eda39c` / `#8f1d16` | `#672c39` / `#431b25` / `#ffd2d6` | exam: face, edge, text |
| `--work` / `--work-e` / `--work-t` | `#ffe7b3` / `#e5bd68` / `#6b4200` | `#574823` / `#382e15` / `#ffe3a8` | homework |
| `--bring` / `--bring-e` / `--bring-t` | `#d6f0c6` / `#a0cd85` / `#2a5a12` | `#275242` / `#183429` / `#c6f3dd` | something to bring |

Text has a contrast of at least 4.5 to 1 against what it stands on. The lowest pair now is white on `--go`, at 4.8.

## Type

Google Sans with Noto Sans TC; the other fonts already in the project stay.

| Use | Size |
|---|---|
| The sentence in the sky | 32 px, bold |
| Page title, centred | 20 px, bold |
| Text and keys | 17 px |
| Tags | 14 px, bold |
| Lesson numbers | 13 px |

No small grey sentences that explain the page. If a page needs explaining, change the page.

## Keys

Everything that can be pressed is the same key: a face with a 5 px edge below it and 16 px corners. Pressing moves the face down by the height of the edge.

- A page has one `--go` key, the main action. The current tab uses the same colour.
- The edge lies outside the face, so the label centres on the face. Arrows sit 1 px toward their point, because a triangle's visual centre is not its box's centre.
- A press target is at least 44 px in each direction.
- A lesson with an exam, homework or something to bring takes that colour as a whole key on the day the page is about, and a dot on the other days. The lesson being taught now is `--go`; finished lessons stay pressed down.

## Navigation and sheets

- Phone: a floating bar. Only the current tab is a key and shows its name; the others are icons. The key slides to the tab that was chosen.
- Computer, from 900 px: the same five tabs in a column on the left.
- A sheet is inset from the edges of the screen with large corners, as in iOS 26, has a round close key at its top left, and leaves by a tap outside it.
- Adding an item starts from tapping a lesson. There is no "+" on the timetable.

## Pages

| Page | Sky says | Ground holds |
|---|---|---|
| 課表 | tomorrow's or the current lesson's matter | the week, then the next exam |
| Mo | 老師說了什麼？ | a text field, photo or PDF; then what Mo found, to check before adding |
| 簡報 | 要交什麼？ | file or link, assigned reports, own uploads |
| 點歌 | the song playing, with the vote to skip | a search field, then queue, history and ranking |
| 我的 | the person's name and seat | the next duty as a full date (2026.12.28), then the ranking |
| 班級電腦 | 今天要報告的 | the reports, each with a key to open it |
| 大螢幕點歌 | the video, a QR code, and three songs under 接下來 or 播過的 | play, next, title, volume, clock, more |

The big screen fits one screen without scrolling, and its text can be read from the back of a classroom. The video keeps YouTube's 16:9 and takes all the room the side column (220 to 320 px) and the controls leave: 992 × 558 on a 1280 × 720 screen, 1564 × 880 on 1920 × 1080. Tapping a queued song offers 插播, 上移, 下移 and 移除. Tapping a song under 播過的 puts it back in the queue.

## States

- **Loading**: the page's own shapes, empty, with no spinner.
- **Offline**: the sky says 沒有網路 with a key to try again; what was loaded stays visible and faded.
- **Error**: the sky names what did not load; the ground has one key, 再試一次.
- **Empty**: the sky says so in one short sentence.
- **Deleting**: happens at once and leaves a 復原 row. Taking back a report or a song, and signing out, ask first.

## Motion

- Only `transform` and `opacity` move, so nothing is laid out again while it runs.
- Curve `cubic-bezier(.32, .72, 0, 1)`; 0.3 s for a page, 0.4 s for a sheet and the tab key, 0.5 s for Mo.
- With reduced motion on, everything changes at once.

## Second mascot

A cartoon teacher. The design is not chosen yet.
