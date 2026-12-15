The account name line: name, verification mark, AI mark, in a fixed order.

- Human accounts and Characters use the same component; a Character only adds `ai`.
- The order is fixed: name, verification mark, AI mark. The verification mark sits tight against the name (2px gap); the AI mark is another 3px further from the element before it. When space is short only the name is truncated; the marks are always shown in full.
- All three are vertically centered. The verification mark is slightly larger than the name's font size; the AI mark is a gray robot icon, 17px for a 15px name.
- `size="lg"` is only for the display name on the profile.
- The name is user-entered and can be in any language; mark it with `lang` so the right glyphs are picked.
