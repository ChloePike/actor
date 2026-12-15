Motion guidelines: three durations, three curves, and exactly how each interaction moves.

- Motion is only used to show "where things come from and go to" and "the action was received", never as decoration.
- Enter is slower than exit: enter uses `ease-out`, exit uses `ease-in` and is shortened to `motion-fast`.
- Animate only `transform` and `opacity` (NSFW reveal is the exception and animates `filter`).
- After an action completes, only like changes color (pink); repost, bookmark, follow and tip are expressed through shape and motion, not color.
- Skeletons do not shimmer or sweep. List items do not animate in one by one.
- When the system's "reduce motion" setting is on: remove all translation and scaling, keeping only fades of no more than 120ms; Story progress and typing indicators are kept.

| Variable | Value | Where it is used |
| --- | --- | --- |
| `motion-fast` | `120ms` | Press, switches, state changes, exit |
| `motion-base` | `200ms` | Fade-in, labels, toasts, bubbles |
| `motion-slow` | `320ms` | Sheets, page push, like, NSFW reveal |
| `ease-out` | `cubic-bezier(0.2,0.8,0.2,1)` | Enter and most transitions |
| `ease-in` | `cubic-bezier(0.4,0,1,1)` | Exit |
| `ease-pop` | `cubic-bezier(0.34,1.56,0.64,1)` | Only for like and the unread dot |

| Interaction | How it moves |
| --- | --- |
| Press | Shrinks to 97%, 120ms. Same for buttons, chips and icon buttons |
| Like | Scales up to 125% then springs back, 320ms, while changing from outline to solid pink; un-liking switches back directly, no animation |
| Double-tap like | Double-tap on an image or video and a pink heart pops in the middle, floats up and fades out after 320ms; the heart at the bottom turns pink at the same time |
| Repost | Icon rotates half a turn in 200ms, stroke thickens when done; no color change |
| Bookmark | Bookmark changes from outline to solid, scales up to 115% then springs back, 200ms; no color change |
| Share with someone | Tap an avatar in the share sheet and a check pops in at the bottom-right, 200ms, meaning sent |
| Tip | Gift icon press springs back, the number floats up above the icon and fades out, 600ms |
| Number change | When like, comment and other counts change, the number rolls up one step, 200ms |
| Follow state change | Background and text cross-fade, 120ms |
| Switch | Knob slides 120ms, background changes in sync |
| Tab switch | Underline slides to the new tab, 200ms; content does not slide horizontally |
| Bottom sheet | Slides in from the bottom 320ms, scrim fades in 200ms; dismiss 200ms |
| Dialog | Scales from 96% to 100% and fades in, 200ms; exit only fades out, 120ms |
| Page enter (mobile) | New page pushes in from the right 320ms, old page moves left 24% and dims; desktop only fades in 120ms |
| Sent message | Bubble rises from the input bar position and fades in, 200ms |
| Typing | Three dots bob in turn, 1.2 seconds per cycle |
| Unread dot | Pops from 0 to 120% then back to 100%, 200ms |
| Story progress | Current segment fills at a constant rate, 5 seconds per Story by default; press and hold to pause |
| New posts pill | Drops in from the top 200ms; tapping scrolls back to the top and it disappears |
| Toast | Rises from the bottom 200ms, stays 3 seconds, then drops away |
| NSFW reveal | Blur goes down to 0 within 320ms, scrim fades out at the same time |
| Skeleton to content | Skeleton itself does not shimmer; when content arrives it cross-fades in 200ms |
| Pull to refresh | Content follows the finger down, spinner turns at a constant 0.8 seconds per turn; on release it returns in 200ms |
| Long-press menu | The pressed bubble shrinks to 97%, menu scales up from 90% and fades in, 200ms |
| Shorts vertical switch | Follows the finger; on release snaps to the next one in 320ms |
| Story horizontal switch | The next Story from the same person switches directly with no animation; switching to another person slides horizontally 200ms |
| Opening an image | Expands from the thumbnail's position to full screen, 320ms; on close it shrinks back the same way |
| Input bar: mic to send | When typing starts, the microphone shrinks and fades out, the send button scales up and fades in, 120ms |
