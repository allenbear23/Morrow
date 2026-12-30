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
- Zero-dependency inline SVG + WAAPI state machine, rooted on the horizon with no hop: he rises once when the app opens, glides along the horizon when his place changes, breathes gently with a soft warm aura in sunset and dark skies, and blinks organically (`3.2–6.8 s` intervals with occasional double-blink, paused in background tabs and under reduced motion).
- Five independent rays and calm mood expressions (`idle`, `thinking` 1→5 ray ripple + upward glance, `celebrate` happy squint + radial sunbeam fan, `cozy` relaxed squint on free/holiday days & big-screen idle, `calm` soft blink on removals). On the horizon only, fine pointers draw a subtle clamped eye-look (`±8` SVG units) and tapping Mo triggers a quiet 650 ms ray-perk and happy squint.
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
| `--horizon` | `#1b1a19` | `#5c6282` | horizon line (dark-mode Mo dome uses `--mo-ray`, eyes/smile stay `#1b1a19`) |
| `--face` / `--edge` / `--face-off` | `#efedea` / `#d3cec7` / `#f7f6f4` | `#282c38` / `#1b1e27` / `#202432` | a key, its edge, and flat/finished surfaces |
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
| Tags and today focus bar | 14 px, bold |
| Lesson numbers | 13 px (tabular) |
| Compact badges (duration, QR timer) | 11 px floor (tabular) |

No small grey sentences that explain the page. If a page needs explaining, change the page.

The label of a key, tag or tab never wraps (single-line controls use `line-height: 1.2`). The name of a song or a report takes two lines at most and then ends in …; no line may show only part of its letters.

## Keys

Everything that can be pressed is the same key: a face with a 5 px edge below it and 16 px corners. Pressing compresses the face smoothly into its edge (`75 ms` press-in, `180 ms` release, face and shadow synchronized).

- A page has one `--main` key, the main action. The current tab uses the same colour.
- The edge lies outside the face, so the label centres on the face. Beside a 56 px flat input, a key's face is `56 px - edge` so the pair aligns optically. Only directional chevrons sit 1 px toward their point; symmetric icons stay centred.
- A chosen key among its neighbours, such as a category, changes colour and keeps its height.
- A press target is at least 44 px in each direction (including compact keys, inline links, and separated toast actions).
- A lesson with an exam, homework or something to bring takes that colour as a whole key on the day the page is about, and a dot on the other days (attached beside the subject text on tablet/desktop columns without shifting column centring). The lesson being taught now is `--main`; finished lessons lie flat and recessed in place with a subtle rim so rows stay baseline-aligned.

## Navigation and sheets

- Phone: a floating bar (`68 px` tall, symmetric `8 px` padding so all five icons share one optical horizon). Only the current tab is a key and shows its name; active nav icons use filled weights, and mobile admin routes highlight their parent tab (`我的` / `簡報`). The key slides to the tab that was chosen.
- Tablet portrait (`720–899 px`): a `680 px` page column (`24 px` side padding, `48 px` timetable cells when viewport height ≥ 540 px). Narrow pages align the top bar with the narrow content column.
- Computer (`≥ 900 px` and viewport height `≥ 540 px`, keeping landscape phones on mobile chrome): the same five tabs in a `232 px` column on the left, and for an administrator the two administration pages. Guest desktop pages omit the duplicate sidebar login button when the ground already shows one.
- Every pop-up card (`.sheet`, `.alert`) stands in the exact middle of the main workspace (accounting for the desktop sidebar except on full-bleed `/music/play/`), both ways, and in the middle of what is left above the keyboard. Corners are concentric with their padding (`32 px` / `16 px` mobile, `36 px` / `20 px` desktop, `32 px` / `16 px` alerts), the round close key anchors to the top left even on two-line titles, centred sheets omit bottom safe-area padding, and all translucent chrome falls back to opaque surfaces under `prefers-reduced-transparency: reduce`.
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

The big screen fits one screen without scrolling from 900 px, and its text can be read from the back of a classroom. The video keeps YouTube's 16:9 and takes all the room that the side column (280 to 380 px) and the row of keys leave; the side column gives the QR card its own bottom row so it never overlaps queue cards on `1024×768` tablets, failed thumbnails fall back cleanly to a dark gradient, and the idle screen draws a straight horizon bar inside its rounded frame. Someone who may control it taps a waiting song for 現在播, 拿掉, 往前 and 往後. The + beside a song under 播過 puts it back in the queue.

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

- Only `transform` and `opacity` (and synchronized key press shadow) move, so nothing is laid out again while it runs.
- Shared curve `--ease-out: cubic-bezier(.32, .72, 0, 1)`; `0.3 s` for a page, `0.24 s` for a card, `0.4 s` for the tab key, `0.5 s` for Mo, `75–90 ms` press-in / `180–240 ms` release.
- Spring presets generated by `scripts/motion-tokens.mjs` into `foundation.css` with physical settling durations: `--spring-smooth` (`0.949 s`, bounce `0`), `--spring-snappy` (`0.646 s`, bounce `0.12`), and `--spring-press` (`0.449 s`, bounce `0`).
- Alerts and manual toast dismissals animate cleanly on exit; week swipes commit once the settling spring enters `4 px` of target and carry residual velocity smoothly into centre.
- Subtle micro-interactions (sliding segmented thumb, leaderboard meter reveal, checkbox check-pop, skeleton-to-timetable opacity crossfade, GPU-composited Mo shimmer) stay calm and compositor-only.
- With reduced motion on, all slides, scales, springs, and waves are disabled; route, sheet, alert, toast, and celebration transitions use a short opacity-only fade (≤ 140 ms), and week swipes switch immediately without drag animation.

## While loading

What is still loading is drawn at the size and place of what will stand there, by the same components as the real page where it can be: the timetable's shape is the timetable's own table with bars for names. Nothing may move when the real content arrives. The day the timetable is about and its holidays come from the date, and a holiday that had something on it last time stands as lessons. A list remembers how many rows it had last time.

One wave of light crosses all the blank parts together, from the top left to the bottom right, as if they were one surface. It does not move for people who ask for less motion.

A change someone makes is shown at once and saved behind the screen. If saving fails, the change is taken back and the page says so.

## LINE Flex cards

LINE messages (`worker/src/services/lineFlexTheme.ts`, `line.ts`, `seatReminders.ts`) share Morrow's sky-and-porcelain palette in a restrained Tinted Liquid Glass style:

- **Bubbles**: unified `mega` width with explicit `styles`, 3-stop Morrow sky/dawn/rose/mint header gradients, frosted translucent inner tiles (`#FFFFFFE8` with `1 px` specular rim), and pure `#FFFFFF` porcelain bodies.
- **Hierarchy & restraint**: concentric radii (`12 px` card, `8 px` capsule tag, `99 px` pill CTA), `flex: 0` semantic category pills (`exam`, `homework`, `bring`, `other`), stacked quiet metadata (author/counts/duties) so titles wrap cleanly without orphan characters, internal `groupId` omitted from Welcome/Bind cards (kept only on `/群組ID`), and overflow summaries when long lists exceed the display cap.
- **AI answer cards**: explicit `@Mo` answers may choose from 4 pre-designed server-rendered Liquid Glass templates (`qa_answer`, `schedule_brief`, `duty_notice`, `quick_tip`) with whitelisted CTA enums and an optional 1-line `source_note` (`≤ 28` chars), falling back to plain text for short/unmentioned replies — never raw LLM Flex JSON or raw CoT dumps in group chat.
- **Accessibility**: `scaling: true` typography with no `xxs` text, ≥ 4.5:1 WCAG AA contrast across all text/pill pairs, and ≥ 44 px tall pill CTAs (`開啟 Morrow`).
