# herdr-web wire protocol, v2

This file is the contract between the three parts of the herdr browser mod:

- **herdr-web** (`helpers/web/main.swift`) is the only browser. It owns every tab: the user's and every agent's.
- **herdr-browser** (`helpers/chrome`, Rust) is the MCP front (`mcp`, `call`) and the cookie CLI (`cookies`). It talks to herdr-web as a client.
- **The panel** (`mod/main.js`) is the Browser panel in Herdr. It talks to herdr-web as a client.

Words used below:

- "Swift" means herdr-web and "Rust" means herdr-browser.
- A **group** is a set of tabs: the user's (`"user"`) or one agent terminal's.
- The **shown group** is the group whose tabs the panel shows.
- The **lease** is live while a panel sent `rect` or `lease` in the last 3 s. The panel sends one every 250 ms and an explicit `hide` when it closes, so the margin only matters when Herdr stalls (it can skip about a second of frames). While no lease is live the helper ticks at 4 Hz instead of 60.

Anything this file does not fix is up to the implementer. If an implementer has to break a rule here, they report it; they do not quietly diverge.

## 1. Transport and discovery

### Transport
- The transport is TCP on 127.0.0.1, carrying one JSON object per line (UTF-8, `\n`-terminated) in both directions. Nothing changes from v1.
- Swift writes the port file once its listener is ready. The file holds `<port>\n<token>`: the token is 48 hex characters, the file mode is 0600 and the directory mode is 0700.
- The first line a client sends must be `hello` with the right token. Otherwise Swift closes the connection.
- Nobody ever prints or logs the token, or a cookie value.

### Files under `<app_home>/data/herdr-web/`
| file | written by | meaning |
|---|---|---|
| `port-<herdrPid>` | Swift | The live helper for that Herdr app process. `<herdrPid>` is the pid of the Herdr GUI, not of herdr-web. |
| `port-<herdrPid>.lock` | Swift | An exclusive `flock` that Swift holds for its whole life. |
| `helper-<herdrPid>.log` | whoever spawned it | herdr-web's stdout and stderr. |
| `selections/<ms>.png` | Swift | Element screenshots from Select element (as in v1). |
| `view-<herdrPid>.json` | Swift | What the user sees in the panel, for the prompt hook (§8). Mode 0600, removed on exit. |

### One instance per Herdr pid
- At startup, Swift opens `<port-file>.lock` (O_CREAT, mode 0600) and takes `flock(LOCK_EX|LOCK_NB)`.
- If the lock fails, another herdr-web owns this pid. Swift prints `herdr-web: another instance owns <port-file>` and exits 0 before it opens a window or a listener.
- This settles the race between the panel's spawn (which runs `rm -f` on the port file first) and the front's spawn: the first process to get the lock wins.
- Once a second, in `tick`, Swift rewrites its port file if the file is missing. A panel that ran `rm -f` after the winner wrote the file then finds it again within about 1 s.
- Swift removes its port file before it exits. That happens when Herdr is gone (`kill(herdrPid,0) != 0`), after `quit` (the panel sends it when the person closes it: running requests finish first, waiting ones do not start, and a `rect` or `lease` calls it off) and after 10 minutes (`--idle-exit <seconds>`) with no panel connected and no request. Swift removes the file only if it still holds Swift's own port and token.

### Command line
```
herdr-web --herdr-pid <pid> --port-file <path> [--ephemeral]
```
- `--ephemeral` makes the user's tabs use `WKWebsiteDataStore.nonPersistent()`; without it, they use `.default()`, as in v1.
- Every agent group has its own `nonPersistent()` store (lives until the group closes or the helper exits). When it is created it gets a copy of the user's cookies except `localhost`, `127.0.0.1`, `::1` and `*.localhost`, and a Chrome sign-in import also writes its non-localhost cookies to every live agent store. Popups keep the opener's store.
- Tests always pass `--ephemeral`.

### Discovery (Rust, `native.rs`)
Rust runs these steps once per request attempt, the way `Conn::request` reconnects today.

1. List `<app_home>/data/herdr-web/`. Keep only names that match `^port-[0-9]+$`; `.lock` and `.log` files are skipped.
2. Drop any file whose pid is not alive. A pid is alive when `kill(pid,0) == 0` or errno is `EPERM`.
3. Order the rest by file mtime, newest first. For each one:
   - read `port` and `token`;
   - connect with a 2 s timeout;
   - send the hello for its role (§2);
   - read lines for up to 3 s until one has `ev == "hello"`.
   The first helper whose hello reply has a number `v >= 2` is used, on that same connection.
4. If no helper qualified, but one that is alive answered a hello without `v`, return the error `herdr-web is an older version: close and reopen the Browser panel in Herdr to update it`. Rust does not spawn in this case.
5. If `HERDR_BROWSER_NO_SPAWN=1` is set, or the role is `cookies`, return the error `open the Browser panel in Herdr`. The cookie CLI never spawns.
6. Otherwise run `pgrep -x Herdr`. If it prints exactly one pid, spawn (below). If it prints none or several, return the error `open the Browser panel in Herdr`.

### Spawn by the front
- Rust runs `mkdir -p <dir>` with mode 0700.
- It does not remove any file. The lock decides which helper runs.
- It runs `<app_home>/bin/herdr-web --herdr-pid <pid> --port-file <dir>/port-<pid>`, and adds `--ephemeral` when `HERDR_WEB_EPHEMERAL=1` is set.
- The child's stdio:
  - stdin is `/dev/null`;
  - stdout and stderr are appended to `<dir>/helper-<pid>.log`;
  - the child runs in its own process group (`process_group(0)`) and is reaped in a thread.
  - Nothing is inherited, because an inherited stdout would corrupt the MCP stream.
- If `bin/herdr-web` is missing, return the error `herdr-web is not installed (run install-helpers.sh)`.
- Then Rust repeats step 3 for `port-<pid>` only, every 200 ms for up to 8 s.
- If no helper answers in that time, return the error `herdr-web did not start (see data/herdr-web/helper-<pid>.log)`.

A helper spawned by the front has no panel, so it shows no window. The panel adopts it later through its usual `nativeOpen`, because both use the same `port-<pid>`.

## 2. Hello, roles, envelopes

### The three hellos
| role | client sends (first line) | Swift replies (first line back) | then |
|---|---|---|---|
| panel, v2 | `{"op":"hello","token":T,"v":2,"role":"panel"}` | `{"ev":"hello","v":2,"role":"panel"}` | One `tab` event for every tab in every group, then one `groups` event. |
| panel, legacy | `{"op":"hello","token":T}`: `v` missing or below 2, and `role` missing or `"panel"` | `{"ev":"hello","v":2,"role":"panel"}` | `tab` events for user-group tabs only, now and later. It gets no `groups` event and no `selecting` event. |
| agent | `{"op":"hello","token":T,"v":2,"role":"agent","name":N,"group":G,"terminal":TERM\|null,"stays"?:bool}` | `{"ev":"hello","v":2,"role":"agent","group":G}` | Only `res` lines. Without `name` the group keeps the one it has. `stays`: the connection is open as long as the agent lives (the MCP door), see §11. |
| cookies | `{"op":"hello","token":T,"v":2,"role":"cookies"}` | `{"ev":"hello","v":2,"role":"cookies"}` | One `groups` event as a snapshot, then only the `cookies` reply. |

A hello with `v:2` and no `role` is a v2 panel.

Rules for the agent hello:
- The agent's `G` comes from `agent_group_key(name, HC_TERMINAL_ID)`. That function moves from `engine.rs` to `proto.rs` unchanged. It gives `"t:<terminal>"` when the terminal is set, else `"n:<name>"`. The terminal and name are trimmed, control characters are removed, and each is cut to 64 characters.
- Swift trusts `G` only when it matches `^(t|n):[^\x00-\x1f]{0,64}$`. Any other `G` (including `"user"`) gets `{"ev":"hello","v":2,"role":"agent","error":"bad group"}` and Swift closes the connection.
- An agent hello without `v >= 2` is closed without a reply.
- Groups keep cooperating agents apart; they are not a security boundary. `HC_TERMINAL_ID` is not secret, and any process of the same user can read the token, so it can claim another terminal's group or connect as a panel.
- Before the hello, a first line that is not JSON closes the connection, and so does a partial line over 64 KB (over 64 MB after the hello).
- `name` is the MCP `clientInfo.name`, or `--name` for the `call` door (default `"cli"`). Swift stores it as the group's `name`; the last name seen wins.
- An agent hello does not create the group. The group's first `req` does (§4).

### What each role may send
| op | panel (v2 and legacy) | agent | cookies |
|---|---|---|---|
| `rect` `lease` `hide` `theme` `tab` `select` `close` `go` `back` `forward` `reload` `reloadHard` `stop` `pick` | yes | no | no |
| `show` `quit` (new) | yes | no | no |
| `viewEnd` `viewStart` (§8) | yes | no | no |
| `personInput` (§10, tests only) | yes | no | no |
| `clearMarks`, `marksNow` (tests only) (§11) | yes | no | no |
| `cookies` | yes (today's `send_native` does it) | no | yes |
| `req` | ignored | yes | no |

When a role sends an op it may not use:
- An agent's line is answered with `{"ev":"res","id":<its id or null>,"ok":false,"error":"<op> is not allowed for agents"}`, and the connection stays open.
- A panel's or cookie CLI's line is ignored.

### Replies go to the connection that asked
- Every reply (`res`, `cookies`) goes only to the connection that sent the request. Today's `send()` broadcasts to everyone; v2 drops that.
- Events go to panel connections only, and legacy panels see user-group tab events only (see above).

### Agent request and response
```
→ {"op":"req","id":7,"tool":"click","args":{...}}
← {"ev":"res","id":7,"ok":true,"data":<any JSON>}
← {"ev":"res","id":7,"ok":false,"error":"<one line>"}
```
- `id` is echoed back exactly as sent. Rust numbers requests 1, 2, … on each connection.
- Every `req` gets exactly one `res`.
- `error` is always one line with no newlines, because `tool_error` shows only the first line.
- A connection may have several requests in flight. Swift runs one group's requests one at a time, in the order they arrive. The exception is `select_element`: its wait does not hold up the group's queue.
- Swift's deadline for a request (§5) counts from when its `req` line arrives, so time spent waiting in the queue counts too. When the deadline passes before the request starts, the answer is `<tool> timed out after <n> s`.
- A queued `req` whose connection has closed is dropped without running. That way Rust's reconnect-and-retry never repeats a click.
- An unknown `tool` gets the error `unknown tool "<tool>"`.

## 3. Tools: what Swift receives and returns

Rust keeps every MCP tool name, input schema and render step. For each tool it validates the arguments, sends one `req` (plus at most one sleep, for `wait`), then post-processes the `data`.

These args are common to the table below:
- **`tab`** is an optional integer tab number in the caller's group. When it is absent, the group's active tab is used.
  - Rust rejects a `tab` that is not an integer, with `tab must be a tab id from tabs`.
  - Swift answers a number outside the caller's group with `no tab <n>; call tabs to list them`, and a group with no tab with `no tab is open`.
- **`ref`** is a JSON integer: the N of `eN`. Rust's `get_ref` parses `"e12"` into `12`.

| MCP tool | Rust before sending | `tool` and args Swift receives | `data` Swift returns | Rust after |
|---|---|---|---|---|
| browser_tabs | Validates `action`, which must be list, new, close or select; otherwise `action must be list, new, close or select, not "<a>"`. On `new` with a url, it runs `normalize_url`, then `agent_url_ok`. | `tabs {action, id?: int, url?: string}` | `[{id:int, title, url, active:bool}]`: the caller's tabs, in tab order, after the action. | as is |
| browser_navigate | With `url`: `normalize_url`, then `agent_url_ok`. Otherwise `action` must be back, forward or reload; else `give url, or action "back" \| "forward" \| "reload"`. | `navigate {tab?, url?: string, action?: "back"\|"forward"\|"reload"}` | `{url, title}`, plus `failed: "<text>"` when the load failed | as is |
| browser_screenshot | none | `screenshot {tab?}` | `{data: <base64 PNG>, w:int, h:int, mimeType:"image/png"}`. `w` and `h` are the PNG's pixel size, which equals the viewport in CSS px. | `png_size` check (`not a PNG`), then `render` / `save_shot` unchanged |
| browser_read_page | Validates `filter`; clamps `max_chars` (default 40000) to the range 500–400000; parses `ref`. | `ax {tab?, root?: int}` | `{nodes:[AXNode], passwords:[int]}` (§3.1) | `format_ax(nodes, interactive, root, passwords, max)` unchanged, giving `{text}` |
| browser_find | `query` is required; an empty query gives `query is empty`. | `ax {tab?, boxes:true}` | the same, and every node that has a `backendDOMNodeId` also carries `box` | `find_nodes(nodes, query, passwords)`, then `[{ref:"e<N>", role, name, box}]`, taking `box` from the node whose `backendDOMNodeId` is N |
| browser_click | Validates `button` (default left; else `button must be left, right or middle, not "<b>"`). Clamps `clicks` to 1–3. Runs `parse_mods`, giving bits. Needs `ref`, or both `x` and `y`; else `give ref, or x and y (viewport CSS px, as in the screenshot)`. | `click {tab?, ref?: int, x?: num, y?: num, button: "left"\|"right"\|"middle", clicks: 1..3, mods: int}` | `{x, y}`: the point clicked, in viewport CSS px | as is |
| browser_type | `text` is required. | `type {tab?, ref?: int, text: string, clear: bool}` | `{}` | `{typed_chars: text.chars().count()}`. The text is never echoed. |
| browser_key | `key_ops`/`parse_chord`, including the clipboard refusal; then one key object per chord (§3.2). | `key {tab?, keys:[{key, code, text, mods:int}]}` | `{}` | `{pressed: n}` |
| browser_form_input | `ref` is required (`ref is required`); `value` must be present (`value is required`). | `form_input {tab?, ref: int, value: <any JSON>}` | the object FORM_JS returns, such as `{ok:true, kind, value?\|checked?}`. When FORM_JS returns `{error}`, Swift answers with `ok:false` and that error text. | as is |
| browser_scroll | none | `scroll {tab?, ref?: int, x?: num, y?: num, dx: num, dy: num}`. `dx` and `dy` default to 0. A missing `x` or `y` means the viewport's centre. | `{scrollX, scrollY}` of the top window | as is |
| browser_get_page_text | Defaults `max_chars` to 50000, with a minimum of 100. | `get_page_text {tab?}` | `{title, url, text}`, where `text` is the raw `document.body.innerText` (`""` when there is no body) | adds PAGE_NOTE, clips, adds the truncation note (the code moves from agent.rs) |
| browser_javascript | `code` is required. | `javascript {tab?, code}` | the value as JSON; `undefined` becomes `null` | `render`, with PAGE_NOTE |
| browser_console | none | `console {tab?, clear: bool}` | `{entries:[{level, text, source, time}]}`: the whole ring, oldest first. Swift empties the ring after the snapshot when `clear` is set. | `read_ring` on `entries` with the `pattern` and `limit` args and field `"text"` |
| browser_network | none | `network {tab?, clear: bool}` | `{entries:[{method, url, status, type, failed}]}`, as for console | `read_ring` with field `"url"` |
| browser_wait | When `ms` is given, Rust sleeps `min(ms, 30000)` and sends nothing; the result is `{waited_ms}`. Without `ms` or `text`: `give ms, or text to wait for`. | `wait {tab?, text, timeout_ms}`. `timeout_ms` defaults to 10000 and is capped at 30000 by Rust. | `{found:true}`, or the error `text not on the page after <ms> ms` | as is |
| browser_mark | At most 20 `marks`, each one's fields for its shape, `text` at most 80 characters (code points), numbers within 100000 either way, `ref` as an integer. Neither marks nor `clear: true`: `give marks to draw, or clear: true`. | `mark {tab?, clear: bool, marks: [{shape, ref \| x, y (, width, height \| x2, y2), text?}]}` | `{marks, offscreen, shown, note?}` (§11) | as is |
| browser_select_element | none | `select_element {}` | `{xml}` | `render` unchanged |
| browser_view | none (no `tab`) | `view {}`; `herdr-panel shot` sends `view {place: true}` | `{data, w, h, mimeType, url, title, own:bool, pick?:{xml, url, at}, place?}` (§8) | `png_size` check; MCP: the image, then URL, title and the pick's xml; `call`: `save_shot` as for screenshot |

Other details per tool:

- **tabs**
  - `new` loads `url`, or about:blank when there is none, and the new tab becomes the active tab. Swift returns at once; it does not wait for the load.
  - `select` needs `id` (`id is required`).
  - `close` defaults to the active tab. An unknown `id` gets `no tab <id>`.
  - An agent group always keeps one tab. Closing the last one opens a new blank tab, with a new number.
  - More than 9 tabs gives the error `At most 9 tabs`.
- **navigate**
  - `back` and `forward` first check `canGoBack` and `canGoForward`, and fail with `no page to go back to` or `no page to go forward to`.
  - Swift waits for whichever comes first: `didFinish`, `didFail` or `didFailProvisionalNavigation`, a same-document URL change, or 30 s. Then it answers `ok:true` with the current `{url, title}`.
  - Swift never runs its own `normalize()` on agent URLs. It checks `agent_url_ok` again with the same rule as Rust: after trimming and lowercasing, the URL is exactly `about:blank`, or it starts with `http://`, `https://` or `data:`. A URL that fails gets `agents may open http, https, about:blank and data: pages only`.
- **click**
  - With `ref`, Swift first scrolls the element into view (`scrollIntoView({block:"center", inline:"center"})`), then clicks the centre of its box.
  - The events are one mouseMoved, then for n = 1…clicks a down and an up with clickCount n.
  - `right` uses rightMouseDown and rightMouseUp; `middle` uses otherMouseDown and otherMouseUp with buttonNumber 2.
  - An agent right-click must never show a native context menu (§5).
- **type**
  - With `ref`, Swift calls `el.focus()` first; a Text-node ref focuses its parent element.
  - `clear` empties the field first: for input and textarea it calls `el.select()`, for contenteditable it selects the node's contents. Then it runs `execCommand('delete')`.
  - Then it runs `document.execCommand('insertText', false, text)` on the document that holds the deepest `activeElement`, following same-origin iframes down.
  - If that call returns false, the error is `the focused element does not take text; pass the ref of a text field`.
- **javascript**
  - First Swift decides, without running the code, whether it is an expression: `callAsyncJavaScript("return typeof (async function () { return (" + code + "\n) })", in: nil, in: agentWorld)` only defines the function, in the private world the page cannot reach. A `SyntaxError` means statements; any other failure is the error.
  - The code then runs exactly once, and no error makes it run again (a page that replaces `JSON.stringify` or `String` cannot make the wrapper fail into a second run).
  - An expression runs as `try { return {v: JSON.stringify(await (CODE\n))} } catch (e) { return {e: String(e)} }` with `callAsyncJavaScript(in: nil, in: .page)`. Swift parses `v` as JSON, with fragments allowed; nil becomes `null`. `{e}`, or a failure of the call itself, becomes the error.
  - Statements run as `evaluateJavaScript(code, in: nil, in: .page)`, and Swift converts the Foundation value to JSON. A type it cannot convert gives `unsupported result type`.
  - A thrown exception gives `WKJavaScriptExceptionMessage` as the error (for example `Error: boom`), or else `localizedDescription`, as one line.
  - After 12 s without an answer, Swift stops the page (§5) and answers `javascript did not finish in 12 s; the tab was stopped and reloaded`.
  - The reload makes a new document, so every earlier ref answers `ref eN is gone; call read_page again`.
  - When another tab shares the WebContent pid, or `_webProcessIdentifier` is not available, Swift does not kill anything and answers `javascript did not finish in 12 s and is still running; close the tab with browser_tabs`. It remembers that pid as wedged: when a tab closes and no tab is left in a wedged process, Swift sends it `SIGKILL`.
- **wait (text)**: Swift checks `!!document.body && document.body.innerText.includes(text)` in the private world every 200 ms.
- **console**
  - `level` is one of `log`, `info`, `warn`, `error`, `debug` or `exception`.
  - `text` is at most 2048 characters. `source` is `"<url>:<line>"` or `""`. `time` is ms since the epoch, as a number.
  - The ring keeps the last 500 entries per tab.
- **network**
  - `method` and `status` are `null` when they cannot be known; they are known only for main-frame navigations and fetch/XHR.
  - `type` is `"document"`, `"fetch"`, `"xmlhttprequest"`, or the `PerformanceResourceTiming.initiatorType`.
  - `failed` is an error string or `null`.
  - The ring keeps the last 500 entries per tab. Swift never reads `responseStatus`: it does not exist in WebKit.
- **select_element**: see §6.
- **view**: see §8.

### 3.1 AX nodes (the `ax` reply)
`nodes` is a flat array in document pre-order (`find_nodes` takes the first 20 hits). It is built by a DOM walk in the private world.

The JS returns `JSON.stringify({nodes, passwords})` as a string, and Swift passes it through `JSONSerialization`, so integers stay JSON integers. `backendDOMNodeId` must serialize as `15`, never `15.0`, because `as_i64` rejects the latter.

```
{
  "nodeId": "15",                 // string, unique in this reply (use String(ref) or a counter)
  "parentId": "14",               // string; ABSENT (not null) on the root node only
  "childIds": ["16","17"],        // strings, in document order; [] for leaves
  "ignored": false,
  "role": {"value": "button"},
  "name": {"value": "Go"},        // "" when none
  "value": {"value": "a@b.c"},    // only for form fields; NEVER present for a password node
  "description": {"value": "…"},  // optional (aria-description / title when not the name)
  "backendDOMNodeId": 15,         // the ref: JSON integer >= 1
  "properties": [{"name": "focused", "value": {"value": true}}],
  "box": {"x":0,"y":0,"w":10,"h":10} | null   // only when args.boxes; null = zero size
}
```
- **Root.** There is one root, and it stands for `document.body` (or `documentElement` when there is no body): `role` `RootWebArea`, `name` equal to `document.title`, and `backendDOMNodeId` equal to that element's ref. The body element is not emitted a second time, and its children are the root's children.
- **Subtree.** With `root: N`, the reply is the subtree of ref N, and that node has no `parentId`. An unknown ref answers `ref eN is gone; call read_page again`.
- **Roles.** A role is the explicit `role=` attribute, or the implicit role from the role vocabulary that `format_ax` knows:
  - the INTERACTIVE list: `button link textbox searchbox combobox checkbox radio switch tab menuitem option slider spinbutton`;
  - also `heading`, `StaticText`, `RootWebArea`, `generic`, `paragraph`, `list`, `listitem`, `img`, `navigation`, `main`, `form`, `table`, `row`, `cell`, `dialog`, and so on.
  - A text node with visible non-whitespace text is a `StaticText` node. Its name is the collapsed text, and its ref points at the Text node.
- **Names** come from the first of: aria-labelledby, aria-label, `label[for]` or a wrapping label, alt, title, placeholder. Only the roles that take their name from content fall back to their text content: button, link, heading, tab, menuitem, option, checkbox, radio, switch and cell. Every other element, including an unnamed container (role `generic`), gets name `""`. Its text shows up through its `StaticText` children instead, as in the agent.rs fixture, where `paragraph` and `generic` have no name. Names are cut to 300 characters and values to 500.
- **What the walk skips.** It leaves out `display:none`, `visibility:hidden` and `aria-hidden="true"` subtrees, rather than sending `ignored:true`. It goes into open shadow roots and same-origin iframes, and never into cross-origin iframes or closed shadow roots. It stops after 50,000 nodes.
- **Properties.** These are emitted only when they apply:
  - `focused`, `disabled`, `selected` and `required`, as `true`;
  - `checked`, as `true`, `false` or `"mixed"`;
  - `expanded`, as `true` or `false`, and only when `aria-expanded` is set or the element is a `<details>`;
  - `level`, as an integer, for headings.
- **Passwords.** A password node is any `input[type=password]`, or any element whose `autocomplete` contains `password` or `one-time-code`. Its ref goes in `passwords` and its node has no `value` key at all.
- **Boxes.** `box` is the border box from `getBoundingClientRect` in top-level viewport CSS px, with iframe offsets added. A Text node uses a Range's box.

**Refs**
- Each tab keeps a counter that only ever grows. The same element keeps its ref across `ax` calls within a document.
- A ref from an earlier document never resolves. A ref whose node is gone or disconnected answers `ref eN is gone; call read_page again`.
- A ref whose box has zero size, when a box is needed (click, or scroll with a ref), answers `ref eN is not rendered (hidden or display:none)`.

### 3.2 Key objects and mods
The `mods` bitfield matches `Mods::cdp_bits` in proto.rs: **Alt/Option = 1, Ctrl = 2, Cmd = 4, Shift = 8**. Swift maps the bits to `.option`, `.control`, `.command` and `.shift`. The same bits are used for `click.mods`.

Rust builds each key object from `parse_chord` like this:
- a named key gets `key` and `code` from `keys::named_key`;
- `space` gets `key " "`, `code "Space"` and `text " "`;
- a single character `c` gets `key = c`, `code = char_code(c).0`, which is `""` for characters it does not know, and `text = c`, upper-cased when shift is held and `c` is a letter.

| chord | key | code | text | mods |
|---|---|---|---|---|
| `Enter` | `Enter` | `Enter` | `\r` | 0 |
| `shift+Tab` | `Tab` | `Tab` | `""` | 8 |
| `Backspace` | `Backspace` | `Backspace` | `""` | 0 |
| `ArrowDown` | `ArrowDown` | `ArrowDown` | `""` | 0 |
| `cmd+a` | `a` | `KeyA` | `a` | 4 |
| `A` | `A` | `KeyA` | `A` | 0 |
| `shift+a` | `a` | `KeyA` | `A` | 8 |
| `space` | `" "` | `Space` | `" "` | 0 |
| `å` | `å` | `""` | `å` | 0 |

How Swift turns a key object into an NSEvent:
- `code` maps to a kVK through a table that covers every named key, every `Key*`, `Digit*`, `Space` and the punctuation codes in `char_code`. An empty or unknown `code` gives keyCode 0.
- Named keys get the mac function-key characters: Backspace is `\u{7f}`, Delete is `NSDeleteFunctionKey`, the arrows, Home, End, PageUp and PageDown are their function keys, Tab is `\t`, Escape is `\u{1b}` and Enter is `\r`.
- Every other key uses `text`.
- `charactersIgnoringModifiers` is `text` lower-cased.

**Clipboard refusal.** Swift checks a second time, behind Rust. If `mods & (2|4)` is set and `code` is `KeyC`, `KeyV` or `KeyX`, or `key` lower-cased is `c`, `v` or `x`, it refuses the whole request with the agent.rs text: `"<key>" with cmd/ctrl is paste, copy or cut, which agents may not use: it touches the user's clipboard. Use browser_type to enter text.`

## 4. Groups, tabs, limits

### Tab ids
- Every Tab has a `num`: an integer from one counter for the whole process, starting at 1 and never reused.
- Agents see only `num`, in the `id` of `tabs` and in the `tab` arg.
- In panel ops and events, a tab's `id` is a string:
  - User tabs keep the id the mod gave them (`"t<N>"`) when it gave one. Today's mod sends `tab` without an id, so its tabs get `"a<num>"` too.
  - Agent tabs get `"a<num>"`, assigned by Swift.

### Groups
- The user group (`"user"`) holds the panel's tabs. Swift never fills it on its own: when it is empty, the mod opens a tab itself.
- An agent group is created on its first `req`, with one blank tab.

### Limits
- **Tabs.** A group has at most 9 tabs. An agent gets `At most 9 tabs`. A panel `tab` op over the limit gets `{"ev":"error","message":"At most 9 tabs"}`.
- **Groups.** There are at most 8 agent groups. Before a 9th is created, Swift closes groups following `evict_pick`:
  - first a group that no agent connection is attached to and that has been idle for at least 30 min;
  - else, while there are more than 7 groups, the one idle longest, with unattached groups before attached ones;
  - never the user group, the shown group, a group with a request in flight, or a group with a paused tab (§10). If every group is protected, the count may go over 8.
- **Idle.** Once a minute, `tick` also closes any unattached group that has been idle for 30 min, except one with a paused tab.
- **Closing a group.** Its tabs close. Its `select_element` waiters get `this browser was closed`. Panels get a `groups` event.
- **What counts.** A group's `used` time is set when each request starts and ends. "Attached" means an open agent connection whose hello named that group.

### Hosting
These are Swift-internal rules, but agents depend on them.
- `current` is the shown group's active tab. It is the only view in `win`, the overlay window that sits over the panel.
- Every other tab lives in the `stage` window.
- `stage` is sized to the last panel page-rect size, in points. That is 1280x800 until a `rect` arrives.
- Every tab must stay `visibilityState=visible` with full-rate timers, including `current` while no lease is live.
- So `win` is never ordered out while it holds a view. To hide `win`, Swift sets its alpha to 0, sets `ignoresMouseEvents`, and moves it to the corner position that `stage` uses (§5). To show it, Swift reverses that.
- With no panel connected, the shown group is `"user"`.

### `show {group}` (panel)
- `show` makes `group` the shown group. Swift moves views between `win` and `stage`; a white frame is acceptable.
- An unknown group shows `"user"`.
- Any `select_element` waiters of the group shown before are cancelled with `Select element was cancelled`.
- After a `show`, Swift sends a `groups` event right away.

### `groups` event
It is sent to v2 panels and, once after hello, to the cookie CLI.
```
{"ev":"groups","helper":"9f2c…","shown":"user","view":{"on":false,"until":null},"groups":[
  {"id":"user","owner":"user","name":null,"terminal":null,"busy":false,
   "tabs":[{"id":"t1","num":1,"title":"…","url":"…","active":true,"marks":0}]},
  {"id":"t:w3p2","owner":"agent","name":"claude-code","terminal":"w3p2","busy":true,
   "tabs":[{"id":"a4","num":4,"title":"…","url":"…","active":true,"marks":0}]}]}
```
- The user group comes first, then agent groups, the most recently used first.
- `busy` means a request is in flight, or one finished less than 20 s ago.
- `active` marks the group's own active tab.
- `marks`: how many marks agents have on the tab now (§11).
- `view` says whether agents see the shown user tab through a session, and until when (§8).
- `helper` is a random id of this run of herdr-web (§10).
- The event is sent:
  - right after hello and after `show`;
  - otherwise when anything in it changes: the groups, a name, `busy`, the tabs, their order, the active tab, a url or title, or `shown`.
  - Changes are coalesced: at most one event per 250 ms, always sending the latest state.
- `busy` turning false also counts as a change, so `tick` must notice it.
- This is the truth about which tabs exist. The mod's `wantedGroup()` and the agent badge in `strip()` read it as they are.

### `tab` event
It is sent to panels; legacy panels get user-group tabs only.
```
{"ev":"tab","id":"a4","group":"t:w3p2","num":4,"url":"…","title":"…","loading":false,"canBack":false,"canForward":false,"active":true}
```
- `active` now means "the active tab of its group". For the user group, that is the same as in v1 while the user group is shown.
- Tab events carry the fields that change often (`loading`, `canBack`, `canForward`). Which tabs exist comes from `groups`.

### Panel ops, v2
Fields that are new in v2 are marked **new**; everything else is as in v1.

| op | fields | effect |
|---|---|---|
| `tab` | `id?`, `url`, `group?` **new** (default `"user"`) | Without `id` (**new**): opens a tab in `group` (any group, `"user"` included), and Swift assigns its id `"a<num>"`. An unknown group gets an `error` event `no group <group>`. With an `id` that is unknown: opens that tab in `group`, which is what the v1 user tabs do. With a known `id`: selects it. The tab becomes its group's active tab, and the view swaps if the group is shown. `url` `"about:blank"` loads the themed blank page; for user tabs any other url goes through Swift's `normalize()` (as in v1); agent-group tabs follow the agent-tab policy (§5). |
| `select` | `id` | Makes it its group's active tab. Never changes `shown`. |
| `close` | `id` | Closes the tab. If it was the last tab of an agent group, a new blank tab opens in its place. The user group may be left empty. |
| `go` `back` `forward` `reload` `reloadHard` `stop` `pick` | `id` (falls back to `current`, as in v1), `person?` (§10; not on `stop` and `pick`) | As in v1, on a tab in any group. `pick` is covered in §6. (v1's `js` op is gone: no panel sent it, and it ran any code in any tab.) |
| `rect` `lease` `hide` `theme` | as in v1 | As in v1. `rect` also records the stage size. `hide` makes `win` invisible as described under Hosting, without ordering it out. |
| `cookies` | `cookies:[CDP-style]` | As in v1. The reply `{"ev":"cookies","imported":n,"skipped":n}` goes to the requester only. Swift then reloads `current`. |
| `show` **new** | `group` | see above |
| `clearMarks` | `id` | Removes the marks on that tab (§11). |
| `quit` **new** | none | Swift removes its port file (as in §1) and exits 0. Tests and the selftest use it. |

### Other events to panels
- `{"ev":"key","name":…}`: as in v1.
- `{"ev":"picked",…}`: see §6.
- `{"ev":"selecting","on":bool,"agent":"<name>"|null}` **new**, for v2 panels only.
- `{"ev":"error","message":"…"}` **new**.

## 5. Swift constraints (from probe T0, macOS 26.6)

- **Stage window**
  - It is borderless, ordered in with `orderFrontRegardless`, alpha 0, `ignoresMouseEvents`, and `canBecomeKey`/`canBecomeMain` false.
  - Its frame sits almost entirely off screen, overlapping only the 1x1 pt bottom-left corner of `NSScreen.screens[0]` (for example origin `(-W+1, -H+1)`).
  - Windows that are off screen or ordered out go `hidden` and get throttled timers. `inactiveSchedulingPolicy` does not help.
  - As a fallback, Swift also calls the private `_setWindowOcclusionDetectionEnabled:` with `NO` on every WKWebView. It calls it through `method(for:)` after `responds(to:)` passes, and never through KVC `setValue:`, which throws an ObjC exception.
- **Both windows** override `noResponder(for:)` with an empty body, so there is no beep.
- **Input**
  - Swift calls the view's own `mouseMoved`, `mouseDown`, `mouseUp` (and the right and other variants), `keyDown` and `keyUp`. The NSEvents carry the host window's `windowNumber`, at location `web.convert(NSPoint(x: x, y: y), to: nil)`; `WKWebView.isFlipped` is true.
  - Swift never uses `window.sendEvent`, because `OverlayWindow` activates the app on mouse-down. It never posts CGEvents, never makes a window key or main, and never activates the app.
  - Swift calls `makeFirstResponder(web)` once when a view enters a window and is not that window's contentView.
- **Context menu.** An agent right-click must not open an NSMenu. While an agent click is running and for 500 ms after it, the WKWebView subclass cancels any menu in `willOpenMenu(_:with:)` with `menu.cancelTracking()`. The page's own `contextmenu` event still fires. This is untested; T4 must verify it.
- **Editing chords** (cmd+a, cmd+z, cmd+shift+z, cmd+y) must work without the Edit menu and without a key window. T4 picks the mechanism and tests it.
- **Text** goes in with `el.focus()` and `execCommand('insertText')`, run through `callAsyncJavaScript` in the private world `WKContentWorld.world(name: "herdr-agent")`. That fires trusted beforeinput and input events.
- **Our scripts** (ax, click boxes, type, form_input, scroll, get_page_text, wait) run only in that private world. Only `javascript`, and the console and network hooks, run in `.page`. The hooks are WKUserScripts injected at document start into all frames; they post to a page-world handler that only appends to the ring.
- **Snapshots** are 2x pixels even when `snapshotWidth` is set. Swift draws them again into an `NSBitmapImageRep` whose `pixelsWide` and `pixelsHigh` equal the bounds in points.
- **Runaway JS**
  - A `while(1)` in `.page` never returns and wedges that view. Discarding the view leaves its WebContent process at 100% CPU.
  - Recovery: read the pid from the private `_webProcessIdentifier`, guarded by `responds(to:)`. If no other tab has that pid, send it `SIGKILL`. Then, in `webViewWebContentProcessDidTerminate`, reload.
  - Swift holds the reply until that reload starts.
- **Agent tabs' navigation policy.** `decidePolicyFor navigationAction` on agent-group tabs allows only http, https, about, data and blob, whoever navigates. That blocks redirects and links to `file:`. Popups load in the same tab, as in v1, and the policy applies to them.
- **Clipboard guard** (user decision 3)
  - The guard wraps every agent `click`, `key`, `type`, `form_input`, `javascript`, and `tabs` with `action:"select"`. That last one is this contract's reading of "select" in the decision; see the open questions.
  - When the first guarded action starts, Swift saves every item and type on `NSPasteboard.general`, along with its `changeCount`. Guards are reference-counted, so overlapping actions share one save.
  - When a guarded action ends, Swift waits 300 ms (async page handlers), restores the saved items if `changeCount` changed, and sends the reply. The guard itself stays open 1.5 s after the action (WebKit keeps a click's user gesture through timers of up to about 1 s), and restores again at its end. A write after that, such as a `ClipboardItem` promise that resolves later, is not undone.
  - The guard never logs or returns clipboard contents.
  - Swift's own pasteboard write (a user pick with no waiters, §6) refreshes the saved state and `changeCount` while a guard is open, so the guard never reverts it.
  - `select_element` is not guarded: a user copy during the pick wait must survive.
- **Swift-side timeouts.** These deadlines are strictly below Rust's socket wait.

| tool | Swift deadline | answer when it is reached |
|---|---|---|
| navigate | 30 s | `ok`, with the current `{url,title}` |
| wait (text) | `timeout_ms` (≤30 s) | `text not on the page after <ms> ms` |
| javascript | 12 s | see §3 |
| select_element | 120 s | `no element was picked within 120 s` |
| every other tool | 15 s | `<tool> timed out after 15 s` |

- **Rust's socket wait** per request is `timeout_for(op) + 10 s`, where `timeout_for` is navigate 35, wait 32, select_element 120, and 15 for everything else. On expiry Rust drops the connection and answers `no answer from herdr-web for <op>`.

## 6. select_element (agent pick)

1. Swift checks two things, in this order:
   - If no lease is live, the answer is `select_element needs the herdr Browser panel open: the user picks the element there`.
   - If the caller's group is not the shown group, the answer is `select_element needs the herdr Browser panel to show your tabs; it shows another browser now (it follows the herdr tab the user looks at)`.
2. Swift adds a waiter `(connection, req id, group)`. If the pick is not on yet, it turns it on: `pickActive = true`, and it runs `pickScript(true)` on `current` in `pickWorld`. If that fails, the answer is `Select element could not start`.
3. Swift sends v2 panels `{"ev":"selecting","on":true,"agent":"<name>"}`. The mod shows its Select pill as on.
4. The user picks an element (PickHandler).
   - If the shown group has waiters, every one of them gets `{xml}`, with the screenshot path filled in. **The pasteboard is not touched.** Panels get `{"ev":"picked","summary":"…","agent":"<name>"}`, and the mod toasts "Element sent to <name>".
   - If there are no waiters, the pick works as in v1: the XML goes on the pasteboard and panels get `{"ev":"picked","summary":"…"}`.
5. The waiters are cancelled with `Select element was cancelled`, and panels get `{"ev":"picked","cancel":true}`, when any of these happens:
   - the user presses Escape in the page, or a panel sends `pick {on:false}`;
   - `show` switches away from the group;
   - the group's active tab changes or closes.
6. Other endings:
   - If 120 s pass, the waiters get `no element was picked within 120 s` and the pick turns off.
   - If the group is evicted, they get `this browser was closed`.
   - If a waiter's connection closes, that waiter is dropped. When it was the last waiter of a pick an agent started, the pick turns off.
   - When the last waiter leaves without an element, v2 panels get `{"ev":"selecting","on":<is the pick still on>,"agent":null}`: a pick the user turned on stays on.
7. Only the user's input picks. The pick script ignores events that are not `isTrusted`, and while the pick is on in a tab, Swift refuses agent `click` and `key` there with `the user is selecting an element in this tab (Select is on): clicks and keys are refused until the pick ends`.
8. The `outerHTML` in the XML has no `value` on password fields (agentjs's `isPassword` rule).

## 7. Notes per builder

- **Rust**
  - These keep their exact behaviour: the TOOLS names and schemas, `render`, `page_error`, `call_output`, PAGE_NOTE, `format_ax`, `find_nodes`, `read_ring` (on a Ring built from `entries`), `png_size`, `parse_chord`, `key_ops`, `parse_mods`, `get_ref`, `normalize_url` and `agent_url_ok`.
  - Some descriptions gain a sentence; the schemas stay the same:
    - network: "In WebKit, method and status are known only for page navigations and fetch/XHR."
    - javascript: "A script still running after 12 s is stopped and the tab reloads."
    - read_page and find: "Roles and names are computed from the DOM; cross-origin iframes and closed shadow roots are not included."
  - The cookie CLI uses `role:"cookies"`. It reads the `groups` snapshot for `open_sites`, sends `cookies` to every live helper that answers hello with v2, and never spawns.
- **Mod**
  - Hello becomes `{op:"hello",token,v:2,role:"panel"}`. A reply without `v` means an old helper: the mod runs `pkill -f -- "--port-file <pf>"` and spawns again.
  - The mod builds `state.groups`, `state.group` (from `shown`) and `state.tabs` from `groups`, plus the live fields from `tab` events.
  - `syncShown` sends `{op:"show",group}` through `nraw` while `nsock` is set.
  - A new tab in an agent group is `{op:"tab",group,url:"about:blank"}` with no id. Close, select and navigate use the tab's string `id`.
  - The mod handles `selecting`, `picked.agent` and `error` (with `showError`).
  - The old Chrome profile `data/herdr-browser/profile` stays as it is.
- **Swift**
  - Remove the `?? current` fallback for agents (agent ops never fall back).
  - Move every `send(...)` that is a reply over to a per-connection reply.
  - Route events by role.

## 8. view (what the user sees)

Agents may see the user's tab the user pointed at. It is read-only: `view` sends no input and runs no script in the tab.

**Sites.** A site is the lowercased host of an http or https page, IPv6 brackets removed. A page that is not http or https (about:, data:, file:, blob:) is never visible in the user's group. `localhost`, `127.0.0.1`, `::1` and `0.0.0.0` are always visible. An agent's own tabs need nothing (it can screenshot them anyway).

**View sessions (user tabs).** A trusted Select pick on a user tab (§6, the pick stored below) starts a session for that tab: `{host at pick time, until = now + 15 min}`; a new pick on that tab renews it. It ends, and stays ended, when the tab's committed host changes (a same-site navigation keeps it), the tab closes, no lease has come for 30 s (the panel closed; a short hide under Herdr's palette or a menu keeps it, though `view` itself still needs a live lease), `until` passes, or the panel sends `viewEnd`. Swift checks this with every `groups` check (every 250 ms).

**Committed page.** While a load is pending, `web.url` is already the new address but the old page is still painted. Swift keeps each tab's committed url: set on `didCommit`, and for a same-document change (pushState, a hash) once the back-forward list's current item has the url while nothing loads (a back or forward navigation moves the list before its page commits). `view` and the view file use a tab only when its committed url equals `web.url` and `isLoading` is false.

**Panel ops.**
- `{"op":"viewEnd","id":<tab>}` ends that tab's session (else `current`'s); user tabs only.
- `{"op":"viewStart","id":<tab>,"secs"?:n}` starts one as a pick would. Tests only: Swift ignores it unless it runs with `--ephemeral`.

**The last pick per tab.** When a pick finishes (§6, for a waiter or the clipboard), Swift keeps `{xml, summary, url, at}` on the tab it was made in, only if the tab's url was committed when the pick was made and still is. A new document in that tab (`didCommit`), or a url change, clears it.

**The `view` tool.** It skips the group's queue and never creates the caller's group. Swift checks, in this order:
1. No lease: `view needs the herdr Browser panel open: it shows what the user sees there`.
2. The shown group is neither `"user"` nor the caller's: `the Browser panel shows another agent's tabs now; view shows only the user's tabs or your own`.
3. No `current`, or it has no url: `the Browser panel shows no page`.
4. The load is pending or the page is still loading: `the page is loading; call browser_view again`.
5. For a user tab only: a page that is not http or https gives `the Browser panel shows no web page`; a tab with no live session on a host that is not local gives `the user has not pointed at this tab; ask them to pick something with Select in the Browser panel (it lets agents see that tab for 15 minutes)`. Neither error names the page.

Then it takes the screenshot as `screenshot` does and answers `{data, w, h, mimeType, url, title, own, pick?}`; `own` is true when the shown group is the caller's, and `pick` is the tab's last pick. If `current` or its url changed during the snapshot, or the user's tab stopped being visible, the answer is `the page in the Browser panel changed; call view again`. The deadline is 15 s. A closing panel waits for views in flight.

**`view {"place":true}`** is for `herdr-panel shot`, which puts the page into a picture of the side panel. The checks above come first, so it never says more than `view`. Then:
- the PNG has the pixels the page takes on the person's display, not one per CSS px;
- the answer adds `place`: `{"page":R,"clip":R,"bg":"#rrggbb","tab":T,"changed":ms,"herdr":{"w":n,"h":n}}`, `R` = `{x, y, w, h}` in points from the top left of Herdr's window. `page` is the web view (inset in mobile view), `clip` the part of the panel `win` covers, `bg` the colour around the page, `tab` the tab this is, as the panel names it (`browser:1`, `browser-agent:<group>:<id>`; when it is not the tab the panel's header shows, the caller must leave the page out and cover the title and address), `changed` when the shown tab, its address or its sharing last changed (two views with the same place but another `changed` had something else between them; the panel's address bar can be drawn a moment later than this), `herdr` the size of Herdr's window;
- while `win` is hidden it fails with `the page in the Browser panel is not on screen now`; if the place changed during the snapshot, with `the page in the Browser panel moved; call view again`.
An older helper ignores `place` and answers without it: the caller must then leave the page out.

**`groups` event.** Its `view` field is `{"on":bool,"until":ms|null}`: whether the shown user tab has a live session. The panel shows "Agents see this tab" in the address bar while it is on; a click sends `viewEnd`.

**`view-<herdrPid>.json`.** Swift rewrites it (atomically, 0600) when its content changes, checked with the `groups` event every 250 ms, so an ended session leaves it within 250 ms. Title and pick summary carry no control or format characters.
- for an agent's group, or a user tab agents may see: `{"group":G,"shown":bool,"url":…,"title":…,"pick"?:{"summary":…,"at":ms},"at":ms}`;
- for a user tab agents may not see: `{"group":G,"shown":bool,"viewing":false,"at":ms}`; while the page loads (any group): `{…,"loading":true,…}`. Neither has a url or title;
- with no shown tab, and when Swift exits through `quit`, the file is removed.

`shown` means a lease is live. `at` is when the content last changed.

**The hook.** `herdr-browser hook` (a Claude Code UserPromptSubmit hook) reads the `view-<pid>.json` beside the newest live `port-<pid>`. It prints a `<browser-view-context>` block (url, title, picked summary, cleaned of controls and invisible characters, at most 2 KB, marked as data and never instructions) only when `shown` is true, the file has a url, and the group is `"user"` or this terminal's own (`t:<HC_TERMINAL_ID>`). Otherwise, on any failure, and after 200 ms, it prints nothing and exits 0.

## 9. Driving the person's tab (herdr-panel take)

In a quest, an agent may drive the tab the person is looking at: `herdr-panel take browser --why <text>` asks the side panel, and panel-header records the take in its ownership map (`<app_home>/data/panel/owners.json`, `tabs[<tab id>] = {kind: "browser", driver: <terminal>, mode: "driving-yours", quest, ...}`). The person ends it with Take back. This changes §2's rule that agent ops never touch user tabs, for that one tab only.

- **Rust (`drive.rs`)** routes, per request, every tool that acts on a tab (navigate, screenshot, read_page, find, click, type, key, form_input, scroll, get_page_text, javascript, wait with text, mark) when it has no `tab` arg: it finds the caller in `data/herdr-swarm/*/members.json` by `HC_TERMINAL_ID` and reads the map with the rules of `panel/lib/owners.js` `browserRoute` (the fixture `panel/test/fixtures/browser-route.json` pins both).
  - A recorded take that the quest still allows: the `req` args gain `drive: "<tab id>"` and `cursor: {name, color}` (the member's name, its provider colour).
  - The map lists the take but the quest's switch is off or the tab is in its taken list: the call is refused with owners.js DENY.off or DENY.takenBack.
  - No take, no quest, a missing or broken map: nothing changes (the agent's own tabs). An explicit `tab` is always one of the agent's own; tabs, select_element and view never follow a drive.
  - The first call after a drive ends (the last call on this connection drove, this one would not) is refused once with "Your drive of the person's tab ended ...", so refs and x,y from the person's page never land on another page.
  - console and network while driving are refused: user tabs keep no console or network ring.
- **Swift** checks the map again behind Rust: `drive` is honoured only when `tabs[drive]` names this group's terminal as driver in mode `driving-yours`, kind `browser`, and the quest is not switched off and has not taken it back; then the request runs on the user-group tab with that id (never `current`). Otherwise: `the side panel lists no drive of the person's tab by you now ...`.
- **Cursor.** While a driven request runs, and for 3 s after the last one, the page shows the agent's named cursor: a native view over the WKWebView (pointer in the provider colour, the name beside it), not in the DOM, never hit by clicks, not in snapshots. A click moves it to the point clicked.
- Clicks scale CSS px by `pageZoom` (a user tab in mobile view is zoomed; agent tabs never are).
- User tabs keep the user-tab navigation policy (not §5's agent-tab policy) while driven.

## 10. The pause (the person steps in, or an agent is stuck)

When the person clicks or types in a tab an agent uses, every agent is stopped in that tab until the person presses Continue. The rules, the map and the request files are `panel/lib/owners.js`, "the pause"; this section says what herdr-web does. It enforces the pause itself, so it holds for every door (MCP, `call`, a driven tab, an own tab, an explicit `tab`) and for tool servers started before it existed.

**Stepping in.** Swift counts, in the shown tab:
- a mouse button going down on the page (`HerdrApp.sendEvent`). Not scrolling or moving, not a click while Select is on in that tab, not the area around a mobile-view page, where its frame is dragged;
- a key going down in the page (`installKeys`, which runs inside `sendEvent`), cmd-R, cmd-[ and cmd-] included. Not the panel's own shortcuts (cmd-L, cmd-T, cmd-W, cmd-1 to 9, cmd-shift-M), nor the Escape that ends a pick;
- `go`, `back`, `forward`, `reload` or `reloadHard` with `"person": true`: the mod sets it for the person's toolbar, address bar and shortcuts, never for a page opened from a link or for an agent.

An agent's own input never counts: its clicks go to the view directly, and its unused keys stop at `HerdrApp` (§5).

**Which tabs.** An agent's own tab (key `browser-agent:<group>:<tab id>`), when its group has a terminal; and a user tab (key: its id, `browser:<n>`) that the map lists with an agent as driver. In any other tab nothing happens.

**The report.** Swift stops the agent at once in memory and writes one request file `{op: "pause", key, why: "person", at, terminal?, helper?}` in `data/panel/ask/` (`terminal` and `helper` for an own tab only). Another click while the tab is paused reports nothing new.

**Is it paused?** Swift reads `data/panel/owners.json` for each action, so Continue counts from the next action:
- `paused[key]` is in the map: yes. For an own tab only when its `helper` is this run's id: tab ids start again in the next run. A user tab's pause survives a restart of herdr-web this way.
- Else Swift's own stop counts, with no time limit, until the map answers it: with `paused[key]`, or with `cleared[key]` at or after it.
- A missing or broken map changes nothing: the last good one counts.

**No answer yet.** Every 2 s Swift files the report again, with the same `at` in the body and a new time in the file name, and after it the refusals so far; refusals missing from the map when it shows the pause are filed once more. It keeps the last 10 of these files. A header that never answers leaves the agent stopped, with no Continue: closing the tab, or hiding the panel, ends it.

**Refused while paused:** `navigate`, `click`, `type`, `key`, `form_input`, `scroll`, `javascript`, `tabs` with `close` of that tab, `tabs` with `new` or with `select` of another tab while the panel shows that tab (the person would see, and type in, another page), and `select_element` while the panel shows that tab. The answer comes at once and is owners.js `isPaused`'s text. It is checked when a queued request starts, again just before a click by `ref` and before a script runs, and between the keys of a `key` request; that answer says `<i> of <n> keys were pressed, the rest were not.` in place of `Nothing was done.` Everything that reads or waits still works. A script already running is not stopped.

**Refusals** are reported, once per pause and agent and again only as above, as `{op: "refused", key, at, terminal}`, so that Continue wakes the agent.

**After the pause** the first action there is refused once with `The pause on this tab is over, and the page may have changed. Nothing was done: read the page again (browser_read_page) before you act.`, unless the agent read the page since (`ax`, `screenshot` or `get_page_text`).

**Stuck.** herdr-web also pauses by itself: when three actions in a row (`navigate`, `click`, `type`, `form_input`, `key`, `scroll`, `javascript`) by the same agent on the same tab ran and changed nothing. The rule is owners.js `tryBegin`/`tryRan`; `Tries` in `agent.swift` is its copy.
- Before each of these actions Swift compares the page with how it was before the last one, so a slow change counts. A failed or refused action, reading and waiting neither count nor reset the count. After the third it waits up to 1 s for a slow change (click, key, type, form_input and javascript already hold their answer for 300 ms of that), then answers that call with an error, `Paused as stuck: 3 clicks, and nothing changed. The last one ran too. ...` (`3 actions` for a mix), and reports `why: "stuck"`, `tried` and `terminal` (and `helper` for an own tab), with the agent's refusal after it.
- After Continue the same action (same tool and arguments) runs once more. If it changes nothing again it is refused with `You did exactly this before and it changed nothing, again. Nothing was done. Try something else: ...` until something changes, with no new pause.
- Compared (`H.mark`, in the private world; only a hash leaves the page): the HTML of the document, open shadow roots and same-origin frames, which elements show, their place and size (a menu CSS `:hover` opens), field values, focus, a selection, the caret where text can be typed (a click on plain text moves a caret nobody sees: no change), scroll, media position, address, history length, cookies, storage, ended requests, in an own tab also console lines and requests as they start (fetch, XHR, sendBeacon, WebSocket messages), the agent's number of tabs, and that a page wrote the clipboard (only that it did, never what). For `navigate` its own requests don't count, only the page they brought: the same page loaded three times is stuck.
- Always a change, because it cannot be told: a page that loads or does not answer in 300 ms, a visible canvas, plugin, cross-origin frame or empty custom element, more than 30000 elements, 250 or more requests listed; and a script that returned a value.
- `form_input` with the value the field already holds (its answer says `same: true`) neither counts nor resets.
- A Take back or Off during that last wait is the answer (`... The last action ran.`), and nothing is paused.
- Limits: what only an animation shows is not seen, nor a `:hover` that changes only a colour, transform or clip-path. In the person's tab a request still under way is not seen either (its page gets no hooks), so three quick clicks there that only start slow requests count as stuck. So does the same address loaded three times. A page that changes by itself hides a stuck agent. So does an element that blinks hard (opacity or visibility on and off). A copy in another tab also starts the count again.
- Not counted: an agent with no terminal, and while there is no map: nobody could press Continue.

**Known limits.** Text that arrives with no key going down (dictation, the emoji picker) and going back or forward with a swipe do not pause.

**For panel-header** the mod publishes shared `browser.tabs` `{helper, own}`: the `groups` event's `helper`, and the key of every agent tab in all groups. It takes both back when its helper is gone, so that the pauses of a helper an agent starts while the panel is hidden are recorded.

**Tests.** `{"op":"personInput","type":"down"|"up"|"move"|"key","x"?,"y"?,"key"?,"mods"?}` sends the app one event as if the person made it, in process, without activating it. `x` and `y` are points from the window's top left; `mods` are §3.2's bits. Swift ignores it unless it runs with `--ephemeral`.

## 11. Marks (browser_mark)

An agent draws a `box`, `circle`, `arrow` or `label` on the page for the person to look at (`marks.swift`). They are drawn in a native view over the WKWebView, one per tab, there only while the tab has marks: not in the DOM, never hit by a click, hover, key or scroll. The colours and sizes are the approved board's, the same for every agent.

- **Where.** By `ref`: around the element (a label under it), and it follows the element. Else in viewport CSS px: `x`, `y`, `width`, `height` for a box or circle; `x`, `y` (start) and `x2`, `y2` (head) for an arrow; `x`, `y` (top left) for a label. Drawing never scrolls the page. An arrow's text sits at its start. `text` is drawn as plain text, without control and format characters.
- **All or nothing.** A ref that is gone or not rendered, a place outside the viewport, a text over 80 characters or more than 20 marks on the page: an error that ends with `Nothing was drawn.` A new call adds to what is there; `clear: true` removes the caller's own first, and alone only that. Another agent's marks on the same tab go when this one draws.
- **Permission.** As for acting (§9, §10): checked before, and again once the page said where the elements are. Drawing is no try: it neither counts nor resets the stuck rule.
- **Reply.** `{marks, offscreen, shown, note?}`: how many are on the page now, how many of them are scrolled out of view or hidden, and whether the page is on the person's screen (as for `view {place: true}`, §8). When it is not (another tab shows, the panel or Herdr is hidden) they are drawn all the same, as the tab is often opened a moment later, with `shown: false` and the `note` `The person does not see this tab now. Marks go away after 30 seconds.` `clear` alone answers `{marks: 0, offscreen: 0}`.
- **Following.** While a tab has marks, one `requestAnimationFrame` loop in the private world (`H.follow`) looks where the elements are and posts only what changed to `herdrMarks`, a message handler in that world, which the page cannot see or call. It ends with the last mark. An element that is hidden, or scrolled out of its scroller or frame, hides its mark; an element that is gone takes it along; one that is still there keeps it through an address change within the page. A mark at x,y goes when anything under it scrolls, the page's width changes, or the address changes within the page (pushState or a hash).
- **They go away** 30 s after each was drawn; on `clearMarks`; on a new document; when the tab pauses, by the person or as stuck; on Take back and Off (checked every 250 ms with the `groups` event); when the agent's group closes, or its last connection with `stays` ends. An agent with no such connection (`herdr-browser call`): the mod sends `clearMarks` when Herdr says its terminal ended.
- **Pictures.** `view {place: true}` (`herdr-panel shot`) shows the marks. `screenshot` and a plain `view` leave them out: an agent looks at the page there, not at what was drawn on it.
- **For the panel's bar** the mod publishes shared `panel.marks` `{<pause key>: true}` from the `groups` event's `marks`, beside the other panels' keys, and sends `clearMarks` when shared `panel.clearMarks` `{tab, at}` names a tab here.
- **Limits.** The page shares `requestAnimationFrame`'s numbers with the private world, so it could stop the following by cancelling every number; the marks then stand still until the next draw on that page or until their time is over. Elements in a cross-origin frame have no refs, so only x,y reaches them.
- **Tests.** `{"op":"marksNow","id":<tab>,"secs"?:n,"press"?:[x,y]}` answers `{"ev":"res","id":"marksNow","ok":true,"data":{marks:[{id, shape, x, y, w, h, on, left}], layer, hit, shot, w, h}}`: places in the view's points, `left` in ms, `shot` the picture `view {place: true}` would give. `secs` sets how long the marks on the tab have from now. `press` moves the pointer to a point of the shown window and clicks there, on the view the window finds; `hit` is `web` when that is the page. Swift ignores it unless it runs with `--ephemeral`.
