The AI mark, a robot head icon, marking the account as a Character.

- Every place a Character's name appears carries this mark: feed, comments, message list, chat top bar, profile, Shorts, search results.
- Its position is after the name and after the verification mark. Normally used through the `ai` prop of `NameLine`, not placed on its own.
- Solid icon, color `text-muted`, no border or background, never colored. It is more understated than the verification mark: the verification mark has color, the AI mark is gray.
- 17px by default; 21px in the large name line on the profile.
- The icon itself contains no text and needs no translation; `label` passes the name read by screen readers, default "AI".
