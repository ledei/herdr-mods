// A stand-in for the drawing (it gets its own half later): it sends one change, and keeps what it is told.
import { board } from "../newpill/shell.mjs";

export const CHANGE = { step: "11", agent: "test-b", maker: "claude", model: "sonnet", effort: "high", why: "It reads faster." };
const JS = `
  const ui = document.querySelector("script[data-ui]").dataset.ui;
  window.got = [];
  addEventListener("message", (e) => { if (e.source === parent && e.origin === ui && e.data?.__atelier === "sent") got.push(e.data); });
  window.give = (id = crypto.randomUUID(), more = {}) => { parent.postMessage({ __atelier: "send", id, v: 3, changes: [${JSON.stringify(CHANGE)}], ...more }, ui); return id; };`;
export const drawing = (js = "") => board({ body: `<button id="send" onclick="give('pressed')">Send</button>`, js: JS + js });
