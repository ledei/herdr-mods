# The .dc.html board format

Atelier runs the same boards as Claude Design. Keep every rule here, or the board stops opening in claude.ai.

## One board, one file
- A board is `<Name>.dc.html` beside canvas.json. Its entry in canvas.json (`x, y, w, h, title, page, is_interactive`)
  places it; change entries only through atelier_board.
- The head keeps `<script src="./support.js"></script>` exactly as written. Atelier serves its own copy of that runtime.
- The design lives between `<x-dc>` and the last `</x-dc>`. Styles and font links go in `<helmet>` inside it.
- Logic goes in `<script type="text/x-dc" data-dc-script data-props='…'>` holding `class Component extends DCLogic`:
  plain JS, no imports. `renderVals()` returns what the template reads; `this.state`, `setState` and React's
  class lifecycle work; there is no `render()`.

## Template syntax
- Holes: `{{ a.b }}` is a dotted lookup only. Work out anything else in `renderVals()` and return it by name.
- Attributes: `x="text"` is a string, `x="{{ v }}"` the raw value (number, function), `x="a {{v}} b"` a string.
  Events are camelCase holes: `onClick="{{ next }}"`.
- `<sc-if value="{{ open }}" hint-placeholder-val="{{ true }}">` branches; `<sc-for list="{{ rows }}" as="row"
  hint-placeholder-count="3">` repeats, with `{{ row.x }}` and `{{ $index }}`. Always set the hint attributes.
- `<dc-import name="Card" item="{{ it }}" hint-size="100%,120px"></dc-import>` mounts the sibling Card.dc.html.
  Never self-close it and never write `<Card/>`.
- Links: `<a href="Next.dc.html">` moves Play to that board. Style the `<a>` itself as the button; a button inside it
  eats the click. State does not carry across boards: a flow that shares state is one board with one `<sc-if>` per screen.

## Tweaks (data-props)
- `data-props` is single-quoted JSON: per prop `{"editor": "text"|"color"|"int"|"float"|"range"|"boolean"|"enum"|null,
  "default": …}`, plus `options`, `min/max/step`, `section`. Escape `&` as `&amp;` and `'` as `&#39;`.
- `default` only seeds the panel: read `this.props.x ?? fallback` in `renderVals()`.
- Tweaks are levers (a scenario, a start screen, mock data on or off, one accent), not copy. Write copy as literal text.

## Canvas entries
- `"is_interactive": true` marks a board that really works (handlers, inputs, links); it gets a Play button.
- Never add keys to canvas.json. Atelier keeps its own state in `.atelier/`, so the folder stays a Claude Design canvas.
