# Ship types — one file per ship

Every ship type is one Markdown file in this folder, and `index.json` lists them
in order, by group. These files are the **only** place a ship type's values
live. They are read by:

- the **Ship Gallery** on the Rules page, the one place the types are shown (the
  Ship Rules point there),
- the GM Dashboard's **Shipyard** and ship cards, and
- the player sheet's ⛵ Ship section.

A ship in a campaign stores only its type (the file name) and its story changes, so
correcting a value here changes every ship of that type.

## Adding a ship type

1. Copy a file, e.g. `sloop.md` → `ketch.md` (the file name is the type's key — keep
   it once ships use it).
2. Change the heading, the italic summary line, the value table, the description and
   the **Benefits:** / **Flaws:** lines. Keep the table's row labels as they are.
3. Add `"ketch"` to its group's `ships` list in `index.json` (that sets its place in
   the gallery). A new group gets a new entry there.
4. Set its price by the rule below.

## Prices

Every price follows one rule of thumb, so the list stays in order: a bigger or
better-armed ship never costs less than a smaller, weaker one.

- **Size:** about 6 × Hull × √Hull Dbl., so a bigger hull costs more per point.
- **Guns:** add for every damage die, broadside and chasers alike: d6 100, d8 150,
  d10 250, d12 400.
- **Build:** no sails (oars or poles only, like the rowboat and the lighter) about
  half; an older design (the cog, the carrack) about 0.8×; special fittings on top
  (the war galley's bronze ram, about 400).
- Round it to a plain number. A type can sit up to about 15% above or below, for
  what the numbers don't show (a fine sailer, a rough build).

The outrigger canoe is the one exception: islanders build their own. The yard repair
price (Ship Rules Section 7) follows from the price, so a price change changes it too.

## Pictures

Put the picture next to the file (landscape works best) and add a line to the file:

    ![Sloop](sloop.webp)

The gallery, the shipyard and every ship of that type show it (a ship can
still get its own picture under Edit ship).
