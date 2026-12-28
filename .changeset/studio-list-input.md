---
'@flexkit/studio': patch
'@flexkit/schema': patch
---

New `list` input type: a list of short texts kept in one text attribute, such as tags, materials, features or email addresses. The Studio shows each item as a chip. Press Enter or type the separator to add an item, Backspace to remove the last one, or paste a list or a spreadsheet column. Lists of records show the chips too, unless the attribute sets another `previewType`.

Items are separated by a comma by default. Set `options.separator` to use another one, for example `'\n'` when items contain commas. The value stays ordinary text (`winter, sale`), so an existing text attribute can switch to `inputType: 'list'` without changing its data.
