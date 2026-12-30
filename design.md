# Morrow design

How every Morrow screen looks and behaves. Change this file in the same commit as a change to the design.

Status: approved on 2026-12-24 as a sample, and every page now follows it. The styles are in `web/src/styles/scene.css`, and the sentence in the sky comes from `shared/scene.ts`.

## The scene

Morrow is one picture: a sky, a horizon line, and Mo, who is the sun.

- **Sky** (top): says one thing, the most important one now, such as "明天考化學". It may hold one or two small keys under that sentence. A sentence longer than 11 characters is set smaller and takes two lines at most.
- **Horizon**: a 3 px line across the whole width. Mo rests on it.
- **Ground** (below): everything the person can do.

After school the sky is peach; during lessons it is light blue. In dark mode both are night skies and Mo is the light.

## Mo

- One size on every page: 108 px wide.
- Three motions, the same on every page: he rises when the app opens, glides along the horizon when his place changes, and blinks now and then. No hop, no overshoot.
- On the timetable he stands above the day the page is about. On other pages he stands in the middle. The same drawing stands beside the name on a computer and in the thank-you card. The app icon keeps its own drawing.

## Colour

Light and dark follow the system, and there is no switch. The orange is Morrow's own sunrise: deeper and redder than the terracotta of Anthropic, and away from the green of Duolingo and the blue of Google.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--sky-after` | `#ffdcc2` | `#33345c` | sky after school |
| `--sky-lessons` | `#cfe6fb` | `#274868` | sky during lessons |
| `--ground` | `#ffffff` | `#13151c` | page |
| `--ink` | `#1b1a19` | `#f1f1f6` | text |
| `--ink-soft` | `#5b5854` | `#adb1c0` | quieter text |
| `--horizon` | `#1b1a19` | `#13151c` | horizon, Mo's outline |
| `--face` / `--edge` | `#efedea` / `#d3cec7` | `#282c38` / `#1b1e27` | a key and its edge |
| `--main` / `--main-edge` | `#cf430b` / `#8f2d06` | `#cf430b` / `#7f2a08` | the main action, with white text |
| `--exam` / `--exam-edge` / `--exam-ink` | `#ffd9d6` / `#eda39c` / `#8f1d16` | `#672c39` / `#431b25` / `#ffd2d6` | exam: face, edge, text |
| `--homework` / `--homework-edge` / `--homework-ink` | `#ffe7b3` / `#e5bd68` / `#6b4200` | `#574823` / `#382e15` / `#ffe3a8` | homework |
| `--bring` / `--bring-edge` / `--bring-ink` | `#d6f0c6` / `#a0cd85` / `#2a5a12` | `#275242` / `#183429` / `#c6f3dd` | something to bring |
| `--other` / `--other-edge` / `--other-ink` | `#d9e6f7` / `#a5bfe0` / `#1c4a80` | `#24405f` / `#14263a` / `#c8dffa` | anything else |

Text has a contrast of at least 4.5 to 1 against what it stands on. The lowest pair now is white on `--main`, at 4.7.

## Type

Letters and digits are Google Sans, Chinese is Noto Sans TC. There is no third font.

| Use | Size |
|---|---|
| The sentence in the sky | 32 px, bold |
| Page title, centred | 20 px, bold |
| Text and keys | 17 px |
| Tags | 14 px, bold |
| Lesson numbers | 13 px |

No small grey sentences that explain the page. If a page needs explaining, change the page.

The label of a key, tag or tab never wraps. The name of a song or a report takes two lines at most and then ends in …; no line may show only part of its letters.

## Keys

Everything that can be pressed is the same key: a face with a 5 px edge below it and 16 px corners. Pressing moves the face down by the height of the edge.

- A page has one `--main` key, the main action. The current tab uses the same colour.
- The edge lies outside the face, so the label centres on the face. Arrows sit 1 px toward their point, because a triangle's visual centre is not its box's centre.
- A chosen key among its neighbours, such as a category, changes colour and keeps its height.
- A press target is at least 44 px in each direction.
- A lesson with an exam, homework or something to bring takes that colour as a whole key on the day the page is about, and a dot on the other days. The lesson being taught now is `--main`; finished lessons stay pressed down.

## Navigation and sheets

- Phone: a floating bar. Only the current tab is a key and shows its name; the others are icons. The key slides to the tab that was chosen.
- Computer, from 900 px: the same five tabs in a column on the left, and for an administrator the two administration pages.
- Every pop-up card stands in the exact middle of the screen, both ways, and in the middle of what is left above the keyboard. It has a round close key at its top left and leaves by a tap outside it. A yes-or-no question has only its two keys.
- Adding an item starts from tapping a lesson. There is no "+" on the timetable.

## Pages

| Page | Sky says | Ground holds |
|---|---|---|
| 課表 | tomorrow's or the current lesson's matter | the week, then the next exam |
| Mo | 老師說了什麼？ | a text field, photo or PDF; then what Mo found, to check before adding |
| 簡報 | 要交什麼？ | file or link, assigned reports, own uploads |
| 點歌 | the song playing, with the vote to skip | a search field, then queue, history and ranking |
| 我的 | the person's name and seat | the next duty as a full date (2026.12.28), then the ranking |
| 班級電腦 | who is next, with keys to open and to mark as done | the report to show, a search field, and the list with a box to tick |
| 簡報管理 | 報告都在這裡, or the name of the open report | the reports and the space used; inside a report, what was handed in |
| 點歌管理 | 歌要怎麼放？ | the queue, then the rules, blocked words and blocked people |
| 管理 | a question for each tab | 推播, 值日, 成員, 副帳號 and 教室 |
| 大螢幕點歌 | no sky while a song plays; 掃一下，點首歌 when nothing does | the video, the queue or what was played, a QR code, one row of keys |

The big screen fits one screen without scrolling from 900 px, and its text can be read from the back of a classroom. The video keeps YouTube's 16:9 and takes all the room that the side column (280 to 380 px) and the row of keys leave. Someone who may control it taps a waiting song for 現在播, 拿掉, 往前 and 往後. The + beside a song under 播過 puts it back in the queue.

## Lists and settings

- A list is rows with a 2 px line between them, on the ground itself, without a box around it. A row that opens something ends in an arrow.
- A row shows a name and at most one more line. The rest is in the card that the row opens.
- A setting is one row: its name on the left, its control on the right. The name keeps its width and the control gives way.
- Anything to fill in stands in a card, with one `--main` key at the end. A field says what goes in it in a few words, never in a sentence.

## Focus

The focused control gets a 3 px ring drawn inside its edge, so nothing that clips its content can cut the ring off: `--ink` on light/neutral surfaces, `--ground` on dark inverted surfaces (selected segmented tabs, undo bar), and white on `--main` keys. File-picker keys show the same ring when their hidden input is focused.

## Seat number

A member without a seat number is asked 你是幾號？ in a sheet when the timetable opens. Closing the sheet skips it until the app is opened again. A number another member has is refused, and an administrator can change it. Administrators are not asked.

## States

- **Loading**: the page's own shapes, empty, with no spinner.
- **Offline**: the sky says 沒有網路 with a key to try again; what was loaded stays visible and faded.
- **Error**: the sky names what did not load; the ground has one key, 再試一次.
- **Empty**: the sky says so in one short sentence.
- **Deleting**: happens at once and leaves a 復原 row for 6 seconds, at the bottom of the page, or at the top while a sheet is open. Taking back a report or a song, and signing out, ask first.

## Motion

- Only `transform` and `opacity` move, so nothing is laid out again while it runs.
- Curve `cubic-bezier(.32, .72, 0, 1)`; 0.3 s for a page, 0.24 s for a card, 0.4 s for the tab key, 0.5 s for Mo.
- With reduced motion on, all slides, scales, springs, and waves are disabled; route, sheet, toast, and celebration transitions use a short opacity-only fade (≤ 140 ms), and week swipes switch immediately without drag animation.

## While loading

What is still loading is drawn at the size and place of what will stand there, by the same components as the real page where it can be: the timetable's shape is the timetable's own table with bars for names. Nothing may move when the real content arrives. The day the timetable is about and its holidays come from the date, and a holiday that had something on it last time stands as lessons. A list remembers how many rows it had last time.

One wave of light crosses all the blank parts together, from the top left to the bottom right, as if they were one surface. It does not move for people who ask for less motion.

A change someone makes is shown at once and saved behind the screen. If saving fails, the change is taken back and the page says so.
