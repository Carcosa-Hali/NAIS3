# Spreadsheet fragments, rows, weights, shared variables, modes, style layer, positions, pins, controls and checks

Prompt features that work together. All of them are applied per generated image, in every prompt field
(main prompt, main negative, each character prompt, each character negative).

## Spreadsheet fragments (`<Sheet/Key>`)

Settings → Storage → **Spreadsheet fragments (.xlsx)** selects one workbook (.xlsx / .xlsm) with **File**, or a
whole folder of workbooks with **Folder** (see [Workbook folders](#workbook-folders)).

- **Column A** is the key, **column B** is one tag set.
- `<Sheet/Key>` picks one random column-B cell out of every row on `Sheet` whose column A equals `Key`.
  Add an option by adding another row with the same key.
- `<*Sheet/Key>` walks the rows in order, like `<*fragment>`.
- Sheet and key names ignore case and extra / full-width spaces.
- A cell may contain other references such as `<colours>` or `<Other/Key>`.
- **A cell keeps its line breaks** (Alt+Enter in Excel), so one cell can hold several prompt lines, including
  `$Name = ...` definition lines and `${...}` blocks.
- A row whose column A or B starts with `#` is ignored. Inside a cell, a line starting with `#` is a comment
  and is dropped; trailing spaces on each line are trimmed.
- The file is re-read at every generation when its modification time or size changed, so edit and save in
  Excel and the next image uses the new content. Excel writes to disk only on save. If a re-read fails (for
  example mid-save) the last good copy is used. Formula cells are read as the result Excel last saved.
- Fragments saved inside the app win over a sheet reference of the same path.
- While a workbook is configured, a `<Sheet/Key>` that resolves to nothing (typo in the sheet or key, empty
  key, unreadable workbook) fails that image with a message instead of sending the literal text to NovelAI.

### The header row

**Row 1 of every sheet is its header row.** Header names are used two ways:

- **A column headed `weight`** gives each row a relative chance. Blank = 1, `0` = never picked, `3` = three
  times as likely as a row with 1. Decimals work. Sheets without a `weight` column pick every row equally.
- **`row(...)`** (below) reads every column of a row by its header name.

A header name becomes a field name by lower-casing it and turning every run of spaces and punctuation into `_`:
`Lighting` → `lighting`, `Clothing Category` → `clothing_category`, `total (auto)` → `total_auto`.

Columns that nothing refers to are ignored, so they stay free for notes.

### One specific row: `#N`

`<Sheet/Key#12>` narrows a lookup to row 12 of the sheet (the row number Excel shows), which must have that key.
`<fragment#3>` is line 3 of a saved fragment. The roll preview and the image metadata use this to point at the
exact row that was picked.

### Joined columns: `+` headers

A column whose header starts with `+` (`+location_tags`, `+lighting`) is part of the row's text. When a sheet has
any `+` column, a row's value (what `<Sheet/Key>` inserts, and `${row}` of a `row()` variable) is every `+` cell
of that row joined with `, ` in column order, skipping empty cells. Column B is then just another column.

```
category | +location_tags        | +lighting      | +framing | outfit_category | image_text
park     | outdoors, park, bench | sunlight       | wide shot| casual          |
```

`<places/park>` gives `outdoors, park, bench, sunlight, wide shot`. The other columns still work as fields
(`${loc.outfit_category}`), and a `+` column is also a field (`${loc.lighting}`, without the `+`). This replaces
helper columns built with `=D2&", "&E2&...` formulas. A multi-line cell is joined as it is, so put columns that
must come last in the prompt (a `Text:` block) in a column without `+` and add it where it belongs:
`${loc}, <more tags>, ${loc.image_text}`.

### Whole-sheet pools: `*`, `**` and `[column=value]`

| Key                           | Picks                                                                         |
| ----------------------------- | ----------------------------------------------------------------------------- |
| `<Sheet/*>`                   | any row of the sheet, by its weight                                           |
| `<Sheet/**>`                  | a key first (every key equally likely), then one of that key's rows by weight |
| `<Sheet/*[kind=game]>`        | any row whose `kind` column is `game`                                         |
| `<Sheet/**[kind!=game,show]>` | keys evenly, among rows whose `kind` is neither `game` nor `show`             |
| `<Sheet/*[image_text=]>`      | rows whose `image_text` is empty                                              |
| `<*Sheet/*>`                  | every row of the sheet in order, one per image (a stepper)                    |

| `<Sheet/*[pools~=a]>` | rows whose `pools` cell, read as a comma list, contains `a` |
| `<Sheet/*[pools!~=a,b]>` | rows whose `pools` list contains neither `a` nor `b` |

Filters can be combined (`*[kind=game][tier=1,2]`); a comma lists alternatives. Filter values ignore case. Row 1
(the header) is never part of a pool. Pools work everywhere a reference does: in prompts, in `random(...)`,
`row(...)`, with `??` and with `${...}` inside (`<places/*[kind=${pool}]>`). They replace index sheets that only
listed keys, and their `=COUNTIF` / `="<sheet/"&C2&">"` formulas.

A row reached through a pool is pinned (and copied as a fixed value) by its own key, e.g.
`row(<places/game alpha#5>)`.

## Workbook folders

Choose **Folder** in the settings to load every `.xlsx` / `.xlsm` in a folder and its subfolders (up to three
levels; Excel's `~$` lock files are skipped). Each file is re-read only when it changes, and a file that fails to
read keeps its last good copy without affecting the others.

- A sheet is reachable by its own name, `<panels/p01-1>`, when no other file has a sheet of that name.
- Every sheet is also reachable as `<File:Sheet/Key>`, where File is the file name without `.xlsx`:
  `<story34:panels/p01-1>`. (Excel does not allow `:` in sheet names, so this is unambiguous.)
- A bare sheet name that exists in several files fails the image and lists the `File:Sheet` names to use.

This lets the shared tables live in one master workbook and each story or project in its own file.

## Weights

```
<calm @3|tense|cheerful @0.5>                  inline random: " @n" after an option sets its weight
$Mood = random(calm @3, tense, cheerful @0.5)  same inside random()
$Place = random(<Places/outdoor> @2, home)      a weighted reference multiplies each of its rows' weights
```

The weight goes at the end of the option, after a space. Options without one weigh 1; `@0` turns an option off.

## Fallbacks: `??`

```
<Clothes/formal_${tier} ?? Clothes/default_${tier}>
<Extras/${Place.category} ?? >
```

The first reference that has rows wins; a missing sheet or key only fails the image when it is the last
alternative. An empty last alternative means "nothing" (and the stray comma is cleaned up).

## Shared variables (`$Name`, `${Name: ...}`)

Define once, on a line of its own:

```
$Location = random(MARKET, PARK, STATION)
$Location = random(<Events/Venues>)
```

(`random(<Events/Venues>)` takes its pool from every row of that key. Put no comment after a definition on the
same line: a `#` comment must be a whole line.)

The value is rolled once per image and is identical everywhere. Definition lines are removed before the prompt
is sent. A definition can be written in any prompt field, **or inside a fragment or a spreadsheet cell**: only
the fragment line or cell that was actually picked counts. For example, a cell

```
indoors, concert hall, stage, spotlight
$dress_code = formal
```

used as `<Scenes/concert hall>` in the main prompt sets `dress_code` for every character prompt too. Use a
variable with:

```
${Location}                                                         the rolled value
${Location: MARKET => stalls, awning | PARK => trees | * => plain room}
${Location: MARKET, STATION => crowd}                                several labels = any of them
```

- Branches are separated by `|`, label and text by `=>`, `*` is the default. With no match and no `*` the
  block produces nothing (and stray commas are cleaned up).
- Branch text can contain fragments, `<Sheet/Key>`, inline `<a|b>` wildcards, emphasis brackets and nested
  `${...}` blocks.
- A `${...}` block can itself sit inside a saved fragment (one line) or a spreadsheet cell.
- Names and labels ignore case. An undefined variable or a malformed block fails that image with a message.
- A variable defined twice (for example once in the prompt and once in a picked cell) fails that image with a
  message (unless one of them is fixed with `:=`, see below).

### Variables inside references

A reference may contain `${...}`. It is looked up after the variables are rolled, so the key can depend on them:

```
$tier = random(regular @3, special)
<Clothes/${dress_code}_${tier}>
<Poses/${act}_${pose: p1 => one | p2 => two | * => any}>
```

The row such a reference picks may contain fragments, wildcards and `${...}` blocks, but **not** `$Name = ...`
definitions: it is only reached after every variable was rolled, so a definition there fails the image.

### Definitions that use other variables

Definitions are rolled in the order they are met: field by field (main prompt, main negative, then each
character prompt and negative), each field's own lines before the fragment lines and cells it picks. Fixed
`:=` definitions are rolled before all others. A definition may use `${...}` of any variable rolled before it:

```
$category = random(<Places/categories>)
$place = random(<Places/${category}>)
```

### Whole rows: `row(...)`

```
$Place = row(<Places/outdoor>)
$Place = row(<*Places/outdoor>)                walk the rows in order
$Place = row(<Places/${category} ?? Places/default>)
```

`row()` picks one row (by its weight) and keeps all of its columns:

- `${Place}` is the row's column B (which may be empty);
- `${Place.lighting}`, `${Place.clothing_category}` ... are the other columns, by header name, and work in
  branches like any variable: `${Place.weather: rain => umbrella | * => }`.

So a sheet can hold one row per scene with one column per prompt part, instead of building a single long
column-B string with formulas. Empty columns resolve to nothing. Text in a column is expanded like prompt text
(fragments, wildcards, `${...}`), but must not contain `$Name = ...` definitions.

**Index sheets:** when the picked cell is nothing but another sheet reference (`<Places/outdoor>`), `row()`
follows it and picks a row there, so a sheet of references can choose between categories:

```
Index:      key   | target
            any   | <Places/outdoor>
            any   | <Places/indoor>

$Place = row(<Index/any>)          -> a row from Places/outdoor or Places/indoor
$Panel = row(<*Index/pages>)       -> walks the index in order, and reads each target row
```

An unknown column fails the image with the list of the row's columns.

### Several weighted references

```
$who = row(<cast/ann> @3, <cast/*[pools~=group_b]>)
$w2  = deal(<cast/*[pools~=group_a]> @2, <cast/*[pools~=group_c]>)
```

`row()` and `deal()` take several references, each with an optional weight. One reference is chosen by weight,
then one of its rows by the rows' own weights. When every row of the chosen reference is already taken, `deal()`
tries another of its references, and fails only when none has a free row. The controls panel builds pins this way.

### Drawing without replacement: `deal(...)`

```
$first  = deal(<cast/*[pools~=group]>)
$second = deal(<cast/*[pools~=group]>)
```

`deal()` works like `row()` (all columns as fields, pinned the same way), but never picks a row that another
`row()` or `deal()` of the same image already took, however it was reached (by its own key, through another pool,
or by a pin). Pins are rolled first, so pinning one variable to a row keeps that row out of every `deal()`. When
every candidate row is taken, the image fails with a message.

### List, chance and arithmetic functions

```
$seats = shuffle(a, b, c, d, e, f)     a random order; ${seats.1} ... ${seats.6}, ${seats.count}, ${seats} = "c, a, ..."
$seats = shuffle(<Seats/all>)          items can come from references (every line / row value)
$order = list(a, b, c)                 the same fields, in the given order
$hit   = chance(15)                    "yes" 15% of the time, else "no"
$hit   = chance(15, rain, dry)        custom labels (an empty label gives an empty value)
$hit   = chance(<Odds/${loc.kind}>)    the percentage can come from a cell
$count = calc(3 + ${scene.extras})       + - * / %, parentheses, min, max, round, floor, ceil, abs
```

`shuffle()` is fixed (pinned, or copied as a fixed value) as the `list(...)` it produced. `calc()` uses
`${...}` of variables rolled before it, so `${count}girls` can follow from a row's numbers.

### Fixed values: `:=`

```
$Mood := calm
$Place := row(<Places/outdoor#3>)
```

A fixed definition wins over every ordinary `=` definition of the same name, wherever that is (prompt, fragment
or cell), so you can pin some variables without editing the workbook. Fixing the same name twice fails.

## Modes: the `modes` sheet

A sheet named **modes** (in any workbook; in a folder, every file may have its own) holds named sets of prompt
texts. One row per mode:

| mode         | main                       | main_neg | char_1          | char_1_neg | char_1_pos | … char_N / char_N_neg / char_N_pos | size       | note              |
| ------------ | -------------------------- | -------- | --------------- | ---------- | ---------- | ---------------------------------- | ---------- | ----------------- |
| random scene | `$loc = row(<places/**>)`… | …        | `<chars/one>` … | …          | `0.3, 0.6` |                                    | `1216x832` | shown in the list |

Optional columns:

- **extends**: the name of another mode on the same sheet. Every empty cell of the row takes that mode's value
  (chains are followed). A cell holding just `-` stays empty instead of inheriting.
- **set**: lines added at the top of the main prompt, typically `$name := value` lines that override the
  inherited definitions (`$kind := games`). Inherited along `extends`; a row's line for a name replaces its parent's.
- **hidden**: `1` / `yes` keeps the row out of the mode list, for a base that other modes extend.

The **mode bar** under the prompt preset bar lists every mode (grouped by file in a folder). Picking one fills
the main prompt, the main negative and one character prompt per non-empty `char_N` cell (as many as the
selected model takes: 6 before V5, more on V5; boxes that come out empty are not sent), sets the size when the
`size` cell holds one (`832x1216`), and sets character positions from `char_N_pos` (`x, y` between 0 and 1). The
cells are copied as written, so they use the same syntax as the prompt boxes. Character prompts go into cards in
a **Mode slots** folder of the character list; the cards are reused, and every other character is turned off.
Applying a mode clears the active prompt preset (so the preset is not overwritten). **Apply again** re-reads the
sheet after you edit it. The bar is hidden while no workbook has a modes sheet.

## Story panels: the `panels` sheet

Each story is its own workbook in the folder, with a sheet named **panels**. Its rows are the panels in reading
order and use the modes columns (`main`, `main_neg`, `char_N`, `char_N_neg`, `char_N_pos`, `size`, `extends`,
`set`, `hidden`, `note`); column A is the panel's name. A hidden row (`hidden` = yes) can hold what every panel
shares, and a panel can `extends` the previous one so only what changes is written again.

The **story bar** under the mode bar (shown while a workbook has a panels sheet):

- the story picker (one entry per workbook with a panels sheet, named after the file);
- previous / next and _N / total_, which opens the list of panels; going to a panel fills the prompt panel
  from its row, like applying a mode;
- while a panel is active, every image is tagged with it and saved, even with auto-save off, into
  `<scene folder>/story - <story>/<NNN panel>/`; the bar shows that panel's images, newest first; click one
  to view it, the star marks the ones to keep;
- **export** copies every panel's starred images (or its newest image when none is starred) into a folder, in
  panel order: `001 p01-1.png`, `002 p01-2.png`, `002 p01-2_2.png` …;
- **×** stops working on panels (applying a mode does this too); **▶** starts again at the last panel.

Pins are kept per story while panels are active.

## Style layer

The **Style layer** bar under the mode bar holds a main-prompt text and a negative text that are added to every
image (and to the roll preview and token counts), on top of whatever the prompt boxes hold. Applying a mode or a
prompt preset replaces the prompt boxes but never the style layer, so artist sets, composition tags and similar
can be swapped on top of any mode without putting them in every mode's cells. The switch turns the layer off
without clearing it.

- The style text is prompt text like any other: fragments, `<Sheet/Key>`, wildcards and `${...}` of the mode's
  variables all work, and a `$name := ...` line in it fixes a variable of the mode.
- In the main prompt the style text goes **right before the first `Text:` block**, so rendered text stays the
  last thing in the prompt. Without a `Text:` block it is added at the end. In the negative it is added at the end.

## Character positions: `@pos(x, y)`

A character prompt may contain `@pos(x, y)` (0 to 1, from the top left), written directly or coming from a
fragment, a cell or a `${...}` branch. It is removed from the prompt and sets that character's position, and
coordinates are turned on for the image. When several come up, the last one wins, so a general default can be
followed by a more specific value: `@pos(<positions/${act}_lead ?? positions/lead>)`. An empty `@pos()` (a blank
position cell) is removed and changes nothing, so positions can be left to NovelAI until a cell is filled. The roll
preview shows each character's position.

## Controls panel (pins)

The **Controls** panel sits in the prompt area, under the style layer. It is always there (not a popup) and
folds away with its header; while it is folded, its active choices are shown as chips. It rolls the current
prompts once and lists every variable with its value, grouped as the `controls` sheet says. It rolls again when a
mode is applied, after every change, and with **Roll again** (which also re-reads the controls sheet).

While a mode is applied, the mode's prompt and negative (the template the controls drive) are in a closed
**Mode prompt & negative** drawer under the panel, and the panel takes the free height. Open the drawer to read
or edit the template; the dice button next to it opens the roll preview.

Open a control to choose how its variable rolls:

- **Entries**: tick any number of entries. One ticked entry fixes the variable; several make it roll among just
  those, each with a **weight** (slider or number; 0 switches an entry off without unticking it). The entries
  are the rows of the control's `choices` reference, or else the options of the variable's definition.
- **By column** (row() / deal() variables): pick a column (and a sheet, when the choices span several) and tick
  values; each ticked value is the pool of rows with that value, with its own weight, e.g. "an indoor location
  ×2 or an outdoor location ×1".
- **Random as defined** removes the choice; **Keep current value** fixes the value the variable has now; a typed
  value or expression can be pinned too.

**Reset all** clears every control. Choices are pins: each is sent with the image as `$name := ...` and wins over
every definition of that name, including `:=` lines in the prompt, without a "defined more than once" error.
Ticked entries become `random(a @2, b)` for random() variables and `row(<Sheet/key#5> @2, <Sheet/key#9>)` /
`deal(...)` for row variables (see [several references](#several-weighted-references)). Variables rolled after
a pinned one use its value (pin `$loc`, and the outfit lookups that read `${loc.outfit_category}` follow).
Choices belong to the mode they were set in: applying another mode swaps in that mode's choices, and switching
back restores them. They stay until removed, also across restarts. The variables list in the roll preview and in
an image's metadata has pin buttons and **Pin all**, to repeat an image's rolls.

### The `controls` sheet

Optional. One row per variable; the order of the rows is the order of the panel:

| variable | label    | group | input | choices                    | show       | weights | filters               | open | hidden | note |
| -------- | -------- | ----- | ----- | -------------------------- | ---------- | ------- | --------------------- | ---- | ------ | ---- |
| loc      | Location | Scene | both  | `<locations/*> <media/*>`  | location   |         | pool, outfit_category | yes  |        |      |
| second  | Second    | Cast  | pick  | `<cast/*[pools~=group_a]>`   | key        |         |                       |      |        |      |
| lu       |          |       |       |                            |            |         |                       |      | yes    |      |

- **group**: heading the control is listed under (each heading folds).
- **input**: `pick` (tick entries), `filter` (tick column values), `both` (default for row variables), or
  `hidden`.
- **choices**: one or more references whose rows are the entries (any pool syntax works). Empty: the options of
  the variable's definition (fine for `random(...)` variables).
- **show**: the column(s) an entry is labelled with (`key`, `act`, `key, pools`); empty: the row's key.
- **weights**: `no` hides the weight boxes.
- **filters**: the columns offered under _By column_ (empty: every column with short values).
- **open**: `yes` opens that control when the panel first loads.
- **hidden** / variables without a row: listed under _Advanced_.

None of the panel's labels, groups or entries are in the app: they all come from this sheet.

## Scene recipes, row settings and chances

A request can carry `scene` settings (`src/shared/scene-recipes.ts`), kept by the app and not in the workbook:

- **Recipes** are weighted alternatives. One is chosen per image by its share, and all of its conditions must hold.
  A condition names a variable, a column (`key` for column A, `#` for one exact row, nothing for the value itself),
  `is` / `not`, and any number of values. A comma list in a cell matches when one of its items does.
- A condition **narrows** a definition, while a pin replaces it. The definition still runs in its place, so
  `row(<poses/*[spot~=any,${place.spot}]>)` keeps looking at the place. A roll that cannot meet the conditions is
  thrown away and repeated. If a recipe can never be met, another one is used; when none can, the image fails and
  names the recipe and the variable.
- **`force`** replaces a definition where it stands, for values its own options do not include.
- **`includeOff`** lets the variables with conditions pick rows whose weight is 0.
- **Row settings** switch rows on or off or change their weight. They are kept under the row's key and text, so
  inserting or sorting rows does not lose them. Changing a row's text does.
- **`chances`** replace the percentage of `chance()` variables, for every image or for one recipe.

### The scene desk

The row under the image shows the values chosen for the image being generated, as soon as it starts. Click one to
keep it for the next images. The buttons at its end open the controls in a second window, show them beside the
image, or fold both side panels away. The row is hidden while no workbook has a `controls` sheet.

- **Compose**: recipe cards, saved recipe sets, the real percentage of every `chance()` control with an own default
  instead of it, and which values the row shows. Conditions are offered for the controls that the current prompts
  use: `row()` / `deal()` controls with `choices` by the columns in `filters` or by exact entry, the others as
  overrides. An override accepts any text. Give such a control `choices` to list a sheet's keys for it.
- **Weights**: every row of a sheet with its switch, weight and share. Bulk buttons act on the filtered rows.
- **Preview**: 20 rolls without generating. **Use this** locks a roll's values.

The desk is saved in the app's database (`scene_desk`), not per mode and not in the workbook. The **Active** switch
turns all of it off, locks included.

Pins still win over recipes. `<Sheet/Key#12>` also finds its row again after it moved, if no other row has that key.

## Editor help

In every prompt box:

- after `<`, the workbook's sheets are suggested next to the saved fragments; picking a sheet inserts `Sheet/`
  and lists its keys, with `*` (any row) and `**` (keys evenly) first;
- after `${`, the variables defined in the prompt boxes and in the last roll of the controls panel are
  suggested; after `${name.`, the columns of the sheet a `row()` / `deal()` variable reads from;
- a literal `<Sheet/Key>` whose sheet exists but has no such key is underlined in red as you type.
  References built with `${...}`, `??`, pools or filters are not checked there; the workbook check covers them.

The workbook's sheets and keys are re-read at most every 15 seconds, so keys added in Excel appear shortly after
saving.

## Workbook check

The shield button in the mode list opens **Check workbook**. It lists every literal reference written in a sheet
cell or a mode cell that resolves to nothing (references containing `${...}` cannot be checked this way), then
rolls every mode 50 / 200 / 500 times without generating and shows, per mode: how many rolls would fail and why,
how many rolls have subject count tags (`3girls`, `1boy`, `1other`) that differ from the number of character
boxes that came out non-empty, and how often each variable took each value.

## Roll preview and image metadata

- The **dice button** next to the prompt header rolls the current prompts once without generating: it shows the
  final main / negative / character texts, every variable's value and every fragment line and sheet row that
  was picked (with its row number), or the error that generation would fail with. `<*...>` walks are not
  advanced by a preview.
- Every generated image stores the rolled variables in its metadata (PNG). The metadata dialog lists them.
- **Copy as fixed values** (in both places) copies one `$name := ...` line per variable. Paste the lines into the
  main prompt to reproduce those exact values (rows are referenced as `<Sheet/Key#row>`) while everything else
  rolls again; delete the lines you want to roll freely.
- Token counts use each variable's first option and never fail.

## Processing order

1. Comment lines (`#`) are removed.
2. `${...}` blocks, and references that contain one, are set aside. `$Name = ...` lines are collected from every
   prompt field, and from every fragment line / cell that gets picked while `<fragments>`, `<Sheet/Key>` and the
   existing wildcard syntaxes are expanded.
3. Every collected definition is rolled once, in order (pins first, then fixed `:=` definitions).
4. The set-aside blocks and references are resolved, in any field, in any order. The chosen text is expanded
   like normal prompt text.
