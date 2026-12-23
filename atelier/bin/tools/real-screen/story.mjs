// Runs in the page: one story of a file, put together as Storybook does it (the file's args under the story's own).
const HELPERS = ['decorators', 'play', 'loaders', 'beforeEach'];

/** A component that draws the story. Throws, in words for the person, when it needs something only Storybook has. */
export function compose(file, name, createElement) {
  const meta = file.default, names = Object.keys(file).filter((k) => k !== 'default'), story = names.includes(name) ? file[name] : null;
  if (!meta || typeof meta !== 'object') throw new Error('the story file has no default export that describes its stories');
  if (!story) throw new Error(`there is no story "${name}" in the file. It has: ${names.join(', ')}`);
  for (const [who, part] of [['file', meta], ['story', story]]) {
    const used = HELPERS.find((k) => (Array.isArray(part[k]) ? part[k].length : part[k]));
    if (used) throw new Error(`the ${who} uses "${used}", which only Storybook can run. Write a small story file without it, and put what it adds around the story in a wrapper`);
  }
  const args = { ...meta.args, ...story.args }, render = typeof story === 'function' ? story : story.render ?? meta.render, component = story.component ?? meta.component;
  if (!render && !component) throw new Error('the story has no component and no render');
  return () => (render ? render(args, { args, name }) : createElement(component, args));
}
