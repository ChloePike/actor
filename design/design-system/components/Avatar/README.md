Circular avatar; when there are Stories, a segmented ring is shown around it.

- `stories` is the number of currently active Stories, one segment per Story, showing up to 20 segments; `unseen` is how many of them the viewer has not seen yet.
- Unseen segments use `accent`, seen segments use `border`. This is the only graphic use of `accent` in the interface.
- Seen segments are laid out from the start, unseen segments after them, matching playback order.
- `size` is the outer diameter including the ring: feed and chat top bar 36 (no ring), message list and Story bar 62, profile 92.
- Without an image it shows `placeholder` color. The caller provides `src` and `alt`.
