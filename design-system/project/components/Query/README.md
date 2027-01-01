A query or code shown or edited in place. `vz-query`: `code` type on `sunken`.

With a coarse pointer the well is `control-touch` tall with `body`-size text, like any text input, and an editor placed inside it inherits that size.

It scrolls sideways instead of wrapping, because line breaks change how a query reads. The editor marks errors with a `status-critical` underline; it does not colour tokens by type.

An editor's suggestions, the details of the one selected and the tooltip of an error are overlays: `raised` with `shadow-overlay`, `radius-3`, on `layer-popover` (Layers). They open from the well, which clips what overflows it because it scrolls the query sideways, so they are placed in the document's body, fixed to the window, not inside the well; they open below the line, or above it when there is more room there, and follow it as the page scrolls.
