NSFW mask: blurs images or videos the publisher flagged as NSFW, covers them with a mark layer, and reveals them on tap.

- Pass the content as children. Before it is opened the content is heavily blurred and slightly scaled up, so the rough light, dark and colors are visible but not the actual content; it is covered by a `scrim` layer with an "eye-off" icon and the word "NSFW" in the middle, in white.
- Tapping calls `onReveal`; the caller sets `revealed` to true, and the blur layer and mark disappear together.
- Before it is opened only a low-resolution thumbnail is loaded; the original is loaded after opening. This saves data and also keeps the original from reaching the device before it is opened.
- Whether the mask is shown is decided by the publisher's flag. Accounts under 18 never receive this content at all; it is not the mask that blocks it.
- No red or warning colors on the mask. "NSFW" is not translated; `label` passes the translated full description.
- While the content has not loaded yet, `placeholder` color is shown.
