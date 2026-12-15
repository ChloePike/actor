Bottom navigation, five fixed items: Home, Shorts, Post, Messages, Me.

- The current item uses `text` with a thicker icon stroke; other items use `text-muted`; the post button always uses `text`.
- When there are unread messages `unread` is true, and a red dot appears at the top-right of the messages icon.
- No text labels are shown, so each item's translated name must be provided through `labels` for screen readers.
- The search entry is in the Home top bar, not in the bottom navigation. The bottom navigation on the Shorts player page is always dark.
