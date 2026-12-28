# @flexkit/schema

## 0.2.17

### Patch Changes

- 5d1000b: Number attributes can have a unit: set `options.unit` to `'cm'`, `'kg'`, `'%'`, `'hours'` or any other short text. The Studio shows it in the field and in lists of records, such as `159 cm`.

  The value stays a plain number, so sorting, filtering and the API work as before, and existing number attributes can get a unit without changing their data. The unit describes the values; changing it later doesn't convert them.

- 4b83bdb: A number can have a different unit on each record. Point `options.unitAttribute` at a `select` attribute of the same entity that lists the units, such as `lengthUnit` with `cm` and `in`. The Studio shows both as one field, with the unit as a dropdown, and as one column, such as `62.5 in`.

  Both stay ordinary attributes in the API. Sorting and filtering compare the numbers alone, so 62.5 in comes before 100 cm; use one `options.unit` for all records if you need to compare them.

## 0.2.16

### Patch Changes

- e276145: New `list` input type: a list of short texts kept in one text attribute, such as tags, materials, features or email addresses. The Studio shows each item as a chip. Press Enter or type the separator to add an item, Backspace to remove the last one, or paste a list or a spreadsheet column. Lists of records show the chips too, unless the attribute sets another `previewType`.

  Items are separated by a comma by default. Set `options.separator` to use another one, for example `'\n'` when items contain commas. The value stays ordinary text (`winter, sale`), so an existing text attribute can switch to `inputType: 'list'` without changing its data.

## 0.2.15

## 0.2.14

## 0.2.13

## 0.2.12

## 0.2.11

## 0.2.10

## 0.2.9

## 0.2.8

## 0.2.7

## 0.2.6

## 0.2.5

## 0.2.4

## 0.2.3

## 0.2.2

## 0.2.1

## 0.2.0

## 0.1.1

## 0.1.0

### Minor Changes

- 8e85705: New package: types and helpers for `flexkit.config.ts`. `defineConfig` / `defineEntity`, the authoring types (`ProjectConfig`, `Entity`, `Attribute`) and their deployed counterparts (`UiProjectSchema`, `UiEntity`, `UiAttribute`), and `serializeConfig`, which compiles Zod `validation` functions to JSON Schema (draft-07) and rejects anything the Studio form cannot enforce with a `SchemaSerializationError` that names the entity and attribute.

### Patch Changes

- ec7d261: New built-in `previewType: 'rating'`: numeric attributes render as filled stars in lists, with `options.max` as the star count (default 5).
