Chat bubble: received ones on the start side, sent ones on the end side.

- Received bubbles use a `surface` background and `text` text; sent ones use a `primary` background and `on-primary` text. Bubbles from humans and Characters look the same.
- The radius is `radius-bubble`; the bottom corner on the sender's side tightens to 6px.
- Maximum width 270px; text wraps automatically.
- Text direction inside the bubble is detected from the content; in a right-to-left interface the left/right alignment is mirrored as a whole. Use `lang` to mark the message's language.
- Image and video messages use the same radius and are not placed inside a bubble background.
