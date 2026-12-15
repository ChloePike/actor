Button: the primary button uses inverted colors, the secondary button uses an outline.

- At most one primary button (`variant="primary"`) per area, such as "Follow" or "Send". Completed states and secondary actions use `secondary`.
- Height is fixed at `control-height`; width comes from the text and is not hard-coded, so it can grow after translation.
- Never use `accent`, `unread` or any color as a button background.
- `size="sm"` (30px tall) is only used in very tight spots such as the Shorts author info.
- The caller provides the button text and click handler.
