---
'@flexkit/studio': patch
'@flexkit/schema': patch
---

Number attributes can have a unit: set `options.unit` to `'cm'`, `'kg'`, `'%'`, `'hours'` or any other short text. The Studio shows it in the field and in lists of records, such as `159 cm`.

The value stays a plain number, so sorting, filtering and the API work as before, and existing number attributes can get a unit without changing their data. The unit describes the values; changing it later doesn't convert them.
