// atelier_go for bin/atelier-mcp.mjs: an entry in the shape of its TOOLS table, a factory as in marks.mjs.
export function goTools({ api, canvasOf, CANVAS, BOARD, ID }) {
  const px = { type: 'number' };
  return {
    atelier_go: {
      description: 'Moves the user\'s view of the open canvas to a board, several boards, an element, an area, a page or the whole page, or zooms; back puts their view back. '
        + 'Use when the user should look at something that is out of their view, not while you work: they see who moved them, can go back, and can block you. '
        + 'Give one target; zoom goes with any of them but back, or alone. '
        + 'The user\'s hand comes first: while they pan, zoom, draw, comment or use a board it waits, and gives up after 10 seconds with the reason. It is refused during a pause, in full-screen Play, and when they blocked you. '
        + 'Never under 10 % zoom, so a very big page does not fit: check boardsInView. No file, comment or selection on the page changes; another page clears the selection and the marks. '
        + 'Returns {moved, page, zoom, boardsInView, boardsOnPage, note?}; with moved false the note says why. Needs the Atelier panel open.',
      props: {
        canvas: CANVAS, board: { ...BOARD, description: 'This board, whole' },
        boards: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100, description: 'These boards together, all on one page' },
        id: { ...ID, description: 'This element, from atelier_tree or atelier_resolve' },
        area: { type: 'object', properties: { x: px, y: px, w: px, h: px }, required: ['x', 'y', 'w', 'h'], description: 'This part of the page, in page px' },
        page: { type: 'string', description: 'A page id. Alone: that page, as the user left it; with area or whole: there' },
        whole: { type: 'boolean', description: 'true: everything on the page' },
        zoom: { type: 'number', minimum: 0.1, maximum: 2, description: 'From 0.1 (10 %) to 2 (200 %); default: what fits, at most 1' },
        back: { type: 'boolean', description: 'true: the view the user had before agents moved it; does nothing once they moved on themselves' },
        asked: { type: 'boolean', description: 'true only when the user asked you, in words, for this move. Never to get around a refusal' },
      },
      run: async ({ canvas, ...rest }) => api('POST', '/__agent/go', { canvas: await canvasOf({ canvas }), ...rest }),
    },
  };
}
