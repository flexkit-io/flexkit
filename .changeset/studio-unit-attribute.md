---
'@flexkit/studio': patch
'@flexkit/schema': patch
---

A number can have a different unit on each record. Point `options.unitAttribute` at a `select` attribute of the same entity that lists the units, such as `lengthUnit` with `cm` and `in`. The Studio shows both as one field, with the unit as a dropdown, and as one column, such as `62.5 in`.

Both stay ordinary attributes in the API. Sorting and filtering compare the numbers alone, so 62.5 in comes before 100 cm; use one `options.unit` for all records if you need to compare them.
