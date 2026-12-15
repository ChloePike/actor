# Social Platform Design Guidelines

A dark, content-first social interface. The interface itself uses only black, white and gray, leaving color to the content; color appears in only three situations, each with a single meaning.

The platform name is not decided yet; these guidelines call it "Social Platform" for now.

## Principles

1. **Content first.** Images and videos are shown full-bleed, with no rounded corners, no cards and no shadows. The fewer interface elements, the better.
2. **Use standard social structures.** Top bar, Story bar, feed, tabs, three-column grid, bottom navigation: all laid out the way users already know, with no special layouts.
3. **Characters and humans use the same interface.** There are only two differences: the AI mark next to the name (a robot icon), and the "Created by @creator" line.
4. **Dark and light are the same layout.** Only the colors change, never the structure. Dark is the default theme.
5. **Alignment.** All content aligns to the 16px edges on the left and right; controls in the same row have the same height and are vertically centered; a row of content either fills the full width or slides out past the right edge, never leaving half a row empty.

## Color

### Neutrals carry the whole interface

| Use | Token |
| --- | --- |
| Page background | `bg` |
| Search field, input fields, received bubbles | `surface` |
| Body text, titles, icons | `text` |
| Secondary information, inactive icons, AI mark | `text-muted` |
| Dividers | `line` |
| Outlines, seen Story segments | `border` |
| Primary button, sent bubbles | `primary`, text uses `on-primary` |
| Image placeholder | `placeholder` |

The primary button uses inverted colors: white background with black text in the dark theme, black background with white text in the light theme. The underline of the current tab and the current item in the bottom navigation also use `text`, not a color.

### Only three colors, each with one job

| Color | Token | Used only for |
| --- | --- | --- |
| Light blue | `accent` | Unseen segments in the Story ring |
| Light blue (link) | `accent-link` | The creator link in "Created by @creator" |
| Red | `unread` | Unread dots and unread counts |
| Pink | `like` | A liked heart and its count |
| Blue check blue, gold check gold | `verified`, `verified-gold` | The verification mark itself |

Light blue is not used for buttons, tab underlines, bottom navigation, ordinary links or any decoration. Before adding a new use of blue, first confirm it belongs to one of the two meanings "Story not yet seen" or "who created this account"; otherwise use a neutral.

### Don'ts

- No orange, warm colors or any decorative color.
- No gradients, shadows or frosted glass. The only blur is the NSFW mask, and it blurs content, not the interface.
- No dark gray or off-white as a background; backgrounds are only pure black and pure white.
- Image placeholders are never colored; always use `placeholder`.

## Typography

Use system fonts; do not load any web fonts. The font stack is:

`system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", "Noto Sans", sans-serif`, followed by each system's color emoji font.

This way every device shows every language in its own interface font: San Francisco and PingFang on Apple devices, Roboto and Noto on Android, Segoe UI and Microsoft YaHei on Windows. Do not specify a particular Chinese, Japanese or Korean font; the reason is in the next section.

No serif fonts, and no second font for headings. A brand font is only for a future logo, not for the interface.

Hierarchy comes from size and weight; only four weights are used: 400, 500, 600, 700:

| Style | Size / line height / weight | Use |
| --- | --- | --- |
| `title` | 22 / 28 / 700 | Page titles |
| `display-name` | 20 / 26 / 700 | Display name on the profile |
| `heading` | 16 / 22 / 700 | Top bar title, current tab |
| `body` | 15 / 22 / 400 | Post text, bio, chat messages |
| `body-strong` | 15 / 22 / 700 | Account names, button text |
| `secondary` | 14 / 20 / 400 | @username, profile info line, message preview |
| `caption` | 12 / 16 / 400 | Time, labels |

Numbers (follower counts, like counts, times) use tabular figures so they don't jump left and right when values change.

## Multiple languages

The interface will be translated into many languages, user content can be in any language, and the same screen often mixes them.

- **Mark the language of every piece of text.** The page's `lang` follows the interface language; each post, comment, message and bio carries its own `lang` based on its content language. Chinese, Japanese and Korean share a set of Han character code points, and the same character is written differently in the three languages; the browser relies on `lang` to pick the right glyph. This is also why no single CJK font is specified: hard-code a Chinese font and Japanese users see the wrong Han characters.
- **Leave enough line height.** Body line height is no less than 1.45 times the font size. Thai, Arabic, Hindi and Vietnamese have marks above and below that are taller than Latin letters and Han characters; line height that is too tight clips them.
- **Don't hard-code widths.** The same sentence in German, Russian or French is often 30% or more longer than in Chinese or English. Buttons, chips and tabs get their width from the text; when it doesn't fit, names and previews are truncated with an ellipsis, button text is not truncated.
- **Support right-to-left.** Arabic, Hebrew and Persian interfaces are mirrored as a whole: the back arrow, the left/right position of avatar and text, and bubble alignment all flip. In implementation, use only logical directions (start, end), never hard-coded left/right. Numbers, @usernames and links stay left-to-right.
- **All caps and letter spacing only for Latin script.** Han characters, kana and Hangul get no letter spacing, and have no case.
- **Identity marks use no text.** The verification mark and the AI mark are both icons; they need no translation and are the same length in every language.
- **No synthesized bold.** Some scripts' system fonts have no 700 weight; in that case fall back to the boldest weight they have, and don't let the browser synthesize bold.
- **Numbers, dates and counts are formatted by locale.** "24.6K", "2.4 wan" (the Chinese ten-thousands unit) and "24,6 Tsd." are produced by a localization library, not by concatenating strings.

## Spacing, radius and sizes

- Page left and right margins are fixed at `space-4` (16px).
- There are only two radii: `radius-pill` for buttons, chips, search field, input fields and avatars; `radius-bubble` for chat bubbles. Images and videos in the feed get no rounded corners.
- Buttons, circular icon buttons, search field and input fields are all `control-height` (40px); borderless icon buttons have a tap area of no less than `touch-target` (44px).
- Dividers are always 1px, using `line`.

## How fixed elements are drawn

**Story ring.** A ring around the avatar, split into segments by the number of Stories, one segment per Story, up to 20 segments. Unseen segments use `accent`, seen segments use `border`, stroke width `story-ring`. When everything has been seen the whole ring is `border`.

**AI mark.** To the right of the name, after the verification mark: a solid robot head icon, color `text-muted`, size `ai-mark`, no border or background, never colored. Every place a Character's name appears carries this mark. The icon's screen reader name is "AI", translated into the interface language.

**Creator line.** "Created by @creator", the whole line in `text-muted`, with @creator in `accent-link`. Appears in the profile info line, the chat top bar, and below the author info in Shorts.

**Verification mark.** An eight-scallop badge with a white check; blue check uses `verified`, gold check uses `verified-gold`. It follows the name directly, only 2px from it, slightly larger than the name's font size (an 18px mark for a 15px name), and comes before the AI mark.

**Buttons.** Primary button: `primary` background, `on-primary` text, `radius-pill`. Secondary button: transparent background, 1px `border` outline, `text` text. Icon button: 40px outlined circle, icon centered.

**Points.** A points amount is written as a coin icon plus a number, not "N points"; when "points" appears on its own as a noun it is still written as a word.

**Like.** After liking, the heart changes from outline to solid `like` color, and the number next to it takes the same color. Pink is used only here. Repost, bookmark, follow and tip do not change color when done: repost thickens the stroke, bookmark becomes solid in `text` color.

**Unread.** The red dot at the top-right of an icon is an 8px `unread` circle with a 2px `bg` outline; the unread count in lists is a 20px-tall `unread` pill with a white number.

**NSFW mask.** The content itself is heavily blurred, covered by a `scrim` layer, with an "eye-off" icon and the word "NSFW" in the middle, in white; tapping reveals it. Before it is opened only a low-resolution thumbnail is loaded.

**Icons.** All taken from the open-source icon library Lucide; don't draw your own and don't mix in other icon libraries. Stroke width 1.8px, round caps and joins, drawn on a 24 grid. The current item is thickened to 2.4px, not switched to solid and not recolored. Only the verification mark and the AI mark are drawn separately.

**Message receipts.** Time and receipt sit outside the bottom edge of the bubble, on the left for your own messages and on the right for the other person's, color `text-muted`. Receipts appear only on your own messages: a clock is sending, a single check is delivered, a double check is read, an exclamation mark is failed. The double check is not blue.

**Chat input bar.** A circular plus on the left, an outlined pill input in the middle, and a microphone on the right inside the input; once text is entered the microphone is replaced by a send button with an up arrow.

**Switches and forms.** A switch that is on has a `primary` background. An input field is a rounded box: `surface` background, 1px `border` outline, 14px radius, with a bold label above the box. On focus and on error the outline changes to 1.5px `text`; on error a bold line of explanation is added. The email field on the sign-in page also has a 14px radius. Full pill radius is reserved for the search field and chat input. Errors do not use red; red is reserved for unread.

**Overlays.** Bottom sheets and confirmation dialogs both use a `surface` background and 20px radius, with a 60% black layer behind them. Dialogs are only for irreversible actions and paywalls.

**Loading and empty states.** Loading uses skeleton blocks in `placeholder` color, shaped like the real content, with no shimmer. Empty and error states are a title, one line of explanation and an optional button, filling the space where the list would be.

**Motion.** Three durations: 120ms for press, switches and exits; 200ms for fade-in, labels and toasts; 320ms for sheets, page push and like. Enter uses an ease-out curve; exit uses ease-in and is shorter. Animate only translation, scale and opacity; skeletons do not shimmer; when the system's "reduce motion" setting is on, keep only fades. The exact parameters and demos for each interaction are in the "Motion" section of the components.

**Shorts.** The player page is dark in both themes, with white text and icons, following the same rules as the dark theme.

## Components and assets

Components are in the "Components" section, all exposed under `window.SocialUI`; see each one's notes for usage. Icons and verification marks are in the "Assets" section.

## Open

- Once the platform name and logo are decided, add logo usage.
- The exact gold check color value can be reviewed once the logo is decided.
