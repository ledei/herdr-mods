// atelier_mark for bin/atelier-mcp.mjs: an entry in the shape of its TOOLS table, a factory as in t12.mjs.
export function marksTools({ api, canvasOf, CANVAS }) {
  const n = (description) => ({ type: 'number', description });
  return {
    atelier_mark: {
      description: 'Draws boxes, circles, arrows and labels over the open canvas, for 30 s. '
        + 'A mark on an id follows that element. A new call adds to what is there; each mark goes away by itself, and all of them when the user clears them, changes page or steps in. '
        + 'Never saved: no board, file, board shot or recording gets them, and they take no clicks. Needs the Atelier panel open. '
        + 'Use when you explain something and the user should see which part you mean. '
        + 'Returns {drawn, marks (yours and others\' on the canvas now), seconds, outOfView? (the numbers of marks the user cannot see now)}; for clear {cleared: true, marks (others\' still there)}.',
      props: {
        canvas: CANVAS,
        marks: {
          type: 'array', maxItems: 20, description: 'At most 20 on a canvas at a time',
          items: {
            type: 'object', required: ['shape'], additionalProperties: false,
            properties: {
              shape: { type: 'string', enum: ['box', 'circle', 'arrow', 'label'] },
              id: { type: 'string', description: 'The element to mark or point at, from atelier_tree or atelier_resolve' },
              board: { type: 'string', description: 'The board; alone it marks the whole board. Not needed with id' },
              x: n('Board px, as all numbers here, within 100000 either way. Box and circle: the left edge. Label: its left edge. Arrow: where it starts'), y: n('The same, from the top'),
              width: n('Box and circle'), height: n('Box and circle'),
              x2: n('Arrow: where it ends, with the head'), y2: n('The same, from the top'),
              text: { type: 'string', maxLength: 80, description: 'Plain text, at most 80 characters (code points: a simple emoji is one). On an arrow it sits at the start' },
            },
          },
        },
        clear: { type: 'boolean', description: 'true, without marks: takes your own marks away' },
      },
      run: async ({ canvas, ...rest }) => api('POST', '/__agent/marks', { canvas: await canvasOf({ canvas }), ...rest }),
    },
  };
}
