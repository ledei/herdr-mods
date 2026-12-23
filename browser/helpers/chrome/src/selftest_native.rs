//! `herdr-browser --selftest-native <herdr-web>`: herdr-web end to end through the MCP door.
//! Starts its own herdr-web (a temp home, a `sleep 600` as the fake Herdr pid, `--ephemeral`) and
//! a local page server, drives all 18 tools for two agent terminals through `Mcp::handle`, and
//! prints ALL PASS. It kills everything it started, and puts the pasteboard back if it changed
//! (it never prints pasteboard contents, only whether changeCount stayed the same).

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitCode, Stdio};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::agent::{png_size, PAGE_NOTE};
use crate::mcp::{Conn, Mcp, TOOLS};

const PAGE: &str = r#"<!doctype html><html><head><meta charset="utf-8"><title>Selftest</title></head>
<body style="margin:0;font:16px sans-serif">
<h1>Selftest page</h1>
<input id=name aria-label="Name">
<input id=pw type=password aria-label="Password" value="hunter2-secret">
<input id=plain aria-label="Plain" value="plain-visible">
<button id=btn style="width:120px;height:40px">Press me</button>
<select id=sel aria-label="Color"><option value=r>Red</option><option value=g>Green</option></select>
<label><input type=checkbox id=cb> Agree</label>
<p id=api>api-pending</p>
<div style="height:3000px"></div>
<button id=bottom>Bottom button</button>
<script>
window.clicks = 0; window.dbl = 0; window.ctx = 0; window.mid = 0; window.trusted = []; window.keys = [];
const b = document.getElementById('btn');
b.addEventListener('click', e => { clicks++; trusted.push('click:' + e.isTrusted) });
b.addEventListener('dblclick', () => dbl++);
b.addEventListener('auxclick', e => { if (e.button === 1) mid++ });
b.addEventListener('contextmenu', e => { ctx++; trusted.push('ctx:' + e.isTrusted) });
document.getElementById('name').addEventListener('input', e => trusted.push('input:' + e.isTrusted));
document.addEventListener('keydown', e => keys.push(e.key + ':' + e.isTrusted));
console.log('selftest-console-' + location.search.slice(1));
fetch('/api').then(r => r.json()).then(j => { document.getElementById('api').textContent = 'api-done ' + j.n });
</script></body></html>"#;

const PAGE_TWO: &str = r#"<!doctype html><html><head><meta charset="utf-8"><title>Two</title></head><body><p>Second page</p></body></html>"#;

const PAGE_CSP: &str = r#"<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><title>Csp</title></head><body><p>No scripts here</p></body></html>"#;

/// For the marks: a button to mark, one at the right edge, one far below, one in a scroller, one in a frame.
const PAGE_MARKS: &str = r#"<!doctype html><html><head><meta charset="utf-8"><title>Marks</title><style>body{margin:0;height:3000px;background:#fff;font:16px sans-serif}button,div,iframe{position:absolute;box-sizing:border-box}#in *{position:static}</style></head><body>
<button id=target style="left:200px;top:150px;width:120px;height:40px">Target</button>
<button id=edge style="right:60px;top:500px;width:100px;height:40px">Edge</button>
<button id=far style="left:200px;top:2000px;width:100px;height:40px">Far</button>
<div id=in style="left:600px;top:100px;width:200px;height:120px;overflow:auto"><p style="height:60px;margin:0">in</p><button id=row style="width:100px;height:20px">Row</button><p style="height:900px">end</p></div>
<iframe id=fr style="left:600px;top:300px;width:300px;height:200px;border:0" srcdoc="<body style='margin:0;height:900px'><button id=inner style='position:absolute;left:20px;top:80px;width:90px;height:30px'>Inner</button>"></iframe>
<script>window.seen = []; addEventListener('click', (e) => seen.push('click:' + e.target.id + ':' + e.isTrusted));</script></body></html>"#;

// ---------------------------------------------------------------- pasteboard (objc runtime)

/// A pasteboard's items, held in memory (retained) and put back on drop if the pasteboard
/// changed. AppKit is loaded at run time, so the `mcp` and `call` doors never load it.
mod pasteboard {
    use std::ffi::{c_char, c_void, CStr};

    pub type Id = *mut c_void;

    #[link(name = "objc")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> Id;
        fn sel_registerName(name: *const c_char) -> Id;
        fn objc_msgSend();
        fn objc_autoreleasePoolPush() -> *mut c_void;
        fn objc_autoreleasePoolPop(p: *mut c_void);
    }

    unsafe fn cls(n: &CStr) -> Id {
        objc_getClass(n.as_ptr())
    }
    unsafe fn id0(o: Id, s: &CStr) -> Id {
        let f: unsafe extern "C" fn(Id, Id) -> Id = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(o, sel_registerName(s.as_ptr()))
    }
    unsafe fn int0(o: Id, s: &CStr) -> isize {
        let f: unsafe extern "C" fn(Id, Id) -> isize = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(o, sel_registerName(s.as_ptr()))
    }
    unsafe fn id1(o: Id, s: &CStr, a: Id) -> Id {
        let f: unsafe extern "C" fn(Id, Id, Id) -> Id = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(o, sel_registerName(s.as_ptr()), a)
    }
    unsafe fn at(o: Id, i: usize) -> Id {
        let f: unsafe extern "C" fn(Id, Id, usize) -> Id = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(o, sel_registerName(c"objectAtIndex:".as_ptr()), i)
    }
    unsafe fn set_data(item: Id, data: Id, ty: Id) {
        let f: unsafe extern "C" fn(Id, Id, Id, Id) -> i8 = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(item, sel_registerName(c"setData:forType:".as_ptr()), data, ty);
    }
    unsafe fn array(a: Id) -> Vec<Id> {
        if a.is_null() {
            return Vec::new();
        }
        (0..int0(a, c"count") as usize).map(|i| at(a, i)).collect()
    }

    fn appkit() -> Result<(), String> {
        let h = unsafe { libc::dlopen(c"/System/Library/Frameworks/AppKit.framework/AppKit".as_ptr(), libc::RTLD_LAZY) };
        if h.is_null() || unsafe { cls(c"NSPasteboard") }.is_null() {
            return Err("AppKit's NSPasteboard is not available".into());
        }
        Ok(())
    }

    /// NSPasteboard.general.
    pub fn general() -> Result<Id, String> {
        appkit()?;
        let pb = unsafe { id0(cls(c"NSPasteboard"), c"generalPasteboard") };
        if pb.is_null() {
            return Err("no general pasteboard".into());
        }
        Ok(pb)
    }

    pub struct Saved {
        pb: Id,
        items: Vec<Vec<(Id, Id)>>,
        count: isize,
    }

    impl Saved {
        pub fn save(pb: Id) -> Saved {
            unsafe {
                let pool = objc_autoreleasePoolPush();
                let count = int0(pb, c"changeCount");
                let items = array(id0(pb, c"pasteboardItems"))
                    .into_iter()
                    .map(|it| {
                        array(id0(it, c"types"))
                            .into_iter()
                            .filter_map(|t| {
                                let d = id1(it, c"dataForType:", t);
                                (!d.is_null()).then(|| (id0(t, c"retain"), id0(d, c"retain")))
                            })
                            .collect()
                    })
                    .collect();
                objc_autoreleasePoolPop(pool);
                Saved { pb, items, count }
            }
        }

        pub fn changed(&self) -> bool {
            unsafe { int0(self.pb, c"changeCount") != self.count }
        }
    }

    impl Drop for Saved {
        /// Put the saved items back, only when the pasteboard changed.
        fn drop(&mut self) {
            if !self.changed() {
                return;
            }
            unsafe {
                let pool = objc_autoreleasePoolPush();
                int0(self.pb, c"clearContents");
                let arr = id0(cls(c"NSMutableArray"), c"array");
                for kept in &self.items {
                    let it = id0(id0(cls(c"NSPasteboardItem"), c"alloc"), c"init");
                    for (t, d) in kept {
                        set_data(it, *d, *t);
                    }
                    id1(arr, c"addObject:", it);
                    id0(it, c"release");
                }
                id1(self.pb, c"writeObjects:", arr);
                objc_autoreleasePoolPop(pool);
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        /// On a private pasteboard, never the general one.
        #[test]
        fn saved_items_come_back_after_a_change() {
            appkit().unwrap();
            unsafe {
                let pb = id0(cls(c"NSPasteboard"), c"pasteboardWithUniqueName");
                assert!(!pb.is_null());
                let ty = id1(cls(c"NSString"), c"stringWithUTF8String:", c"org.herdr.selftest.private".as_ptr() as Id);
                let mk: unsafe extern "C" fn(Id, Id, *const u8, usize) -> Id = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                let data = mk(cls(c"NSData"), sel_registerName(c"dataWithBytes:length:".as_ptr()), b"kept".as_ptr(), 4);
                int0(pb, c"clearContents");
                let it = id0(id0(cls(c"NSPasteboardItem"), c"alloc"), c"init");
                set_data(it, data, ty);
                let arr = id0(cls(c"NSMutableArray"), c"array");
                id1(arr, c"addObject:", it);
                id1(pb, c"writeObjects:", arr);

                let saved = Saved::save(pb);
                assert!(!saved.changed());
                int0(pb, c"clearContents");
                assert!(saved.changed());
                assert!(id1(pb, c"dataForType:", ty).is_null());
                drop(saved);
                let back = id1(pb, c"dataForType:", ty);
                let eq: unsafe extern "C" fn(Id, Id, Id) -> i8 = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                let same = !back.is_null() && eq(back, sel_registerName(c"isEqualToData:".as_ptr()), data) != 0;
                id0(pb, c"releaseGlobally");
                assert!(same);
            }
        }
    }
}

// ---------------------------------------------------------------- what the selftest started

/// herdr-web and the fake Herdr pid: killed and reaped on drop, whatever happened.
struct Started {
    kids: Vec<Child>,
}

impl Drop for Started {
    fn drop(&mut self) {
        for k in self.kids.iter_mut().rev() {
            let _ = k.kill();
            let _ = k.wait();
        }
    }
}

struct Checks {
    run: usize,
    failed: Vec<String>,
}

impl Checks {
    fn check(&mut self, name: &str, ok: bool, detail: impl std::fmt::Display) {
        self.run += 1;
        if ok {
            println!("ok    {name}");
        } else {
            let d = detail.to_string();
            let d: String = d.chars().take(400).collect();
            println!("FAIL  {name}: {d}");
            self.failed.push(name.to_string());
        }
    }
}

/// One agent terminal: its MCP handler and the tools it called.
struct Agent {
    m: Mcp,
    tag: &'static str,
    called: HashSet<String>,
    rpc: u64,
}

/// A tool result: (ok, text of every text part, the raw result).
struct Res {
    ok: bool,
    text: String,
    raw: Value,
}

impl Res {
    /// The JSON after the page-content marker line.
    fn json(&self) -> Value {
        let body = self.text.strip_prefix(PAGE_NOTE).unwrap_or(&self.text).trim_start();
        serde_json::from_str(body).unwrap_or_else(|_| json!(self.text))
    }
}

impl Agent {
    async fn new(home: &Path, tag: &'static str) -> Agent {
        let mut conn = Conn::new(home.to_path_buf(), "selftest");
        // Never the real Herdr: no spawn, and the terminal is set here, not from the env.
        (conn.spawn, conn.terminal) = (None, Some(format!("selftest-{tag}")));
        let mut a = Agent { m: Mcp { conn }, tag, called: HashSet::new(), rpc: 0 };
        a.rpc("initialize", json!({"protocolVersion": "2025-06-18", "clientInfo": {"name": format!("selftest-{tag}")}})).await;
        a
    }

    async fn rpc(&mut self, method: &str, params: Value) -> Value {
        self.rpc += 1;
        self.m.handle(&json!({"jsonrpc": "2.0", "id": self.rpc, "method": method, "params": params})).await.unwrap_or_default()
    }

    async fn tool(&mut self, name: &str, args: Value) -> Res {
        self.called.insert(name.to_string());
        let r = self.rpc("tools/call", json!({"name": name, "arguments": args})).await;
        let raw = r["result"].clone();
        let text = raw["content"].as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n");
        Res { ok: raw["isError"] != true && r.get("error").is_none(), text, raw }
    }

    async fn js(&mut self, code: &str) -> Value {
        let r = self.tool("browser_javascript", json!({"code": code})).await;
        if r.ok {
            r.json()
        } else {
            json!(format!("ERR {}", r.text))
        }
    }

    /// Re-run `code` until it returns `want` (3 s); the last value.
    async fn js_until(&mut self, code: &str, want: &Value) -> Value {
        let end = Instant::now() + Duration::from_secs(3);
        loop {
            let v = self.js(code).await;
            if &v == want || Instant::now() > end {
                return v;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    async fn tab_ids(&mut self) -> Vec<i64> {
        let r = self.tool("browser_tabs", json!({})).await;
        r.json().as_array().into_iter().flatten().filter_map(|t| t["id"].as_i64()).collect()
    }
}

/// The ref (`e12`) on the first line of a read_page text that contains `needle`.
fn ref_of(text: &str, needle: &str) -> Option<String> {
    let line = text.lines().find(|l| l.contains(needle))?;
    let rest = &line[line.find("[ref=")? + 5..];
    Some(rest[..rest.find(']')?].to_string())
}

// ---------------------------------------------------------------- page server

async fn serve_pages(l: tokio::net::TcpListener) {
    loop {
        let Ok((mut s, _)) = l.accept().await else { return };
        tokio::spawn(async move {
            let mut buf = Vec::new();
            let mut chunk = [0u8; 2048];
            while !buf.windows(4).any(|w| w == b"\r\n\r\n") && buf.len() < 65536 {
                match s.read(&mut chunk).await {
                    Ok(0) | Err(_) => return,
                    Ok(n) => buf.extend_from_slice(&chunk[..n]),
                }
            }
            let head = String::from_utf8_lossy(&buf);
            let path = head.split_whitespace().nth(1).unwrap_or("/");
            let (status, kind, body) = match path.split('?').next().unwrap_or("/") {
                "/" => ("200 OK", "text/html; charset=utf-8", PAGE.to_string()),
                "/two" => ("200 OK", "text/html; charset=utf-8", PAGE_TWO.to_string()),
                "/marks" => ("200 OK", "text/html; charset=utf-8", PAGE_MARKS.to_string()),
                "/slow" => {
                    tokio::time::sleep(Duration::from_secs(3)).await; // a load that stays pending
                    ("200 OK", "text/html; charset=utf-8", "<title>Slow</title>slow".to_string())
                }
                "/csp" => ("200 OK", "text/html; charset=utf-8", PAGE_CSP.to_string()),
                "/api" => ("200 OK", "application/json", "{\"n\":7}".to_string()),
                _ => ("404 Not Found", "text/plain", "no".to_string()),
            };
            let resp = format!("HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}", body.len());
            let _ = s.write_all(resp.as_bytes()).await;
            let _ = s.shutdown().await;
        });
    }
}

// ---------------------------------------------------------------- the run

pub async fn run(web: PathBuf) -> ExitCode {
    if !web.is_file() {
        eprintln!("--selftest-native: no herdr-web at {}", web.display());
        return ExitCode::from(2);
    }
    let pb = match pasteboard::general() {
        Ok(pb) => pb,
        Err(e) => {
            eprintln!("--selftest-native: {e}");
            return ExitCode::FAILURE;
        }
    };
    let saved = pasteboard::Saved::save(pb);
    let home = std::env::temp_dir().join(format!("herdr-selftest-native-{}", std::process::id()));
    let mut c = Checks { run: 0, failed: Vec::new() };
    let res = {
        let mut started = Started { kids: Vec::new() };
        let r = body(&web, &home, &mut started, &mut c).await;
        drop(started);
        r
    };
    if let Err(e) = res {
        c.check("setup", false, e);
    }
    let changed = saved.changed();
    drop(saved); // puts the saved items back if it changed
    c.check("pasteboard changeCount unchanged by the run", !changed, "it changed; the saved items were put back");
    if c.failed.is_empty() {
        let _ = std::fs::remove_dir_all(&home);
        println!("ALL PASS ({} checks)", c.run);
        ExitCode::SUCCESS
    } else {
        println!("{} of {} checks FAILED: {}", c.failed.len(), c.run, c.failed.join(", "));
        println!("herdr-web log: {}", home.join("data/herdr-web/helper.log").display());
        ExitCode::from(1)
    }
}

async fn body(web: &Path, home: &Path, started: &mut Started, c: &mut Checks) -> Result<(), String> {
    use std::os::unix::fs::DirBuilderExt;
    let dir = crate::native::dir(home);
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&dir).map_err(|e| format!("temp home: {e}"))?;

    let fake = Command::new("/bin/sleep").arg("600").stdin(Stdio::null()).spawn().map_err(|e| format!("sleep: {e}"))?;
    let pid = fake.id();
    started.kids.push(fake);
    let port_file = dir.join(format!("port-{pid}"));
    let log = std::fs::File::create(dir.join("helper.log")).map_err(|e| format!("log: {e}"))?;
    let err = log.try_clone().map_err(|e| format!("log: {e}"))?;
    let child = Command::new(web)
        .arg("--herdr-pid")
        .arg(pid.to_string())
        .arg("--port-file")
        .arg(&port_file)
        .arg("--ephemeral")
        .stdin(Stdio::null())
        .stdout(log)
        .stderr(err)
        .spawn()
        .map_err(|e| format!("start herdr-web: {e}"))?;
    started.kids.push(child);
    let end = Instant::now() + Duration::from_secs(10);
    while !port_file.is_file() {
        if Instant::now() > end {
            return Err("herdr-web wrote no port file in 10 s".into());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.map_err(|e| format!("page server: {e}"))?;
    let base = format!("http://127.0.0.1:{}", l.local_addr().map_err(|e| e.to_string())?.port());
    let server = tokio::spawn(serve_pages(l));

    let mut a = Agent::new(home, "a").await;
    let mut b = Agent::new(home, "b").await;
    drive(&mut a, &base, c).await;
    drive(&mut b, &base, c).await;
    isolation(&mut a, &mut b, c).await;
    cookie_jar(&mut a, &mut b, &base, c).await;
    urls(&mut a, &base, c).await;
    js_once(&mut a, &base, c).await;
    tab_limit(&mut a, c).await;
    select_shown(home, &mut a, &mut b, c).await;
    view_checks(home, pid, &base, &mut a, &mut b, c).await;
    person_drive(home, &base, &mut a, c).await;
    pause_checks(home, &base, &mut a, &mut b, c).await;
    stuck_checks(home, &base, &mut a, &mut b, c).await;
    mark_checks(home, &base, &mut a, &mut b, c).await;

    let all: HashSet<String> = TOOLS.iter().map(|t| t.name.to_string()).collect();
    for ag in [&a, &b] {
        let missing: Vec<&String> = all.difference(&ag.called).collect();
        c.check(&format!("[{}] all 18 tools were called", ag.tag), all.len() == 18 && missing.is_empty(), format!("missing {missing:?}"));
    }

    // quit: herdr-web removes its port file and exits.
    match crate::native::find(home, &json!({"op": "hello", "v": 2, "role": "panel"}), None).await {
        Ok(mut p) => {
            let _ = p.send(&json!({"op": "quit"})).await;
            let web = started.kids.last_mut().expect("herdr-web was started");
            let end = Instant::now() + Duration::from_secs(5);
            let mut exited = false;
            while Instant::now() < end {
                if let Ok(Some(_)) = web.try_wait() {
                    exited = true;
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            c.check("quit: herdr-web exits and removes its port file", exited && !port_file.exists(), format!("exited {exited}, port file left {}", port_file.exists()));
            let view = dir.join(format!("view-{pid}.json"));
            c.check("quit: the view file is removed", !view.exists(), view.display());
        }
        Err(e) => c.check("quit: panel connects", false, e),
    }
    server.abort();
    Ok(())
}

/// Every tool on the test page, for one agent terminal.
async fn drive(a: &mut Agent, base: &str, c: &mut Checks) {
    let t = a.tag;
    let ck = |c: &mut Checks, name: &str, ok: bool, d: &dyn std::fmt::Display| c.check(&format!("[{t}] {name}"), ok, d);

    let ids = a.tab_ids().await;
    ck(c, "tabs: a new group has one tab", ids.len() == 1, &format!("{ids:?}"));
    let url = format!("{base}/?{t}");
    let r = a.tool("browser_navigate", json!({"url": url})).await;
    let v = r.json();
    ck(c, "navigate: loads the page", r.ok && v["title"] == "Selftest" && v["url"] == url.as_str(), &r.text);
    let r = a.tool("browser_wait", json!({"text": "api-done"})).await;
    ck(c, "wait text: found", r.ok && r.json()["found"] == true, &r.text);
    let r = a.tool("browser_wait", json!({"ms": 50})).await;
    ck(c, "wait ms", r.ok && r.json()["waited_ms"] == 50, &r.text);
    let r = a.tool("browser_wait", json!({"text": "never-on-the-page", "timeout_ms": 400})).await;
    ck(c, "wait text: times out", !r.ok && r.text.contains("text not on the page after 400 ms"), &r.text);

    let r = a.tool("browser_get_page_text", json!({})).await;
    ck(c, "get_page_text", r.ok && r.text.starts_with(PAGE_NOTE) && r.text.contains("Title: Selftest") && r.text.contains("Selftest page") && r.text.contains("api-done 7"), &r.text);

    // javascript
    let v = a.js(&format!("(window.tag = '{t}', 1 + 2)")).await;
    ck(c, "javascript: expression", v == json!(3), &v);
    let v = a.js("Promise.resolve({x: [1, 'y']})").await;
    ck(c, "javascript: promise awaited", v == json!({"x": [1, "y"]}), &v);
    let v = a.js("undefined").await;
    ck(c, "javascript: undefined is null", v == Value::Null, &v);
    let r = a.tool("browser_javascript", json!({"code": "(() => { throw new Error('boom') })()"})).await;
    ck(c, "javascript: exception", !r.ok && r.text.starts_with(PAGE_NOTE) && r.text.contains("boom"), &r.text);
    let v = a.js("var q = 5; q * 2").await;
    ck(c, "javascript: statements", v == json!(10), &v);

    // read_page, refs, passwords
    let r = a.tool("browser_read_page", json!({})).await;
    let text = r.text.clone();
    ck(c, "read_page: tree", r.ok && text.starts_with(PAGE_NOTE) && text.contains("button \"Press me\"") && text.contains("heading \"Selftest page\""), &text);
    ck(c, "read_page: a plain value is shown", text.contains("value=\"plain-visible\""), &text);
    ck(c, "read_page: the password is hidden", !text.contains("hunter2") && text.contains("value=<hidden>"), &text);
    let btn = ref_of(&text, "button \"Press me\"").unwrap_or_default();
    let name = ref_of(&text, "textbox \"Name\"").unwrap_or_default();
    let pw = ref_of(&text, "\"Password\"").unwrap_or_default();
    let sel = ref_of(&text, "\"Color\"").unwrap_or_default();
    let cb = ref_of(&text, "checkbox").unwrap_or_default();
    let bottom = ref_of(&text, "button \"Bottom button\"").unwrap_or_default();
    ck(c, "read_page: refs", [&btn, &name, &pw, &sel, &cb, &bottom].iter().all(|r| r.starts_with('e')), &text);
    let r2 = a.tool("browser_read_page", json!({"filter": "interactive"})).await;
    ck(c, "read_page: refs are stable", ref_of(&r2.text, "button \"Press me\"").as_ref() == Some(&btn), &r2.text);
    ck(c, "read_page: interactive drops text", r2.ok && !r2.text.contains("api-done"), &r2.text);
    let r3 = a.tool("browser_read_page", json!({"ref": btn})).await;
    ck(c, "read_page: subtree", r3.ok && r3.text.contains("Press me") && !r3.text.contains("Selftest page"), &r3.text);

    let r = a.tool("browser_find", json!({"query": "press"})).await;
    let hits = r.json();
    let h = &hits[0];
    ck(c, "find: ref, role and box", r.ok && h["ref"] == btn.as_str() && h["role"] == "button" && h["box"]["w"].as_f64().unwrap_or(0.0) > 100.0, &r.text);
    let r = a.tool("browser_find", json!({"query": "password"})).await;
    ck(c, "find: the password is hidden", r.ok && r.text.contains(pw.as_str()) && !r.text.contains("hunter2"), &r.text);

    // trusted clicks
    let r = a.tool("browser_click", json!({"ref": btn})).await;
    ck(c, "click ref", r.ok && r.json()["x"].is_number(), &r.text);
    let (bx, by) = (h["box"]["x"].as_f64().unwrap_or(0.0) + 10.0, h["box"]["y"].as_f64().unwrap_or(0.0) + 10.0);
    let r = a.tool("browser_click", json!({"x": bx, "y": by})).await;
    ck(c, "click x,y", r.ok, &r.text);
    let r = a.tool("browser_click", json!({"ref": btn, "clicks": 2})).await;
    ck(c, "click double", r.ok, &r.text);
    let r = a.tool("browser_click", json!({"ref": btn, "button": "right"})).await;
    ck(c, "click right", r.ok, &r.text);
    let r = a.tool("browser_click", json!({"ref": btn, "button": "middle"})).await;
    ck(c, "click middle", r.ok, &r.text);
    let v = a.js_until("[clicks, dbl, ctx, mid, trusted.filter(x => x.startsWith('click') || x.startsWith('ctx')).every(x => x.endsWith(':true'))]", &json!([4, 1, 1, 1, true])).await;
    ck(c, "clicks reach the page as trusted events (4 clicks, 1 dblclick, 1 contextmenu, 1 middle)", v == json!([4, 1, 1, 1, true]), &v);

    // type
    let r = a.tool("browser_type", json!({"ref": name, "text": "hello"})).await;
    ck(c, "type: result does not echo", r.ok && r.json()["typed_chars"] == 5 && !r.text.contains("hello"), &r.text);
    let v = a.js("[document.getElementById('name').value, trusted.includes('input:true'), document.activeElement.id]").await;
    ck(c, "type: trusted input in the field", v == json!(["hello", true, "name"]), &v);
    let r = a.tool("browser_type", json!({"ref": name, "text": "world", "clear": true})).await;
    let v = a.js("document.getElementById('name').value").await;
    ck(c, "type: clear", r.ok && v == json!("world"), &v);
    let r = a.tool("browser_type", json!({"ref": pw, "text": "typed-secret", "clear": true})).await;
    let v = a.js("document.getElementById('pw').value").await;
    let rp = a.tool("browser_read_page", json!({})).await;
    ck(c, "type: into the password, still hidden", r.ok && v == json!("typed-secret") && !rp.text.contains("typed-secret"), &format!("{v} {}", rp.text));

    // key
    a.tool("browser_click", json!({"ref": name})).await;
    let r = a.tool("browser_key", json!({"keys": "cmd+a Backspace"})).await;
    let v = a.js("document.getElementById('name').value").await;
    ck(c, "key: cmd+a Backspace empties the field", r.ok && r.json()["pressed"] == 2 && v == json!(""), &format!("{} {v}", r.text));
    let r = a.tool("browser_key", json!({"keys": "h i shift+a Enter"})).await;
    let v = a.js("[document.getElementById('name').value, keys.includes('Enter:true'), keys.every(k => k.endsWith(':true'))]").await;
    ck(c, "key: letters and Enter reach the page as trusted keys", r.ok && v == json!(["hiA", true, true]), &format!("{} {v}", r.text));
    let r = a.tool("browser_key", json!({"keys": "Tab"})).await;
    let v = a.js("document.activeElement.id").await;
    ck(c, "key: Tab moves focus", r.ok && v == json!("pw"), &v);
    let r = a.tool("browser_key", json!({"keys": "cmd+v"})).await;
    ck(c, "key: paste is refused", !r.ok && r.text.contains("paste, copy or cut"), &r.text);

    // form_input
    let r = a.tool("browser_form_input", json!({"ref": sel, "value": "Green"})).await;
    let r2 = a.tool("browser_form_input", json!({"ref": cb, "value": true})).await;
    let r3 = a.tool("browser_form_input", json!({"ref": name, "value": "direct"})).await;
    let v = a.js("[document.getElementById('sel').value, document.getElementById('cb').checked, document.getElementById('name').value]").await;
    ck(c, "form_input: select, checkbox, text", r.ok && r2.ok && r3.ok && v == json!(["g", true, "direct"]), &format!("{} | {} | {} | {v}", r.text, r2.text, r3.text));

    // scroll
    let r = a.tool("browser_scroll", json!({"dy": 400})).await;
    let y1 = a.js_until("scrollY > 0", &json!(true)).await;
    ck(c, "scroll: wheel", r.ok && y1 == json!(true), &format!("{} {y1}", r.text));
    let r = a.tool("browser_scroll", json!({"ref": bottom})).await;
    ck(c, "scroll: ref into view", r.ok && r.json()["scrollY"].as_f64().unwrap_or(0.0) > 2000.0, &r.text);

    // screenshot
    let r = a.tool("browser_screenshot", json!({})).await;
    let png = {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD.decode(r.raw["content"][0]["data"].as_str().unwrap_or("")).unwrap_or_default()
    };
    let size = png_size(&png);
    let vp = a.js("[innerWidth, innerHeight]").await;
    let want = format!("Screenshot {}x{} px", vp[0], vp[1]);
    ck(c, "screenshot: PNG size is the viewport in CSS px", r.ok && size.map(|(w, h)| json!([w, h])) == Some(vp.clone()) && r.text.contains(&want), &format!("{size:?} {vp} {}", r.text));

    // console
    a.js(&format!("console.error('err-{t}'), 1")).await;
    let r = a.tool("browser_console", json!({"pattern": "selftest-console-"})).await;
    let e = r.json();
    ck(c, "console: page log", r.ok && e.to_string().contains(&format!("selftest-console-{t}")) && e[0]["level"] == "log", &r.text);
    let r = a.tool("browser_console", json!({"pattern": format!("err-{t}")})).await;
    ck(c, "console: error level", r.ok && r.json()[0]["level"] == "error", &r.text);
    // network
    let r = a.tool("browser_network", json!({"pattern": "/api"})).await;
    let n = r.json();
    ck(c, "network: fetch with method and status", r.ok && n[0]["method"] == "GET" && n[0]["status"] == 200 && n[0]["type"] == "fetch", &r.text);

    // view: no panel holds the lease
    let r = a.tool("browser_view", json!({})).await;
    ck(c, "view: needs the panel open", !r.ok && r.text.contains("view needs the herdr Browser panel open"), &r.text);

    // select_element: no panel holds the lease
    let r = a.tool("browser_select_element", json!({})).await;
    ck(c, "select_element: needs the panel open", !r.ok && r.text.contains("needs the herdr Browser panel open"), &r.text);

    // a new document: earlier refs are gone; back works
    let r = a.tool("browser_navigate", json!({"url": format!("{base}/two")})).await;
    ck(c, "navigate: second page", r.ok && r.json()["title"] == "Two", &r.text);
    let r = a.tool("browser_click", json!({"ref": btn})).await;
    ck(c, "refs from an earlier document are gone", !r.ok && r.text.contains("is gone"), &r.text);
    let r = a.tool("browser_navigate", json!({"action": "back"})).await;
    ck(c, "navigate: back", r.ok && r.json()["url"] == url.as_str(), &r.text);
    let r = a.tool("browser_console", json!({"clear": true})).await;
    let r2 = a.tool("browser_console", json!({"pattern": format!("err-{t}")})).await;
    ck(c, "console: clear", r.ok && r2.ok && !r2.text.contains(&format!("err-{t}")), &r2.text);
}

/// Each terminal sees only its own tabs, pages and console.
async fn isolation(a: &mut Agent, b: &mut Agent, c: &mut Checks) {
    let ia = a.tab_ids().await;
    let ib = b.tab_ids().await;
    c.check("isolation: different tab ids", !ia.is_empty() && !ib.is_empty() && ia.iter().all(|i| !ib.contains(i)), format!("{ia:?} {ib:?}"));
    let other = ib.first().copied().unwrap_or(0);
    let r = a.tool("browser_tabs", json!({"action": "select", "id": other})).await;
    c.check("isolation: select another terminal's tab", !r.ok && r.text.contains(&format!("no tab {other}")), &r.text);
    let r = a.tool("browser_javascript", json!({"code": "1", "tab": other})).await;
    c.check("isolation: use another terminal's tab", !r.ok && r.text.contains(&format!("no tab {other}")), &r.text);
    let r = a.tool("browser_tabs", json!({"action": "close", "id": other})).await;
    c.check("isolation: close another terminal's tab", !r.ok && r.text.contains(&format!("no tab {other}")), &r.text);
    let va = a.js("(window.iso = 'iso-a', console.log('iso-log-a'), window.iso)").await;
    let vb = b.js("window.iso ?? null").await;
    c.check("isolation: each page is its own", va == json!("iso-a") && vb == Value::Null, format!("{va} {vb}"));
    let ra = a.tool("browser_console", json!({"pattern": "iso-log-"})).await;
    let rb = b.tool("browser_console", json!({"pattern": "iso-log-"})).await;
    c.check("isolation: console is per tab", ra.text.contains("iso-log-a") && rb.ok && !rb.text.contains("iso-log-a"), format!("{} | {}", ra.text, rb.text));
}

/// Each agent group has its own cookie jar: a cookie one writes on 127.0.0.1 is not sent to the other.
async fn cookie_jar(a: &mut Agent, b: &mut Agent, base: &str, c: &mut Checks) {
    for (ag, q) in [(&mut *a, "?a"), (&mut *b, "?b")] {
        ag.tool("browser_navigate", json!({"url": format!("{base}/{q}")})).await; // a ends where `urls` expects it
    }
    let va = a.js("(document.cookie = 'jar=a; path=/', document.cookie)").await;
    let vb = b.js("document.cookie").await;
    c.check("cookie jar: an agent's cookie is its own", va == json!("jar=a") && vb == json!(""), format!("{va} {vb}"));
}

/// Agents open http, https, about:blank and data: only, in Rust and again in herdr-web.
async fn urls(a: &mut Agent, base: &str, c: &mut Checks) {
    // (Not "ftp://x" or "javascript:x": normalize_url makes them https://ftp://x and
    // https://javascript:x, web URLs that fail to load or to parse.)
    for u in ["file:///etc/hosts", "chrome://settings", "view-source:http://example.com/"] {
        let r = a.tool("browser_navigate", json!({"url": u})).await;
        c.check(&format!("url refused: {u}"), !r.ok && r.text.contains("agents may open http, https, about:blank and data: pages only"), &r.text);
    }
    let r = a.tool("browser_tabs", json!({"action": "new", "url": "file:///etc/hosts"})).await;
    c.check("url refused: tabs new file:", !r.ok && r.text.contains("agents may open"), &r.text);
    let r = a.m.conn.request("navigate", "navigate", &json!({"url": "file:///etc/hosts"})).await;
    c.check("url refused by herdr-web itself", r.as_ref().err().map(|e| e.contains("agents may open")).unwrap_or(false), format!("{r:?}"));
    a.js("location.href = 'file:///etc/hosts', 1").await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    let v = a.js("location.href").await;
    c.check("url refused: page navigation to file: stays", v == json!(format!("{base}/?a")), &v);
    let r = a.tool("browser_navigate", json!({"url": "data:text/html,<title>D</title><p>data page</p>"})).await;
    c.check("url allowed: data:", r.ok && r.json()["title"] == "D", &r.text);
    let r = a.tool("browser_navigate", json!({"url": "about:blank"})).await;
    c.check("url allowed: about:blank", r.ok, &r.text);
}

/// javascript runs the code once, whatever the page does to the globals the wrapper uses; and a strict CSP page
/// still takes an `await` expression.
async fn js_once(a: &mut Agent, base: &str, c: &mut Checks) {
    let r = a.tool("browser_navigate", json!({"url": format!("{base}/csp")})).await;
    c.check("javascript: CSP page loads", r.ok && r.json()["title"] == "Csp", &r.text);
    let v = a.js("await Promise.resolve(6 * 7)").await;
    c.check("javascript: await expression on a CSP page", v == json!(42), &v);
    // Installed and removed as statements, which use neither global.
    let v = a.js("window.runs = 0; window.keepJ = JSON.stringify; window.keepS = String; JSON.stringify = function () { throw new Error('trap') }; String = function () { throw new SyntaxError('trap') }; 0").await;
    c.check("javascript: trap installed", v == json!(0), &v);
    let r = a.tool("browser_javascript", json!({"code": "window.runs += 1"})).await;
    let v = a.js("JSON.stringify = window.keepJ; String = window.keepS; window.runs").await;
    c.check("javascript: a page that breaks the wrapper cannot run the code twice", v == json!(1), &format!("runs {v}, reply {}", r.text));
    let v = a.js("1 + 1").await;
    c.check("javascript: expression after the trap", v == json!(2), &v);
}

/// At most 9 tabs; closing the last one leaves a new blank one.
async fn tab_limit(a: &mut Agent, c: &mut Checks) {
    let start = a.tab_ids().await;
    let mut ok = true;
    for _ in start.len()..9 {
        ok &= a.tool("browser_tabs", json!({"action": "new"})).await.ok;
    }
    let ids = a.tab_ids().await;
    c.check("tabs: open up to 9", ok && ids.len() == 9, format!("{ids:?}"));
    if ids.is_empty() {
        return;
    }
    let r = a.tool("browser_tabs", json!({"action": "new"})).await;
    c.check("tabs: the 10th is refused", !r.ok && r.text.contains("At most 9 tabs"), &r.text);
    let r = a.tool("browser_tabs", json!({"action": "select", "id": ids[0]})).await;
    let act: Vec<i64> = r.json().as_array().into_iter().flatten().filter(|t| t["active"] == true).filter_map(|t| t["id"].as_i64()).collect();
    c.check("tabs: select", r.ok && act == vec![ids[0]], &r.text);
    for _ in 0..9 {
        a.tool("browser_tabs", json!({"action": "close"})).await;
    }
    let left = a.tab_ids().await;
    c.check("tabs: closing the last leaves one new blank tab", left.len() == 1 && !ids.contains(&left[0]), format!("{left:?} after {ids:?}"));
}

/// With a panel holding the lease and showing the user's tabs, an agent cannot pick.
async fn select_shown(home: &Path, a: &mut Agent, b: &mut Agent, c: &mut Checks) {
    let mut p = match crate::native::find(home, &json!({"op": "hello", "v": 2, "role": "panel"}), None).await {
        Ok(p) => p,
        Err(e) => return c.check("select_element: panel connects", false, e),
    };
    // Select on in an agent tab (not shown, so no pick can reach the pasteboard): that agent's click and key wait.
    let tab = a.tab_ids().await.first().copied().unwrap_or(0);
    let _ = a.tool("browser_navigate", json!({"url": "about:blank", "tab": tab})).await; // loaded: a later commit would end the pick
    let _ = p.send(&json!({"op": "pick", "on": true, "id": format!("a{tab}")})).await;
    tokio::time::sleep(Duration::from_millis(200)).await; // another connection: let the pick land first
    let r = a.tool("browser_click", json!({"x": 5, "y": 5, "tab": tab})).await;
    let r2 = a.tool("browser_key", json!({"keys": "Escape", "tab": tab})).await;
    let refused = |r: &Res| !r.ok && r.text.contains("the user is selecting an element in this tab");
    c.check("[a] click and key are refused while Select is on in the tab", refused(&r) && refused(&r2), &format!("{} | {}", r.text, r2.text));
    let _ = p.send(&json!({"op": "pick", "on": false, "id": format!("a{tab}")})).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let r = a.tool("browser_click", json!({"x": 5, "y": 5, "tab": tab})).await;
    c.check("[a] click works once Select is off", r.ok, &r.text);
    for ag in [a, b] {
        let _ = p.send(&json!({"op": "lease"})).await;
        let r = ag.tool("browser_select_element", json!({})).await;
        c.check(
            &format!("[{}] select_element: refused while the panel shows another group", ag.tag),
            !r.ok && r.text.contains("it shows another browser now"),
            &r.text,
        );
    }
    let _ = p.send(&json!({"op": "hide"})).await;
}

/// The url of the user tab `id` in the next groups event where `done` holds for it (5 s); the last one seen.
async fn user_url_until(p: &mut crate::native::Helper, id: &str, done: impl Fn(&str) -> bool) -> String {
    let end = Instant::now() + Duration::from_secs(5);
    let mut last = String::new();
    while Instant::now() < end {
        let _ = p.send(&json!({"op": "lease"})).await;
        if let Ok(Ok(m)) = tokio::time::timeout(Duration::from_millis(500), p.next()).await {
            if m["ev"] == "groups" {
                let tabs = m["groups"][0]["tabs"].as_array().cloned().unwrap_or_default();
                if let Some(u) = tabs.iter().find(|t| t["id"] == id).and_then(|t| t["url"].as_str()) {
                    last = u.to_string();
                    if done(u) {
                        return last;
                    }
                }
            }
        }
    }
    last
}

/// A drive asked of herdr-web directly (as a raw agent of terminal selftest-a, past Rust): its reply and the person's
/// tab URL after.
async fn raw_drive(home: &Path, p: &mut crate::native::Helper, id: &str, url: &str, mark: &str) -> (Value, String) {
    let hello = json!({"op": "hello", "v": 2, "role": "agent", "name": "selftest-raw", "group": "t:selftest-a", "terminal": "selftest-a"});
    let mut raw = match crate::native::find(home, &hello, None).await {
        Ok(r) => r,
        Err(e) => return (json!({"ok": "connect failed", "error": e.to_string()}), String::new()),
    };
    let _ = raw.send(&json!({"op": "req", "id": 1, "tool": "navigate", "args": {"drive": id, "url": url}})).await;
    let mut res = Value::Null;
    let end = Instant::now() + Duration::from_secs(10);
    while res.is_null() && Instant::now() < end {
        if let Ok(Ok(m)) = tokio::time::timeout(Duration::from_secs(1), raw.next()).await {
            if m["ev"] == "res" {
                res = m;
            }
        }
    }
    let person = user_url_until(p, id, |u| u.contains(mark)).await;
    (res, person)
}

/// An agent that took the person's tab (`herdr-panel take`, recorded in data/panel/owners.json) drives that tab with
/// its usual tools; without the map's permission it is refused (by Rust, and by herdr-web behind it); after Take back
/// the next call says the drive ended, and the one after acts in its own tab again.
async fn person_drive(home: &Path, base: &str, a: &mut Agent, c: &mut Checks) {
    let mut p = match crate::native::find(home, &json!({"op": "hello", "v": 2, "role": "panel"}), None).await {
        Ok(p) => p,
        Err(e) => return c.check("drive: panel connects", false, e),
    };
    let (id, quest) = ("browser:7", "selftest-q");
    let _ = p.send(&json!({"op": "tab", "id": id, "group": "user", "url": format!("{base}/?person")})).await;
    let u = user_url_until(&mut p, id, |u| u.contains("?person")).await;
    if !u.contains("?person") {
        return c.check("drive: the person's tab opens", false, u);
    }
    let qdir = home.join("data/herdr-swarm").join(quest);
    let pdir = home.join("data/panel");
    let _ = std::fs::create_dir_all(&qdir);
    let _ = std::fs::create_dir_all(&pdir);
    let members = json!({"coordinator": {"name": "coordinator", "terminal": "selftest-coord"},
        "members": {"fe": {"name": "fe-dev", "role": "worker", "provider": "codex", "terminal": "selftest-a"}}});
    let _ = std::fs::write(qdir.join("members.json"), members.to_string());
    let owners = |q: Value, listed: bool| {
        let tabs = if listed { json!({id: {"kind": "browser", "label": "Person", "owner": "user", "driver": "selftest-a", "mode": "driving-yours", "quest": quest, "agent": {"name": "fe-dev", "provider": "codex", "role": "worker"}, "since": 1}}) } else { json!({}) };
        json!({"tabs": tabs, "quests": {quest: q}, "earlier": []}).to_string()
    };
    let own_active = |r: &Res| r.json().as_array().into_iter().flatten().find(|t| t["active"] == true).and_then(|t| t["url"].as_str().map(str::to_string)).unwrap_or_default();

    // No take recorded: the tools stay in the agent's own tab.
    let _ = std::fs::write(pdir.join("owners.json"), owners(json!({"allow": true, "taken": {}}), false));
    let r = a.tool("browser_navigate", json!({"url": format!("{base}/two?own")})).await;
    let person = user_url_until(&mut p, id, |u| u.contains("?own")).await;
    c.check("[a] drive: with no take the tools stay in the agent's own tab", r.ok && !person.contains("?own"), &format!("{} | person {person}", r.text));

    // Switch off while the map still lists the take: refused with the reason, nothing reaches the person's tab.
    let _ = std::fs::write(pdir.join("owners.json"), owners(json!({"allow": false, "taken": {}}), true));
    let r = a.tool("browser_navigate", json!({"url": format!("{base}/two?off")})).await;
    let person = user_url_until(&mut p, id, |u| u.contains("?off")).await;
    c.check("[a] drive: without permission (switch off) it is refused with the reason", !r.ok && r.text.contains(crate::drive::DENY_OFF) && !person.contains("?off"), &format!("{} | person {person}", r.text));

    // herdr-web checks the map too: a drive the map does not list is refused even when asked for directly.
    let _ = std::fs::write(pdir.join("owners.json"), owners(json!({"allow": true, "taken": {}}), false));
    let (res, person) = raw_drive(home, &mut p, id, &format!("{base}/two?raw"), "?raw").await;
    c.check("drive: herdr-web refuses a drive the map does not list", res["ok"] == false && res["error"].as_str().unwrap_or("").contains("lists no drive") && !person.contains("?raw"), &format!("{res} | person {person}"));

    // A quest of the agent's own ("0000", itself as coordinator) does not get past Off in its real quest, and a map
    // with no quests object (not panel-header's shape) is no drive: herdr-web refuses both when asked directly.
    let fake = home.join("data/herdr-swarm/0000-selftest");
    let _ = std::fs::create_dir_all(&fake);
    let _ = std::fs::write(fake.join("members.json"), json!({"coordinator": {"name": "me", "terminal": "selftest-a"}}).to_string());
    let forged = owners(json!({"allow": false, "taken": {}}), true).replace(&format!("\"quest\":\"{quest}\""), "\"quest\":\"0000-selftest\"");
    let _ = std::fs::write(pdir.join("owners.json"), &forged);
    let (res, person) = raw_drive(home, &mut p, id, &format!("{base}/two?fake"), "?fake").await;
    c.check("drive: herdr-web refuses a drive filed under the agent's own quest while its quest is off", res["ok"] == false && !person.contains("?fake"), &format!("{res} | person {person} | map {forged}"));
    let mut no_quests: Value = serde_json::from_str(&owners(json!({"allow": true, "taken": {}}), true)).unwrap_or_default();
    if let Some(m) = no_quests.as_object_mut() { m.remove("quests"); }
    let _ = std::fs::write(pdir.join("owners.json"), no_quests.to_string());
    let (res, person) = raw_drive(home, &mut p, id, &format!("{base}/two?shape"), "?shape").await;
    c.check("drive: herdr-web refuses a drive from a map that is not panel-header's shape", res["ok"] == false && !person.contains("?shape"), &format!("{res} | person {person}"));
    let _ = std::fs::remove_dir_all(&fake);

    // A recorded take: navigate, read and javascript act on the person's tab, the agent's own tab stays as it was.
    let _ = std::fs::write(pdir.join("owners.json"), owners(json!({"allow": true, "taken": {}}), true));
    let own_before = own_active(&a.tool("browser_tabs", json!({})).await);
    let r = a.tool("browser_navigate", json!({"url": format!("{base}/two?driven")})).await;
    let person = user_url_until(&mut p, id, |u| u.contains("?driven")).await;
    c.check("[a] drive: an allowed drive reaches the person's tab", r.ok && person.contains("?driven"), &format!("{} | person {person}", r.text));
    let js = a.js("location.search").await;
    let page = a.tool("browser_read_page", json!({})).await;
    let click = a.tool("browser_click", json!({"x": 5, "y": 5})).await;
    let own_after = own_active(&a.tool("browser_tabs", json!({})).await);
    c.check(
        "[a] drive: read, javascript and click act there too; the agent's own tab is untouched",
        js == json!("?driven") && page.ok && page.text.contains("Two") && click.ok && own_before == own_after && !own_after.contains("driven"),
        &format!("js {js} | page ok {} | click {} | own {own_before} -> {own_after}", page.ok, click.text),
    );
    let tab = a.tab_ids().await.first().copied().unwrap_or(0);
    let r = a.tool("browser_navigate", json!({"url": format!("{base}/two?mine"), "tab": tab})).await;
    let person = user_url_until(&mut p, id, |u| u.contains("?mine")).await;
    c.check("[a] drive: an explicit tab id is still the agent's own", r.ok && !person.contains("?mine") && person.contains("?driven"), &format!("{} | person {person}", r.text));

    // A take the map lists of a person's tab herdr-web does not have (the helper restarted, say): every call says how out.
    let _ = std::fs::write(pdir.join("owners.json"), owners(json!({"allow": true, "taken": {}}), true).replace(id, "browser:8"));
    let r1 = a.tool("browser_click", json!({"x": 5, "y": 5})).await;
    let r2 = a.tool("browser_click", json!({"x": 5, "y": 5})).await;
    let gone = |r: &Res| !r.ok && r.text.contains("is not open in the browser now") && r.text.contains("herdr-panel release browser:8");
    c.check("drive: a take of a tab herdr-web does not have says how out, every call", gone(&r1) && gone(&r2), &format!("{} | {}", r1.text, r2.text));
    let _ = std::fs::write(pdir.join("owners.json"), owners(json!({"allow": true, "taken": {}}), true));

    // Take back while herdr-web still looks at the page, which hangs, before it acts: nothing reaches the person's tab.
    a.js("setTimeout(() => { const end = Date.now() + 2000; while (Date.now() < end); }, 50); 1").await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    let take_back = async {
        tokio::time::sleep(Duration::from_millis(150)).await;
        let _ = std::fs::write(pdir.join("owners.json"), owners(json!({"allow": true, "taken": {}}), false));
    };
    let late = format!("{base}/two?late");
    let ((res, person), _) = tokio::join!(raw_drive(home, &mut p, id, &late, "?late"), take_back);
    c.check("drive: a take back while an action waits stops it", res["ok"] == false && res["error"].as_str().unwrap_or("").contains("lists no drive") && !person.contains("?late"), &format!("{res} | person {person}"));

    // Take back: the map lists the tab as taken (the drive entry gone). The next call says the drive ended and does
    // nothing; the one after acts in the agent's own tab.
    let _ = std::fs::write(pdir.join("owners.json"), owners(json!({"allow": true, "taken": {format!("selftest-a|{id}"): {"kind": "browser", "at": 2}}}), false));
    let r = a.tool("browser_navigate", json!({"url": format!("{base}/two?after")})).await;
    let r2 = a.tool("browser_navigate", json!({"url": format!("{base}/two?after2")})).await;
    let person = user_url_until(&mut p, id, |u| u.contains("?after")).await;
    let own = own_active(&a.tool("browser_tabs", json!({})).await);
    c.check(
        "[a] drive: after Take back the next call says the drive ended, then the agent carries on in its own tab",
        !r.ok && r.text.contains("drive of the person's tab ended") && r2.ok && !person.contains("?after") && own.contains("?after2"),
        &format!("{} | {} | person {person} | own {own}", r.text, r2.text),
    );
    let _ = std::fs::remove_file(pdir.join("owners.json"));
    let _ = p.send(&json!({"op": "close", "id": id})).await;
    let _ = p.send(&json!({"op": "hide"})).await;
}

// ---------------------------------------------------------------- the pause (PROTOCOL.md §10)

/// owners.js `isPaused` for a browser tab, word for word (browser/test/pause.test.mjs compares them).
const PAUSED: &str = "Paused: the person stepped in on this tab. Nothing was done. Do not retry and do not work around it: end your turn and wait until the person presses Continue (you get a message). Then read the page again before you act; it may have changed.";
const STUCK: &str = "Paused as stuck: 3 clicks, and nothing changed. Nothing was done. Do not retry and do not work around it: end your turn and wait until the person presses Continue (you get a message). Then read the page again before you act, and try something else.";
const STUCK_NOW: &str = "Paused as stuck: 3 clicks, and nothing changed. The last one ran too. Do not retry and do not work around it: end your turn and wait until the person presses Continue (you get a message). Then read the page again before you act, and try something else.";
const TRY_ELSE: &str = "You did exactly this before and it changed nothing, again. Nothing was done. Try something else: another element, another way, or read again what is there. This action works again once something has changed.";
const READ_AGAIN: &str = "The pause on this tab is over, and the page may have changed. Nothing was done: read the page again (browser_read_page) before you act.";

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// The selftest's stand-in for the person and for panel-header.
struct Person {
    p: crate::native::Helper,
    ask: PathBuf,
    owners: PathBuf,
    /// The map's tabs, quests and cleared pauses; `paused` is added on each write.
    map: Value,
}

impl Person {
    /// One input event through herdr-web's own event path (the ephemeral-only hook), then time for it to land.
    async fn input(&mut self, ev: Value) {
        let mut m = json!({"op": "personInput"});
        m.as_object_mut().unwrap().extend(ev.as_object().unwrap().clone());
        self.op(m).await;
    }
    async fn op(&mut self, m: Value) {
        let _ = self.p.send(&m).await;
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    async fn click(&mut self) {
        self.input(json!({"type": "down", "x": 640, "y": 400})).await;
        self.input(json!({"type": "up", "x": 640, "y": 400})).await;
    }
    /// The request files so far, oldest first: (name, mode, content).
    fn asks(&self, op: &str) -> Vec<(String, u32, Value)> {
        let mut v: Vec<_> = std::fs::read_dir(&self.ask).into_iter().flatten().flatten().map(|e| e.path())
            .map(|f| (f.file_name().unwrap_or_default().to_string_lossy().to_string(), mode(&f), std::fs::read(&f).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null)))
            .filter(|(_, _, v): &(String, u32, Value)| v["op"] == op).collect();
        v.sort_by(|a, b| a.0.cmp(&b.0));
        v
    }
    fn forget(&self) {
        let _ = std::fs::remove_dir_all(&self.ask);
    }
    fn write(&self, paused: Value) {
        let mut m = self.map.clone();
        m["paused"] = paused;
        let _ = std::fs::write(&self.owners, m.to_string());
    }
    /// How many pauses were reported: the same one filed again keeps its `at`.
    fn pauses(&self) -> usize {
        self.asks("pause").iter().map(|a| a.2["at"].as_u64()).collect::<std::collections::BTreeSet<_>>().len()
    }
    /// What panel-header writes once it read the pause's request files.
    fn record(&self, key: &str) -> Value {
        let a = self.asks("pause").pop().map(|x| x.2).unwrap_or(Value::Null);
        let held: Vec<_> = self.asks("refused").iter().map(|r| json!({"by": r.2["terminal"], "refused": true})).chain([json!({"by": "x"})]).collect();
        self.write(json!({key: {"kind": "browser", "why": a["why"], "tried": a["tried"], "at": a["at"], "helper": a["helper"], "held": held}}));
        a
    }
    /// The person pressed Continue.
    fn go_on(&mut self, key: &str) {
        self.map["cleared"][key] = json!(now_ms());
        self.write(json!({}));
        self.forget();
    }
}

/// The active tab of an agent: (its id in the panel, its number).
async fn active_tab(ag: &mut Agent) -> (String, i64) {
    let r = ag.tool("browser_tabs", json!({})).await;
    let n = r.json().as_array().into_iter().flatten().find(|t| t["active"] == true).and_then(|t| t["id"].as_i64()).unwrap_or(0);
    (format!("a{n}"), n)
}

// ---------------------------------------------------------------- marks (PROTOCOL.md §11)

/// The pixels of a PNG as (width, height, BGR(A) bytes, bytes per pixel, bytes per row), rows from the top: macOS's own `sips` decodes it.
fn pixels(home: &Path, png: &[u8]) -> Option<impl Fn(usize, usize) -> [u8; 3]> {
    let (src, bmp) = (home.join("marks.png"), home.join("marks.bmp"));
    std::fs::write(&src, png).ok()?;
    Command::new("/usr/bin/sips").args(["-s", "format", "bmp"]).arg(&src).arg("--out").arg(&bmp).stdout(Stdio::null()).stderr(Stdio::null()).status().ok()?;
    let b = std::fs::read(&bmp).ok()?;
    let at = |i: usize| i32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
    let (start, w, h, bpp) = (at(10) as usize, at(18) as usize, at(22), u16::from_le_bytes([b[28], b[29]]) as usize / 8);
    let row = (w * bpp).div_ceil(4) * 4;
    Some(move |x: usize, y: usize| {
        let y = if h > 0 { h as usize - 1 - y } else { y };
        let i = start + y * row + x * bpp;
        [b[i + 2], b[i + 1], b[i]]
    })
}

fn near(a: &[f64], b: &[f64]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| (x - y).abs() <= 1.0)
}

impl Person {
    /// The marks on a tab (the ephemeral-only hook): each {id, shape, x, y, w, h, on, left}, places in the view's points; and the reply.
    async fn marks(&mut self, id: &str, more: Value) -> (Vec<Value>, Value) {
        let mut m = json!({"op": "marksNow", "id": id});
        m.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        let _ = self.p.send(&m).await;
        while let Ok(Ok(v)) = tokio::time::timeout(Duration::from_secs(4), self.p.next()).await {
            if v["ev"] == "res" && v["id"] == "marksNow" {
                return (v["data"]["marks"].as_array().cloned().unwrap_or_default(), v["data"].clone());
            }
        }
        (vec![], Value::Null)
    }
    /// The marks once `ok`, or what they are after 3 s.
    async fn marks_until(&mut self, id: &str, ok: impl Fn(&[Value]) -> bool) -> (bool, String) {
        let end = Instant::now() + Duration::from_secs(3);
        loop {
            let (v, all) = self.marks(id, json!({})).await;
            if !all.is_null() && ok(&v) { return (true, String::new()); }
            if Instant::now() > end { return (false, json!(v).to_string()); }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
}

fn rect_of(m: &Value) -> Vec<f64> {
    ["x", "y", "w", "h"].iter().filter_map(|k| m[k].as_f64()).collect()
}

/// An agent draws on the page: the marks follow their element, never touch the page, and go away in every way they should.
async fn mark_checks(home: &Path, base: &str, a: &mut Agent, b: &mut Agent, c: &mut Checks) {
    let p = match crate::native::find(home, &json!({"op": "hello", "v": 2, "role": "panel"}), None).await {
        Ok(p) => p,
        Err(e) => return c.check("marks: panel connects", false, e),
    };
    let mut me = Person { p, ask: home.join("data/panel/ask"), owners: home.join("data/panel/owners.json"), map: json!({"tabs": {}, "quests": {}, "cleared": {}}) };
    me.forget();
    me.write(json!({}));
    let page = format!("{base}/marks");
    async fn refs(ag: &mut Agent) -> impl Fn(&str) -> String {
        let t = ag.tool("browser_read_page", json!({})).await.text;
        move |n: &str| ref_of(&t, &format!("\"{n}\"")).unwrap_or_default()
    }
    async fn draw(ag: &mut Agent, marks: Value) -> Res { ag.tool("browser_mark", json!({"marks": marks})).await }
    // An element's place in the top page, from the page itself.
    async fn place(ag: &mut Agent, el: &str) -> Vec<f64> {
        let v = ag.js(&format!("(() => {{ const r = ({el}).getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }})()")).await;
        v.as_array().into_iter().flatten().filter_map(Value::as_f64).collect()
    }

    b.tool("browser_navigate", json!({"url": page})).await;
    let tab = active_tab(b).await.0;
    let key = format!("browser-agent:t:selftest-b:{tab}");
    me.op(json!({"op": "show", "group": "t:selftest-b"})).await;
    let before = b.js("document.documentElement.outerHTML").await;
    let r = refs(b).await;
    let read = b.tool("browser_read_page", json!({})).await.text;
    let bare = b.tool("browser_screenshot", json!({})).await.raw["content"][0]["data"].clone();

    // Where they are, and what the reply says.
    let res = draw(b, json!([{"shape": "box", "ref": r("Target")}, {"shape": "arrow", "ref": r("Target"), "text": "Press me"}, {"shape": "label", "x": 400, "y": 300, "text": "<b>note</b>"}, {"shape": "circle", "ref": r("Far")}])).await;
    let (m, all) = me.marks(&tab, json!({})).await;
    let left = m.first().and_then(|x| x["left"].as_f64()).unwrap_or(0.0);
    c.check("[b] marks: drawn where the element is; the reply counts them and the ones out of view, and says that nobody sees them (this test's Herdr has no window)", res.ok && res.json() == json!({"marks": 4, "offscreen": 1, "shown": false, "note": "The person does not see this tab now. Marks go away after 30 seconds."}) && m.len() == 4 && near(&rect_of(&m[0]), &[200.0, 150.0, 120.0, 40.0]) && near(&rect_of(&m[1]), &rect_of(&m[0])) && near(&rect_of(&m[2])[..2], &[400.0, 300.0]) && m.iter().all(|x| x["on"] == true), format!("{} | {}", res.text, json!(m)));
    c.check("marks: each stays 30 s", left > 25_000.0 && left <= 30_000.0, left);

    // The page and the tools that read it know nothing of them; the shot has them.
    let after = b.js("document.documentElement.outerHTML").await;
    let read2 = b.tool("browser_read_page", json!({})).await.text;
    let found = b.tool("browser_find", json!({"query": "note"})).await;
    let text = b.tool("browser_get_page_text", json!({})).await.text;
    let bare2 = b.tool("browser_screenshot", json!({})).await.raw["content"][0]["data"].clone();
    let seen = b.js("[typeof (window.webkit && webkit.messageHandlers && webkit.messageHandlers.herdrMarks), typeof window.__herdr]").await;
    c.check("[b] marks: not in the page, read_page, find, the page's text or the screenshot, and the page cannot see how they follow",
        before == after && read == read2 && found.json() == json!([]) && !text.contains("note") && !text.contains("Press me") && bare == bare2 && bare.is_string() && seen == json!(["undefined", "undefined"]),
        format!("dom {} read {} find {} shot {} | {seen}", before == after, read == read2, found.text, bare == bare2));
    use base64::Engine as _;
    let png = base64::engine::general_purpose::STANDARD.decode(all["shot"].as_str().unwrap_or("")).unwrap_or_default();
    let s = png_size(&png).map(|x| x.0 as f64 / all["w"].as_f64().unwrap_or(1.0)).unwrap_or(0.0);
    if let Some(px) = (s > 0.0).then(|| pixels(home, &png)).flatten() {
        let at = |x: f64, y: f64| px((x * s) as usize, (y * s) as usize);
        let close = |a: [u8; 3], b: [u8; 3]| a.iter().zip(b).all(|(x, y)| x.abs_diff(y) < 40);
        // The box runs 8 px outside the button, the label starts at its own x,y, and nothing is where it would be upside down.
        let (line, label, free, flipped) = (at(260.0, 142.0), at(403.0, 304.0), at(260.0, 130.0), at(260.0, all["h"].as_f64().unwrap_or(0.0) - 142.0));
        c.check("marks: the panel's shot shows them, the right way up", close(line, [0x1d, 0x7f, 0x57]) && close(label, [0x34, 0xc7, 0x8b]) && free == [255; 3] && flipped == [255; 3], format!("line {line:?} label {label:?} free {free:?} flipped {flipped:?}"));
        if let Ok(to) = std::env::var("HERDR_SELFTEST_SHOT") { let _ = std::fs::write(to, &png); }
    } else {
        c.check("marks: the panel's shot is a picture", false, png.len());
    }

    // The person's pointer reaches the page through a mark. This agent has no terminal, so nothing pauses it.
    let mut n = Agent::new(home, "n").await;
    n.m.conn.terminal = None;
    n.tool("browser_navigate", json!({"url": page})).await;
    let ntab = active_tab(&mut n).await.0;
    me.op(json!({"op": "show", "group": "n:selftest-n"})).await;
    let rn = refs(&mut n).await;
    let res = draw(&mut n, json!([{"shape": "box", "x": 210, "y": 155, "width": 100, "height": 30}, {"shape": "label", "x": 215, "y": 158, "text": "over the button"}, {"shape": "circle", "ref": rn("Target")}])).await;
    let (_, all) = me.marks(&ntab, json!({"press": [250, 170]})).await;
    let got = n.js_until("[seen.includes('click:target:true'), document.querySelector('#target').matches(':hover')]", &json!([true, true])).await;
    let (m, _) = me.marks(&ntab, json!({})).await;
    c.check("marks: a click and a hover on a mark reach the page under it, which keeps the keyboard; the mark stays", res.ok && all["hit"] == "web" && got == json!([true, true]) && m.len() == 3, format!("{} | {got} | hit {} | {}", res.text, all["hit"], json!(m)));
    n.tool("browser_tabs", json!({"action": "close"})).await;
    me.op(json!({"op": "show", "group": "t:selftest-b"})).await;

    // Scrolling the page: the ones by ref follow, the one at x,y goes.
    b.js("scrollTo(0, 70); 1").await;
    let (ok, was) = me.marks_until(&tab, |m| m.len() == 3 && near(&rect_of(&m[0]), &[200.0, 80.0, 120.0, 40.0]) && near(&rect_of(&m[2])[1..2], &[1930.0])).await;
    c.check("[b] marks: by ref they follow the page's scroll; at x,y they go", ok, was);
    b.js("scrollTo(0, 0); 1").await;

    // clear: true removes them, alone or before new ones.
    let r1 = b.tool("browser_mark", json!({"clear": true})).await;
    let (m1, _) = me.marks(&tab, json!({})).await;
    draw(b, json!([{"shape": "box", "ref": r("Target")}])).await;
    let r2 = b.tool("browser_mark", json!({"clear": true, "marks": [{"shape": "box", "ref": r("Row")}, {"shape": "box", "ref": r("Inner")}]})).await;
    let (m2, _) = me.marks(&tab, json!({})).await;
    let (row, fr) = (place(b, "document.querySelector('#row')").await, place(b, "document.querySelector('#fr')").await);
    let inner = [fr[0] + 20.0, fr[1] + 80.0, 90.0, 30.0];
    c.check("[b] marks: clear removes them, and draws the new ones after", r1.json()["marks"] == 0 && m1.is_empty() && r2.json()["marks"] == 2 && m2.len() == 2 && near(&rect_of(&m2[0]), &row) && near(&rect_of(&m2[1]), &inner), format!("{} | {} | {} | {row:?} {inner:?}", r1.text, r2.text, json!(m2)));

    // A scroller inside the page and one inside a frame: they follow, hide while scrolled out of sight, and come back.
    b.js("document.querySelector('#in').scrollTop = 30; document.querySelector('#fr').contentWindow.scrollTo(0, 25); 1").await;
    let (ok, was) = me.marks_until(&tab, |m| m.len() == 2 && near(&rect_of(&m[0])[1..2], &[row[1] - 30.0]) && near(&rect_of(&m[1])[1..2], &[inner[1] - 25.0]) && m.iter().all(|x| x["on"] == true)).await;
    b.js("document.querySelector('#in').scrollTop = 300; document.querySelector('#fr').contentWindow.scrollTo(0, 400); 1").await;
    let (ok2, was2) = me.marks_until(&tab, |m| m.len() == 2 && m.iter().all(|x| x["on"] == false)).await;
    b.js("document.querySelector('#in').scrollTop = 0; document.querySelector('#fr').contentWindow.scrollTo(0, 0); 1").await;
    let (ok3, was3) = me.marks_until(&tab, |m| m.len() == 2 && m.iter().all(|x| x["on"] == true) && near(&rect_of(&m[0]), &row)).await;
    c.check("[b] marks: they follow a scroller and a frame, and hide while the element is scrolled out of them", ok && ok2 && ok3, format!("{was} | {was2} | {was3}"));

    // The element goes, with nothing scrolling: so does its mark. One hidden for a while keeps it.
    b.js("document.querySelector('#row').style.display = 'none'; document.querySelector('#fr').remove(); 1").await;
    let (ok, was) = me.marks_until(&tab, |m| m.len() == 1 && m[0]["on"] == false).await;
    b.js("document.querySelector('#row').remove(); 1").await;
    let (ok2, was2) = me.marks_until(&tab, |m| m.is_empty()).await;
    let (_, all) = me.marks(&tab, json!({})).await;
    c.check("[b] marks: one goes with its element or the element's frame; with the last one the layer goes too", ok && ok2 && all["layer"] == false, format!("{was} | {was2} | {}", all["layer"]));

    // An x,y mark goes when a scroller under it moves, not when another one does.
    b.tool("browser_navigate", json!({"url": page})).await;
    draw(b, json!([{"shape": "box", "x": 620, "y": 130, "width": 50, "height": 50}, {"shape": "box", "x": 20, "y": 130, "width": 50, "height": 50}])).await;
    b.js("document.querySelector('#in').scrollTop = 30; 1").await;
    let (ok, was) = me.marks_until(&tab, |m| m.len() == 1 && near(&rect_of(&m[0])[..1], &[20.0])).await;
    b.js("history.pushState(0, '', '?next'); 1").await;
    let (ok2, was2) = me.marks_until(&tab, |m| m.is_empty()).await;
    draw(b, json!([{"shape": "box", "x": 20, "y": 130, "width": 50, "height": 50}])).await;
    b.js("location.hash = '#/two'; 1").await;
    let (ok3, was3) = me.marks_until(&tab, |m| m.is_empty()).await;
    c.check("[b] marks: at x,y one goes when what is under it scrolls, or the address changes, also only its hash", ok && ok2 && ok3, format!("{was} | {was2} | {was3}"));

    // A page that cancels every animation frame stops the following only until the next draw.
    let r = refs(b).await;
    draw(b, json!([{"shape": "box", "ref": r("Target")}])).await;
    b.js("for (let i = 0; i < 1e5; i++) cancelAnimationFrame(i); 1").await;
    let res = draw(b, json!([{"shape": "box", "ref": r("Target")}, {"shape": "box", "x": 20, "y": 130, "width": 50, "height": 50}])).await;
    b.js("scrollTo(0, 70); 1").await;
    let (ok, was) = me.marks_until(&tab, |m| m.len() == 2 && m.iter().all(|x| near(&rect_of(x), &[200.0, 80.0, 120.0, 40.0]))).await;
    c.check("[b] marks: after a page cancelled every animation frame, a new draw makes them follow again", res.ok && ok, format!("{} | {was}", res.text));
    b.tool("browser_mark", json!({"clear": true})).await;
    b.js("scrollTo(0, 0); 1").await;

    // Resize (a hidden tab takes the panel's size) and the mobile view's zoom.
    let r = refs(b).await;
    draw(b, json!([{"shape": "box", "ref": r("Edge")}, {"shape": "box", "ref": r("Target")}])).await;
    let edge = "document.querySelector('#edge')";
    let (wide, _) = me.marks(&tab, json!({})).await;
    me.op(json!({"op": "show", "group": "user"})).await;
    me.op(json!({"op": "rect", "x": 0, "y": 0, "w": 900, "h": 700, "vw": 900, "vh": 700})).await;
    let e = place(b, edge).await;
    let (ok, was) = me.marks_until(&tab, |m| m.len() == 2 && near(&rect_of(&m[0]), &e) && near(&rect_of(&m[1]), &[200.0, 150.0, 120.0, 40.0])).await;
    c.check("[b] marks: they follow a resize", ok && wide.len() == 2 && near(&[rect_of(&wide[0])[0] - e[0]], &[380.0]), format!("{} | {e:?} | {was}", json!(wide)));
    me.op(json!({"op": "rect", "x": 0, "y": 0, "w": 1280, "h": 800, "vw": 1280, "vh": 800})).await;
    me.op(json!({"op": "hide"})).await;
    me.op(json!({"op": "viewport", "id": tab, "width": 2000, "height": 1000, "fit": true})).await;
    let z = 1248.0 / 2000.0;
    let e: Vec<f64> = place(b, edge).await.iter().map(|v| v * z).collect();
    let (ok, was) = me.marks_until(&tab, |m| m.len() == 2 && near(&rect_of(&m[0]), &e) && near(&rect_of(&m[1]), &[200.0 * z, 150.0 * z, 120.0 * z, 40.0 * z])).await;
    c.check("[b] marks: they follow the zoom", ok, was);
    me.op(json!({"op": "viewport", "id": tab, "off": true})).await;

    // Refused whole: nothing of the call is drawn.
    b.tool("browser_mark", json!({"clear": true})).await;
    let long = draw(b, json!([{"shape": "box", "ref": r("Target")}, {"shape": "label", "ref": r("Target"), "text": "x".repeat(81)}])).await;
    let off = draw(b, json!([{"shape": "box", "ref": r("Target")}, {"shape": "label", "x": 5000, "y": 10, "text": "x"}])).await;
    let gone = draw(b, json!([{"shape": "box", "ref": r("Target")}, {"shape": "box", "ref": "e99999"}])).await;
    let (none, _) = me.marks(&tab, json!({})).await;
    let many: Vec<Value> = (0..19).map(|_| json!({"shape": "box", "ref": r("Target")})).collect();
    let most = draw(b, json!(many)).await;
    let over = draw(b, json!([{"shape": "box", "ref": r("Target")}, {"shape": "box", "ref": r("Edge")}])).await;
    let (some, _) = me.marks(&tab, json!({})).await;
    c.check("[b] marks: too long a text, a place off the page, a ref that is gone or more than 20 on the page draw nothing, and say so",
        [&long, &off, &gone, &over].iter().all(|r| !r.ok && r.text.contains("Nothing was drawn")) && none.is_empty() && most.ok && over.text.contains("at most 20 marks") && some.len() == 19,
        format!("{} | {} | {} | {} | {} | {}", long.text, off.text, gone.text, most.text, over.text, some.len()));

    // Each way they all go. Clear marks, a new page, the 30 seconds, the agent's connection.
    me.op(json!({"op": "clearMarks", "id": tab})).await;
    let (m, _) = me.marks(&tab, json!({})).await;
    c.check("[b] marks: Clear marks removes them", some.len() == 19 && m.is_empty(), json!(m));
    let one = |t: &str| json!([{"shape": "box", "ref": r(t)}]);
    draw(b, one("Target")).await;
    b.tool("browser_navigate", json!({"url": page})).await;
    let (m, _) = me.marks(&tab, json!({})).await;
    c.check("[b] marks: a new page removes them", m.is_empty(), json!(m));
    let r = refs(b).await;
    let one = |t: &str| json!([{"shape": "box", "ref": r(t)}]);
    draw(b, one("Target")).await;
    let (m, _) = me.marks(&tab, json!({"secs": 1.0})).await;
    draw(b, one("Edge")).await;
    let (ok, was) = me.marks_until(&tab, |m| m.len() == 1 && near(&rect_of(&m[0])[1..2], &[500.0])).await;
    c.check("[b] marks: each goes when its own time is over", m.len() == 1 && ok, format!("{} | {was}", json!(m)));
    for (stays, what) in [(false, "one call's connection closing leaves them"), (true, "the agent's own connection closing removes them")] {
        let hello = json!({"op": "hello", "v": 2, "role": "agent", "name": "selftest-raw", "group": "t:selftest-b", "terminal": "selftest-b", "stays": stays});
        let raw = crate::native::find(home, &hello, None).await;
        c.check("marks: a raw agent connects", raw.is_ok(), "");
        drop(raw);
        tokio::time::sleep(Duration::from_millis(600)).await;
        let (m, _) = me.marks(&tab, json!({})).await;
        c.check(&format!("[b] marks: {what}"), m.is_empty() == stays, json!(m));
    }

    // Drawing is no try: the third click that changes nothing still pauses the tab, and the pause takes the marks away.
    me.op(json!({"op": "show", "group": "t:selftest-b"})).await;
    b.js("document.activeElement.blur(); 1").await;
    let click = json!({"x": 30, "y": 700});
    b.tool("browser_click", click.clone()).await;
    b.js("1").await;
    let mut out = vec![b.tool("browser_click", click.clone()).await];
    out.push(draw(b, json!([{"shape": "box", "ref": r("Far")}, {"shape": "label", "x": 30, "y": 600, "text": "hm"}])).await);
    out.push(b.tool("browser_click", click.clone()).await);
    out.push(draw(b, one("Target")).await);
    let y = b.tool("browser_get_page_text", json!({})).await.ok;
    let (m, _) = me.marks(&tab, json!({})).await;
    let last = b.tool("browser_click", click).await;
    let (m2, _) = me.marks(&tab, json!({})).await;
    let r4 = draw(b, one("Target")).await;
    c.check("[b] marks: drawing neither counts nor resets the stuck rule, and a stuck tab loses its marks", y && out.iter().all(|r| r.ok) && m.len() == 3 && last.text.contains(STUCK_NOW) && m2.is_empty() && !r4.ok && r4.text.contains(STUCK), format!("{:?} | {} | {} | {}", out.iter().map(|r| &r.text).collect::<Vec<_>>(), last.text, json!(m2), r4.text));
    me.record(&key);
    me.go_on(&key);

    // The person steps in: the marks go at once, and a paused agent draws nothing.
    let r1 = draw(b, one("Target")).await;
    b.tool("browser_read_page", json!({})).await;
    let r2 = draw(b, one("Target")).await;
    me.click().await;
    let (m, _) = me.marks(&tab, json!({})).await;
    let r3 = draw(b, one("Target")).await;
    let (m2, _) = me.marks(&tab, json!({})).await;
    c.check("[b] marks: the person steps in: they go, and a paused agent cannot draw", !r1.ok && r1.text.contains(READ_AGAIN) && r2.ok && m.is_empty() && !r3.ok && r3.text.contains(PAUSED) && m2.is_empty(), format!("{} | {} | {} | {}", r1.text, r2.text, json!(m), r3.text));
    me.go_on(&key);
    b.tool("browser_read_page", json!({})).await;

    // The person's tab, driven by a: gone on Take back and when drives go off; herdr-web refuses a drive the map does not list.
    let id = "browser:6";
    me.op(json!({"op": "show", "group": "user"})).await;
    me.op(json!({"op": "tab", "id": id, "group": "user", "url": page})).await;
    let _ = user_url_until(&mut me.p, id, |u| u.contains("/marks")).await;
    let quest = |allow: bool| json!({"selftest-q": {"allow": allow, "taken": {}}});
    for (what, tabs, quests) in [("Take back", json!({}), quest(true)), ("turning drives off", Value::Null, quest(false))] {
        me.map["tabs"] = json!({id: {"kind": "browser", "driver": "selftest-a", "mode": "driving-yours", "quest": "selftest-q"}});
        me.map["quests"] = quest(true);
        me.write(json!({}));
        a.js_until("[location.pathname, document.readyState]", &json!(["/marks", "complete"])).await;
        let r = refs(a).await;
        let r1 = draw(a, json!([{"shape": "arrow", "ref": r("Target"), "text": "Here"}])).await;
        let (m, _) = me.marks(id, json!({})).await;
        if !tabs.is_null() { me.map["tabs"] = tabs; }
        me.map["quests"] = quests;
        me.write(json!({}));
        let (ok, was) = me.marks_until(id, |m| m.is_empty()).await;
        c.check(&format!("[a] marks: in the person's tab it drives; {what} removes them"), r1.ok && m.len() == 1 && ok, format!("{} | {} | {was}", r1.text, json!(m)));
    }
    let hello = json!({"op": "hello", "v": 2, "role": "agent", "name": "selftest-raw", "group": "t:selftest-a", "terminal": "selftest-a"});
    if let Ok(mut raw) = crate::native::find(home, &hello, None).await {
        let _ = raw.send(&json!({"op": "req", "id": 1, "tool": "mark", "args": {"drive": id, "marks": [{"shape": "label", "x": 5, "y": 5, "text": "no"}]}})).await;
        let mut res = Value::Null;
        while let Ok(Ok(m)) = tokio::time::timeout(Duration::from_secs(4), raw.next()).await {
            if m["ev"] == "res" { res = m; break; }
        }
        let (m, _) = me.marks(id, json!({})).await;
        c.check("marks: herdr-web refuses to draw in a drive the map does not list", res["ok"] == false && res["error"].as_str().unwrap_or("").contains("lists no drive") && m.is_empty(), res);
    }
    me.map = json!({"tabs": {}, "quests": {}, "cleared": {}});
    me.write(json!({}));
    a.tool("browser_tabs", json!({})).await;
    me.op(json!({"op": "close", "id": id})).await;
    me.op(json!({"op": "hide"})).await;
}

/// The person steps in: a click or a key in a tab an agent uses pauses it there until Continue. The person's input comes
/// through the ephemeral-only `personInput`; the map (data/panel/owners.json) is written here as panel-header would.
async fn pause_checks(home: &Path, base: &str, a: &mut Agent, b: &mut Agent, c: &mut Checks) {
    let p = match crate::native::find(home, &json!({"op": "hello", "v": 2, "role": "panel"}), None).await {
        Ok(p) => p,
        Err(e) => return c.check("pause: panel connects", false, e),
    };
    let mut me = Person { p, ask: home.join("data/panel/ask"), owners: home.join("data/panel/owners.json"), map: json!({"tabs": {}, "quests": {}, "cleared": {}}) };
    me.forget();
    me.write(json!({}));
    let paused = |r: &Res| !r.ok && r.text.contains(PAUSED);

    // b is in no quest. The panel shows its own tab, so its events carry the same window as the person's.
    b.tool("browser_navigate", json!({"url": format!("{base}/?pause")})).await;
    let (tab, num) = active_tab(b).await;
    let key = format!("browser-agent:t:selftest-b:{tab}");
    me.op(json!({"op": "show", "group": "t:selftest-b"})).await;
    let r1 = b.tool("browser_click", json!({"x": 640, "y": 400})).await;
    let r2 = b.tool("browser_key", json!({"keys": "Escape ArrowDown j cmd+a cmd+r Tab"})).await; // keys the page does not use
    let r3 = b.tool("browser_find", json!({"query": "name"})).await;
    let r3 = b.tool("browser_type", json!({"ref": r3.json()[0]["ref"], "text": "typed"})).await;
    tokio::time::sleep(Duration::from_millis(400)).await; // WebKit hands unused keys back late
    let r4 = b.tool("browser_click", json!({"x": 640, "y": 400})).await;
    c.check("[b] pause: the agent's own click, typing and unused keys pause nothing", r1.ok && r2.ok && r3.ok && r4.ok && me.asks("pause").is_empty(), format!("{} | {} | {} | {}", r1.text, r2.text, r3.text, r4.text));
    me.input(json!({"type": "move", "x": 600, "y": 300})).await;
    me.input(json!({"type": "key", "key": "2", "mods": 4})).await; // the panel's tab shortcut
    let r = b.tool("browser_click", json!({"x": 640, "y": 400})).await;
    c.check("[b] pause: moving the pointer or switching tabs with cmd-2 pauses nothing", r.ok && me.asks("pause").is_empty(), &r.text);

    b.tool("browser_tabs", json!({"action": "new"})).await;
    let other = active_tab(b).await.1;
    b.tool("browser_tabs", json!({"action": "select", "id": num})).await;

    // The person clicks: paused at once, before any map says so, and reported.
    me.click().await;
    let clicks = b.tool("browser_click", json!({"x": 640, "y": 400})).await;
    c.check("[b] pause: after the person's click the agent is refused, in no quest, with the shared text", paused(&clicks), &clicks.text);
    let mut all = vec![];
    for (t, args) in [("browser_navigate", json!({"url": format!("{base}/two")})), ("browser_type", json!({"text": "x"})), ("browser_key", json!({"keys": "x"})), ("browser_form_input", json!({"ref": "e1", "value": "x"})),
        ("browser_scroll", json!({"dy": 100})), ("browser_javascript", json!({"code": "document.title = 'touched'"})), ("browser_click", json!({"x": 5, "y": 5, "tab": num})), ("browser_tabs", json!({"action": "close", "id": num})), ("browser_select_element", json!({}))] {
        let _ = me.p.send(&json!({"op": "lease"})).await; // select_element wants a panel
        let r = b.tool(t, args).await;
        if !paused(&r) { all.push(format!("{t}: {}", r.text)); }
    }
    c.check("[b] pause: every action is refused, also by tab id, and closing the tab", all.is_empty(), all.join(" | "));
    let r1 = b.tool("browser_read_page", json!({})).await;
    let r2 = b.tool("browser_screenshot", json!({})).await;
    let r3 = b.tool("browser_get_page_text", json!({})).await;
    c.check("[b] pause: reading still works, and nothing was done", r1.ok && r2.ok && r3.ok && r3.text.contains("Title: Selftest"), format!("{} | {} | {}", r1.text, r2.text, r3.text));
    me.click().await;
    let asks = me.asks("pause");
    let (name, md, ask) = asks.first().cloned().unwrap_or_default();
    c.check(
        "pause: reported as one pause, in a request file panel-header reads",
        me.pauses() == 1 && md == 0o600 && ask["key"] == key.as_str() && ask["why"] == "person" && ask["terminal"] == "selftest-b" && ask["helper"].as_str().is_some_and(|h| !h.is_empty())
            && name.len() > 20 && name[..14] == format!("{:014}", ask["at"].as_u64().unwrap_or(0)) && name.as_bytes()[14] == b'-' && name.ends_with(".json") && name[15..name.len() - 5].bytes().all(|x| x.is_ascii_lowercase() || x.is_ascii_digit()),
        format!("{asks:?}"),
    );
    let asks = me.asks("refused");
    c.check("pause: the refusal is reported after the pause", !asks.is_empty() && asks.iter().all(|a| a.2["at"] == asks[0].2["at"]) && asks[0].0 > name && asks[0].2["key"] == key.as_str() && asks[0].2["terminal"] == "selftest-b" && asks[0].2["at"].as_u64() >= ask["at"].as_u64(), format!("{asks:?}"));
    let r = a.tool("browser_navigate", json!({"url": format!("{base}/?free")})).await;
    let r2 = a.tool("browser_click", json!({"x": 640, "y": 400})).await;
    c.check("[a] pause: another agent keeps working", r.ok && r2.ok, format!("{} | {}", r.text, r2.text));
    // The person looks at the paused page: no other tab takes its place. Elsewhere the agent may.
    let r = b.tool("browser_tabs", json!({"action": "new"})).await;
    let r2 = b.tool("browser_tabs", json!({"action": "select", "id": other})).await;
    let r3 = b.tool("browser_tabs", json!({"action": "select", "id": num})).await;
    let still = active_tab(b).await.1;
    c.check("[b] pause: tabs new and select do not replace the paused page the person sees", paused(&r) && paused(&r2) && r3.ok && still == num, format!("{} | {} | {} | {still}", r.text, r2.text, r3.text));
    let r2 = b.tool("browser_click", json!({"x": 5, "y": 5, "tab": other})).await;
    let r3 = b.tool("browser_tabs", json!({"action": "close", "id": other})).await;
    me.op(json!({"op": "show", "group": "user"})).await;
    let r = b.tool("browser_tabs", json!({"action": "new"})).await;
    let third = active_tab(b).await.1;
    let r4 = b.tool("browser_tabs", json!({"action": "close", "id": third})).await;
    b.tool("browser_tabs", json!({"action": "select", "id": num})).await;
    me.op(json!({"op": "show", "group": "t:selftest-b"})).await;
    c.check("[b] pause: another tab of the same agent keeps working; it may open one while the person sees another browser", r.ok && third != num && r2.ok && r3.ok && r4.ok, format!("{} | {} | {} | {}", r.text, r2.text, r3.text, r4.text));

    // No answer yet: it holds with no time limit, and is filed again with the click's own time, the refusal after it.
    me.forget();
    tokio::time::sleep(Duration::from_millis(4500)).await;
    let r = b.tool("browser_click", json!({"x": 640, "y": 400})).await;
    let r2 = b.tool("browser_navigate", json!({"url": format!("{base}/two")})).await;
    let (again, refusals) = (me.asks("pause"), me.asks("refused"));
    c.check("[b] pause: with no answer from the header it holds past 2 s", paused(&r) && paused(&r2), format!("{} | {}", r.text, r2.text));
    c.check(
        "pause: with no answer it is filed again about every 2 s: the same time inside, a new one in the name",
        (2..=3).contains(&again.len()) && again.iter().all(|x| x.2 == ask && x.0 > name) && again[0].0[..14] != again[1].0[..14]
            && refusals.len() == again.len() && refusals[0].0 > again[0].0 && refusals[0].2["terminal"] == "selftest-b",
        format!("{again:?} {refusals:?}"),
    );
    // A late answer: the map holds it from then on, and nothing is filed any more.
    me.record(&key);
    tokio::time::sleep(Duration::from_millis(2300)).await;
    me.forget();
    tokio::time::sleep(Duration::from_millis(2300)).await;
    c.check("pause: once the map shows it, it is not filed again", me.asks("pause").is_empty() && me.asks("refused").is_empty(), format!("{:?}", me.asks("pause")));
    let r = b.tool("browser_click", json!({"x": 640, "y": 400})).await;
    let _ = std::fs::write(&me.owners, "{not json");
    let r2 = b.tool("browser_click", json!({"x": 640, "y": 400})).await;
    c.check("[b] pause: it holds while the map lists it, and through a broken map", paused(&r) && paused(&r2), format!("{} | {}", r.text, r2.text));
    me.go_on(&key);
    let r = b.tool("browser_click", json!({"x": 640, "y": 400})).await;
    let r2 = b.tool("browser_click", json!({"x": 640, "y": 400})).await;
    c.check("[b] pause: after Continue the first action is told to read the page again, the next one runs", !r.ok && r.text.contains(READ_AGAIN) && r2.ok, format!("{} | {}", r.text, r2.text));

    // The person's keys, also the shortcuts herdr-web takes itself. An agent that read the page is not told to.
    for (what, k, mods) in [("a key", "x", 0), ("cmd-R", "r", 4)] {
        me.input(json!({"type": "key", "key": k, "mods": mods})).await;
        let r = b.tool("browser_scroll", json!({"dy": 10})).await;
        let n = me.pauses();
        me.go_on(&key);
        b.tool("browser_read_page", json!({})).await;
        let r2 = b.tool("browser_scroll", json!({"dy": 10})).await;
        c.check(&format!("[b] pause: {what} of the person pauses; reading after Continue is enough"), paused(&r) && n == 1 && r2.ok, format!("{n} | {} | {}", r.text, r2.text));
    }

    // The header found nobody to hold: `cleared` at the report's own time ends the stop, and an older one does not.
    me.click().await;
    let at = me.asks("pause").pop().and_then(|x| x.2["at"].as_u64()).unwrap_or(0);
    me.map["cleared"][&key] = json!(at - 1);
    me.write(json!({}));
    let r = b.tool("browser_scroll", json!({"dy": 10})).await;
    me.map["cleared"][&key] = json!(at);
    me.write(json!({}));
    b.tool("browser_read_page", json!({})).await;
    let r2 = b.tool("browser_scroll", json!({"dy": 10})).await;
    me.forget();
    tokio::time::sleep(Duration::from_millis(2300)).await;
    c.check("[b] pause: cleared at the report's time ends it and its repeats, an older one does not", paused(&r) && r2.ok && at > 0 && me.asks("pause").is_empty(), format!("{} | {} | {:?}", r.text, r2.text, me.asks("pause")));

    // A press of many keys stops midway: each key keeps the page busy for 40 ms.
    b.tool("browser_navigate", json!({"url": format!("{base}/two?keys")})).await;
    b.js("window.n = 0; document.addEventListener('keydown', () => { document.title = 'keys ' + (++n); const t = performance.now() + 40; while (performance.now() < t); }); 1").await;
    let keys = vec!["j"; 40].join(" ");
    let (r, _) = tokio::join!(b.tool("browser_key", json!({"keys": keys})), async {
        tokio::time::sleep(Duration::from_millis(500)).await;
        me.input(json!({"type": "down", "x": 640, "y": 400})).await;
        me.input(json!({"type": "up", "x": 640, "y": 400})).await;
    });
    tokio::time::sleep(Duration::from_millis(300)).await;
    let t = b.tool("browser_get_page_text", json!({})).await;
    let n: u32 = t.text.split("Title: keys ").nth(1).and_then(|s| s.lines().next()).and_then(|s| s.trim().parse().ok()).unwrap_or(0);
    c.check("[b] pause: a press of 40 keys stops midway and says how far it got", !r.ok && r.text.contains(&format!("{n} of 40 keys were pressed")) && r.text.contains("the person stepped in") && n > 0 && n < 40, format!("{n} | {}", r.text));
    me.go_on(&key);
    b.tool("browser_read_page", json!({})).await;

    // A queued action is checked when it starts, not when it was sent.
    let hello = json!({"op": "hello", "v": 2, "role": "agent", "name": "selftest-raw", "group": "t:selftest-b", "terminal": "selftest-b"});
    if let Ok(mut raw) = crate::native::find(home, &hello, None).await {
        let _ = raw.send(&json!({"op": "req", "id": 1, "tool": "javascript", "args": {"code": "new Promise(r => setTimeout(() => r(1), 1200))"}})).await;
        let _ = raw.send(&json!({"op": "req", "id": 2, "tool": "click", "args": {"x": 5, "y": 5}})).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        me.click().await;
        let mut got = vec![];
        while let Ok(Ok(m)) = tokio::time::timeout(Duration::from_secs(4), raw.next()).await {
            if m["ev"] == "res" { got.push(m); }
            if got.len() == 2 { break; }
        }
        c.check("[b] pause: an action waiting in the queue is refused when its turn comes", got.len() == 2 && got[0]["ok"] == true && got[1]["error"] == PAUSED, format!("{got:?}"));
    } else {
        c.check("pause: a raw agent connects", false, "");
    }
    me.go_on(&key);

    // Pauses known only from the map: a stuck one holds; one of an earlier helper run is not this tab's.
    b.tool("browser_read_page", json!({})).await;
    me.write(json!({key.as_str(): {"kind": "browser", "why": "stuck", "tried": "3 clicks", "at": now_ms(), "helper": ask["helper"], "held": []}}));
    let r = b.tool("browser_click", json!({"x": 640, "y": 400})).await;
    me.write(json!({key.as_str(): {"kind": "browser", "why": "person", "at": now_ms(), "helper": "an-earlier-run", "held": []}}));
    let r2 = b.tool("browser_click", json!({"x": 640, "y": 400})).await;
    c.check("[b] pause: a stuck pause holds; one of an earlier helper run does not", !r.ok && r.text.contains(STUCK) && r2.ok, format!("{} | {}", r.text, r2.text));

    // A paused agent is idle: with more than 8 agent groups the longest idle one that nobody is attached to closes, but
    // not one with a paused tab.
    let mut raws = vec![];
    let mut idle = String::new(); // the paused one's key
    for i in 0..10 {
        let g = format!("t:selftest-idle{i}");
        let hello = json!({"op": "hello", "v": 2, "role": "agent", "name": "selftest-idle", "group": g, "terminal": format!("selftest-idle{i}")});
        let Ok(mut raw) = crate::native::find(home, &hello, None).await else { continue };
        let _ = raw.send(&json!({"op": "req", "id": 1, "tool": "tabs", "args": {"action": "list"}})).await;
        while let Ok(Ok(m)) = tokio::time::timeout(Duration::from_secs(3), raw.next()).await {
            let Some(n) = m["data"][0]["id"].as_i64() else { continue };
            if i == 0 {
                me.forget();
                me.op(json!({"op": "show", "group": g})).await;
                me.click().await;
                idle = format!("browser-agent:{g}:a{n}");
                me.record(&idle);
                me.op(json!({"op": "show", "group": "user"})).await;
            }
            break;
        }
        if i > 1 { raws.push(raw); } // the first two leave: nobody is attached to them
    }
    me.op(json!({"op": "show", "group": "user"})).await;
    let mut left = String::new();
    while let Ok(Ok(m)) = tokio::time::timeout(Duration::from_millis(700), me.p.next()).await {
        if m["ev"] == "groups" { left = m["groups"].to_string(); }
    }
    c.check("pause: idle cleanup keeps a paused agent's tab and closes another", left.contains("selftest-idle0") && !left.contains("selftest-idle1\""), &left);
    drop(raws);
    me.go_on(&idle);

    // The person's tab, driven by a.
    let id = "browser:9";
    me.op(json!({"op": "show", "group": "user"})).await;
    me.op(json!({"op": "tab", "id": id, "group": "user", "url": format!("{base}/?mine")})).await;
    let _ = user_url_until(&mut me.p, id, |u| u.contains("?mine")).await;
    me.click().await;
    c.check("pause: a click in a tab no agent uses pauses nothing", me.asks("pause").is_empty(), format!("{:?}", me.asks("pause")));
    me.map["tabs"] = json!({id: {"kind": "browser", "driver": "selftest-a", "mode": "driving-yours", "quest": "selftest-q"}});
    me.map["quests"] = json!({"selftest-q": {"allow": true, "taken": {}}});
    me.write(json!({}));
    // Not stepping in: Select's click (the button goes up after the pick is off, so nothing is copied), the device
    // frame's edge, and pages opened by a link or an agent.
    me.op(json!({"op": "pick", "id": id, "on": true})).await;
    me.input(json!({"type": "down", "x": 640, "y": 400})).await;
    me.op(json!({"op": "pick", "id": id, "on": false})).await;
    me.input(json!({"type": "up", "x": 640, "y": 400})).await;
    me.op(json!({"op": "viewport", "id": id, "width": 400, "height": 300, "fit": true})).await;
    me.input(json!({"type": "down", "x": 846, "y": 400})).await; // the page is 400 wide, centred in the 1280x800 window
    me.input(json!({"type": "up", "x": 846, "y": 400})).await;
    me.op(json!({"op": "go", "id": id, "url": format!("{base}/?link")})).await;
    let r = a.tool("browser_scroll", json!({"dy": 10})).await;
    c.check("[a] pause: Select, the device frame's edge and a link pause nothing", r.ok && me.asks("pause").is_empty(), format!("{} | {:?}", r.text, me.asks("pause")));
    // The person's own toolbar does.
    me.op(json!({"op": "reload", "id": id, "person": true})).await;
    let r = a.tool("browser_scroll", json!({"dy": 10})).await;
    let asks = me.asks("pause");
    c.check("[a] pause: the person's toolbar pauses the driven tab", paused(&r) && asks.len() == 1 && asks[0].2["key"] == id, format!("{} | {asks:?}", r.text));
    me.go_on(id);
    a.tool("browser_read_page", json!({})).await;
    me.input(json!({"type": "down", "x": 834, "y": 400})).await; // just inside the frame's edge
    me.input(json!({"type": "up", "x": 834, "y": 400})).await;
    let r = a.tool("browser_click", json!({"x": 5, "y": 5})).await;
    let tab = active_tab(a).await.1;
    let r2 = a.tool("browser_click", json!({"x": 640, "y": 400, "tab": tab})).await;
    c.check("[a] pause: a click in the driven tab pauses it; the agent's own tab works", paused(&r) && r2.ok, format!("{} | {}", r.text, r2.text));
    me.go_on(id);
    me.op(json!({"op": "close", "id": id})).await;
    me.op(json!({"op": "hide"})).await;
}

/// Three tries in a row that change nothing pause the agent's tab as stuck (PROTOCOL.md §10).
async fn stuck_checks(home: &Path, base: &str, a: &mut Agent, b: &mut Agent, c: &mut Checks) {
    let p = match crate::native::find(home, &json!({"op": "hello", "v": 2, "role": "panel"}), None).await {
        Ok(p) => p,
        Err(e) => return c.check("stuck: panel connects", false, e),
    };
    let mut me = Person { p, ask: home.join("data/panel/ask"), owners: home.join("data/panel/owners.json"), map: json!({"tabs": {}, "quests": {}, "cleared": {}}) };
    me.forget();
    me.write(json!({}));
    async fn click(ag: &mut Agent, x: i64) -> Res { ag.tool("browser_click", json!({"x": x, "y": 300})).await }
    // Four of the same tool call, after `js` set the page up: did all of them run?
    async fn four(ag: &mut Agent, js: &str, tool: &str, args: Value) -> (bool, String) {
        ag.js(js).await;
        let mut out = vec![];
        for _ in 0..4 { let r = ag.tool(tool, args.clone()).await; out.push((r.ok, r.text)); }
        (out.iter().all(|x| x.0), format!("{out:?}"))
    }

    b.tool("browser_navigate", json!({"url": format!("{base}/two?stuck")})).await;
    let key = format!("browser-agent:t:selftest-b:{}", active_tab(b).await.0);
    click(b, 300).await; // the caret and the focus settle
    b.js("1").await; // a script that returned something: the count starts here
    let r1 = click(b, 300).await;
    b.tool("browser_read_page", json!({})).await; // reading neither counts nor resets
    let r2 = click(b, 310).await;
    let t0 = Instant::now();
    let r3 = click(b, 320).await;
    c.check("[b] stuck: the third click that changes nothing pauses the tab, and its answer says so", r1.ok && r2.ok && !r3.ok && r3.text.contains(STUCK_NOW), format!("{} | {} | {} | {:?}", r1.text, r2.text, r3.text, t0.elapsed()));
    let r = click(b, 320).await;
    c.check("[b] stuck: it holds before any map says so", !r.ok && r.text.contains(STUCK), &r.text);
    let (ask, refused) = (me.asks("pause"), me.asks("refused"));
    c.check("stuck: reported once, with what it tried, the agent and this helper; the agent's refusal after it", me.pauses() == 1 && ask[0].2["why"] == "stuck" && ask[0].2["tried"] == "3 clicks" && ask[0].2["key"] == key.as_str() && ask[0].2["terminal"] == "selftest-b" && ask[0].2["helper"].is_string()
        && refused.len() == 1 && refused[0].0 > ask[0].0 && refused[0].2["terminal"] == "selftest-b" && refused[0].2["at"].as_u64() >= ask[0].2["at"].as_u64(), format!("{ask:?} {refused:?}"));
    me.record(&key);
    let r = click(b, 320).await;
    me.go_on(&key);
    let r1 = click(b, 320).await;
    let r2 = click(b, 320).await;
    let r3 = click(b, 320).await;
    let r4 = click(b, 320).await;
    c.check("[b] stuck: after Continue it looks again, the same click runs once more, then only that click is refused, with no new pause", r.text.contains(STUCK) && r1.text.contains(READ_AGAIN) && r2.ok && r3.text.contains(TRY_ELSE) && r4.text.contains(TRY_ELSE) && me.pauses() == 0, format!("{} | {} | {} | {}", r1.text, r2.text, r3.text, r4.text));
    let r1 = click(b, 330).await;
    b.js("void document.body.append('new')").await;
    let r2 = click(b, 320).await;
    c.check("[b] stuck: another click runs, and once something changed that one too", r1.ok && r2.ok, format!("{} | {}", r1.text, r2.text));

    for (what, js, tool, args) in [
        ("four scrolls that move the page", "document.body.innerHTML = '<div style=\"height:9000px\">long</div>'; 1", "browser_scroll", json!({"dy": 200})),
        ("four Tabs that move the focus", "document.body.innerHTML = '<input><input><input><input><input><input>'; 1", "browser_key", json!({"keys": "Tab"})),
        ("clicks that only send a request, still under way", "document.body.innerHTML = '<p>x</p>'; document.onclick = () => { fetch('/slow'); }; 1", "browser_click", json!({"x": 300, "y": 300})),
        ("clicks that only write to the console", "document.onclick = () => { console.log('hit'); }; 1", "browser_click", json!({"x": 300, "y": 300})),
        ("a slow change after the third click", "window.n = 0; document.onclick = () => { if (++n === 3) setTimeout(() => document.body.append('late'), 700); }; 1", "browser_click", json!({"x": 300, "y": 300})),
        ("clicks on a page with a canvas", "document.onclick = null; document.body.innerHTML = '<canvas width=500 height=500></canvas>'; 1", "browser_click", json!({"x": 300, "y": 300})),
        ("arrow keys between the <br> lines of a contenteditable", "document.body.innerHTML = '<div contenteditable>aaaa<br>bbbb<br>cccc<br>dddd<br>eeee<br>ffff</div>'; document.querySelector('div').focus(); getSelection().collapse(document.querySelector('div').firstChild, 0); 1", "browser_key", json!({"keys": "ArrowDown"})),
        ("scripts that return something", "document.body.innerHTML = 'x'; 1", "browser_javascript", json!({"code": "document.title"})),
    ] {
        let (ok, seen) = four(b, js, tool, args).await;
        c.check(&format!("[b] stuck: {what}: not stuck"), ok && me.pauses() == 0, seen);
    }
    b.js("document.body.innerHTML = '<p>x</p>'; 1").await;
    let (r1, r2, r3) = (b.tool("browser_scroll", json!({"dy": 200})).await, b.tool("browser_key", json!({"keys": "j"})).await, b.tool("browser_scroll", json!({"dy": 200})).await);
    c.check("[b] stuck: scrolling at the end and keys nobody uses count together, as actions", r1.ok && r2.ok && r3.text.contains("Paused as stuck: 3 actions, and nothing changed. The last one ran too."), format!("{} | {} | {}", r1.text, r2.text, r3.text));
    me.record(&key);
    me.go_on(&key);

    // Clicks on plain text move a caret nobody sees: no change. A menu that only CSS :hover opens is one, also on a page with an svg.
    b.tool("browser_read_page", json!({})).await;
    b.js("document.body.innerHTML = '<h1>Heading words</h1>' + '<p>some plain words in a row</p>'.repeat(9); 1").await;
    let mut out = vec![];
    for (x, y) in [(40, 40), (60, 90), (90, 130)] { out.push(b.tool("browser_click", json!({"x": x, "y": y})).await); }
    c.check("[b] stuck: three clicks on different spots of plain text pause the tab", out[0].ok && out[1].ok && out[2].text.contains(STUCK_NOW), format!("{:?}", out.iter().map(|r| &r.text).collect::<Vec<_>>()));
    me.record(&key);
    me.go_on(&key);
    b.tool("browser_read_page", json!({})).await;
    for (how, shut, open) in [("display", "display:none", "display:block"), ("max-height", "max-height:0;overflow:hidden", "max-height:90px"), ("height", "height:0;overflow:hidden", "height:60px"), ("left", "position:absolute;left:-9999px", "left:0")] {
        b.js(&format!("document.body.innerHTML = '<style>div{{float:left;position:relative;width:100px;height:100px}}ul{{{shut}}}div:hover ul{{{open}}}</style>' + '<div>menu<ul><li>item</ul></div>'.repeat(4) + '<svg width=10 height=10><path d=\"M0 0h9v9z\"/></svg>'; 1")).await;
        let mut out = vec![];
        for x in [50, 150, 250, 350] { out.push(b.tool("browser_click", json!({"x": x, "y": 10})).await); }
        c.check(&format!("[b] stuck: clicks that open one :hover menu after the other, by {how}: not stuck"), out.iter().all(|r| r.ok) && me.pauses() == 0, format!("{:?}", out.iter().map(|r| &r.text).collect::<Vec<_>>()));
        if me.pauses() > 0 { me.record(&key); me.go_on(&key); b.tool("browser_read_page", json!({})).await; }
    }

    // Filling in what a field holds already neither counts nor resets; a field that takes nothing else counts.
    b.js("document.body.innerHTML = '<input id=f aria-label=field value=ab>'; 1").await;
    let found = b.tool("browser_find", json!({"query": "field"})).await.text;
    let field = found.split("\"e").nth(1).and_then(|s| s.split('"').next()).map(|n| format!("e{n}")).unwrap_or_default();
    let mut out = vec![];
    for _ in 0..4 { out.push(b.tool("browser_form_input", json!({"ref": field, "value": "ab"})).await); }
    c.check("[b] stuck: a field filled with the value it has: not stuck", out.iter().all(|r| r.ok) && me.pauses() == 0, format!("{found} {:?}", out.iter().map(|r| &r.text).collect::<Vec<_>>()));
    b.js("document.querySelector('#f').oninput = (e) => { e.target.value = 'ab'; }; 1").await;
    let r1 = b.tool("browser_form_input", json!({"ref": field, "value": "x"})).await;
    let same = b.tool("browser_form_input", json!({"ref": field, "value": "ab"})).await;
    let r2 = b.tool("browser_form_input", json!({"ref": field, "value": "y"})).await;
    let r3 = b.tool("browser_form_input", json!({"ref": field, "value": "z"})).await;
    c.check("[b] stuck: a field that puts its old value back counts, also with such a fill in between", r1.ok && same.ok && r2.ok && r3.text.contains("Paused as stuck: 3 text inputs, and nothing changed. The last one ran too."), format!("{} | {} | {} | {}", r1.text, same.text, r2.text, r3.text));
    me.record(&key);
    me.go_on(&key);

    // The person's tab, driven by a: held by its own key, with no helper in the report.
    let id = "browser:8";
    me.op(json!({"op": "show", "group": "user"})).await;
    me.op(json!({"op": "tab", "id": id, "group": "user", "url": format!("{base}/two?mine")})).await;
    let _ = user_url_until(&mut me.p, id, |u| u.contains("?mine")).await;
    me.map["tabs"] = json!({id: {"kind": "browser", "driver": "selftest-a", "mode": "driving-yours", "quest": "selftest-q"}});
    me.map["quests"] = json!({"selftest-q": {"allow": true, "taken": {}}});
    me.write(json!({}));
    a.js_until("[location.search, document.readyState]", &json!(["?mine", "complete"])).await; // sooner, a script runs in the blank page before it
    let (ok, seen) = four(a, "document.onclick = () => { const x = new XMLHttpRequest(); x.open('GET', '/api', false); x.send(); }; 1", "browser_click", json!({"x": 300, "y": 300})).await;
    c.check("[a] stuck: in the person's tab a click that only makes a request passes too, once it ended", ok, seen);
    a.js("document.onclick = null; 1").await;
    let (r1, r2, r3) = (click(a, 300).await, click(a, 300).await, click(a, 300).await);
    let ask = me.asks("pause");
    c.check("[a] stuck: three clicks that change nothing pause the person's tab it drives", r1.ok && r2.ok && r3.text.contains(STUCK_NOW) && ask.len() == 1 && ask[0].2["key"] == id && ask[0].2["terminal"] == "selftest-a" && ask[0].2["helper"].is_null(), format!("{} | {} | {} | {ask:?}", r1.text, r2.text, r3.text));
    me.record(id);
    me.go_on(id);
    // Take back while herdr-web still waits for a slow change after the third.
    a.tool("browser_read_page", json!({})).await;
    a.js("document.body.innerHTML = 'x'; 1").await;
    let (r1, r2) = (click(a, 310).await, click(a, 320).await);
    me.map["tabs"] = json!({});
    let (r3, _) = tokio::join!(click(a, 330), async { tokio::time::sleep(Duration::from_millis(600)).await; me.write(json!({})); });
    tokio::time::sleep(Duration::from_millis(300)).await;
    c.check("[a] stuck: a take back after the third try is the answer, and pauses nothing", r1.ok && r2.ok && r3.text.contains("lists no drive") && r3.text.contains("The last action ran.") && me.pauses() == 0, format!("{} | {} | {}", r1.text, r2.text, r3.text));
    me.op(json!({"op": "close", "id": id})).await;

    // What the comparison adds to a click, on a page of 3000 elements that changes each time.
    b.tool("browser_read_page", json!({})).await;
    b.js("document.body.innerHTML = '<p>word <b>word</b></p>'.repeat(1500); document.onclick = () => { document.title = String(Math.random()); }; 1").await;
    let (t0, mut ran) = (Instant::now(), 0);
    for _ in 0..10 { ran += click(b, 300).await.ok as u32; }
    c.check("[b] stuck: ten clicks that each change the title all run", ran == 10, ran);
    println!("      a click on 3000 elements: {} ms", t0.elapsed().as_millis() / 10);
    me.op(json!({"op": "hide"})).await;
}

/// `view` with a lease from the selftest's panel connection.
async fn view(p: &mut crate::native::Helper, ag: &mut Agent) -> Res {
    let _ = p.send(&json!({"op": "lease"})).await;
    tokio::time::sleep(Duration::from_millis(50)).await; // another connection: let the lease land first
    ag.tool("browser_view", json!({})).await
}

/// The answer to `view {place: true}`, as `herdr-panel shot` asks it: an agent's hello without a name.
async fn placed(home: &Path, p: &mut crate::native::Helper) -> Value {
    let hello = json!({"op": "hello", "v": 2, "role": "agent", "group": "t:selftest-shot", "terminal": "selftest-shot"});
    let Ok(mut h) = crate::native::find(home, &hello, None).await else { return Value::Null };
    let _ = p.send(&json!({"op": "lease"})).await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    let _ = h.send(&json!({"op": "req", "id": 1, "tool": "view", "args": {"place": true}})).await;
    match tokio::time::timeout(Duration::from_secs(16), h.next()).await {
        Ok(Ok(m)) => m,
        _ => Value::Null,
    }
}

/// Sleep `ms` while keeping the panel's lease, as a panel does.
async fn hold(p: &mut crate::native::Helper, ms: u64) {
    let end = Instant::now() + Duration::from_millis(ms);
    while Instant::now() < end {
        let _ = p.send(&json!({"op": "lease"})).await;
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

/// What a trusted pick does (a test cannot click): a view session on that user tab.
async fn start_view(p: &mut crate::native::Helper, id: &str, secs: Option<u64>) {
    let _ = p.send(&json!({"op": "lease"})).await;
    let _ = p.send(&json!({"op": "viewStart", "id": id, "secs": secs})).await;
}

/// The `view` field of the next groups event that has it on (3 s), else Null.
async fn shown_view(p: &mut crate::native::Helper) -> Value {
    let end = Instant::now() + Duration::from_secs(3);
    while Instant::now() < end {
        if let Ok(Ok(m)) = tokio::time::timeout(Duration::from_millis(500), p.next()).await {
            if m["ev"] == "groups" && m["view"]["on"] == true {
                return m["view"].clone();
            }
        }
    }
    Value::Null
}

/// `view` until `done` holds (5 s); the last result.
async fn view_until(p: &mut crate::native::Helper, ag: &mut Agent, done: impl Fn(&Res) -> bool) -> Res {
    let end = Instant::now() + Duration::from_secs(5);
    loop {
        let r = view(p, ag).await;
        if done(&r) || Instant::now() > end {
            return r;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// view-<pid>.json until `done` holds (5 s); the last content (Null when missing or unreadable).
async fn view_file_until(file: &Path, done: impl Fn(&Value) -> bool) -> Value {
    let end = Instant::now() + Duration::from_secs(5);
    loop {
        let v = std::fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
        if done(&v) || Instant::now() > end {
            return v;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

fn mode(p: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p).map(|m| m.permissions().mode() & 0o777).unwrap_or(0)
}

/// What the user sees: `view` reads the user's shown tab while it has a view session (a pick starts one; here the
/// test-only `viewStart`) or is on a local host, never another agent's tabs; the view file and the hook follow suit.
async fn view_checks(home: &Path, pid: u32, base: &str, a: &mut Agent, b: &mut Agent, c: &mut Checks) {
    let mut p = match crate::native::find(home, &json!({"op": "hello", "v": 2, "role": "panel"}), None).await {
        Ok(p) => p,
        Err(e) => return c.check("view: panel connects", false, e),
    };
    let file = crate::native::dir(home).join(format!("view-{pid}.json"));
    let _ = p.send(&json!({"op": "tab", "url": format!("{base}/two?user")})).await;
    // The user's new tab, from the groups events.
    let end = Instant::now() + Duration::from_secs(5);
    let mut user: Option<(String, i64)> = None;
    while user.is_none() && Instant::now() < end {
        let Ok(Ok(m)) = tokio::time::timeout(Duration::from_secs(1), p.next()).await else { continue };
        if m["ev"] == "groups" {
            let t = &m["groups"][0]["tabs"][0];
            user = t["id"].as_str().zip(t["num"].as_i64()).map(|(i, n)| (i.to_string(), n));
        }
    }
    let Some((uid, unum)) = user else { return c.check("view: the user's tab opens", false, "no groups event with it") };

    let r = view_until(&mut p, a, |r| r.ok && r.text.contains("Title: Two")).await;
    let png = {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD.decode(r.raw["content"][0]["data"].as_str().unwrap_or("")).unwrap_or_default()
    };
    c.check(
        "[a] view: the user's tab on localhost",
        r.ok && r.text.contains(&format!("URL: {base}/two?user")) && !r.text.contains("your own tab") && png_size(&png).map(|(w, h)| w > 0 && h > 0) == Some(true),
        &r.text,
    );
    let v = view_file_until(&file, |v| v["shown"] == true && v["url"].as_str().map(|u| u.ends_with("?user")) == Some(true)).await;
    c.check("view file: the user's tab, mode 0600", v["group"] == "user" && v["title"] == "Two" && v["at"].is_number() && mode(&file) == 0o600, format!("{v} mode {:o}", mode(&file)));
    let h = crate::hook::output(home, Some("selftest-a"));
    c.check("hook: prints the user's tab", h.as_deref().map(|h| h.contains("two?user") && h.starts_with("<browser-view-context>")) == Some(true), format!("{h:?}"));

    // The user's tab is out of reach of every other tool.
    let r = a.tool("browser_javascript", json!({"code": "location.href", "tab": unum})).await;
    c.check("isolation: an agent cannot use the user's tab", !r.ok && r.text.contains(&format!("no tab {unum}")), &r.text);
    let r = a.tool("browser_tabs", json!({})).await;
    c.check("isolation: an agent's tabs never list the user's", r.ok && !r.text.contains("?user"), &r.text);

    // Another host (`localhost.` is not a local host here): refused until the user points at the tab.
    let port = base.rsplit(':').next().unwrap_or("");
    let dot = format!("http://localhost.:{port}/two?dot");
    let _ = p.send(&json!({"op": "go", "id": uid, "url": dot})).await;
    let v = view_file_until(&file, |v| v["viewing"] == false).await;
    c.check("view file: a tab the user did not point at names no page", v["viewing"] == false && v.get("url").is_none() && v.get("title").is_none() && !v.to_string().contains("dot"), &v);
    let not_pointed = |r: &Res| !r.ok && r.text.contains("the user has not pointed at this tab") && !r.text.contains("dot");
    let r = view(&mut p, a).await;
    c.check("[a] view: refused on a tab the user did not point at", not_pointed(&r), &r.text);
    let r = placed(home, &mut p).await;
    c.check(
        "view with place: refused there by the same rule, with nothing of the page",
        r["ok"] == false && r["error"].as_str().is_some_and(|e| e.contains("the user has not pointed at this tab")) && r.get("data").is_none() && !r.to_string().contains("dot"),
        &r,
    );
    c.check("hook: nothing for that tab", crate::hook::output(home, None).is_none(), "printed");
    start_view(&mut p, &uid, None).await;
    let r = view_until(&mut p, a, |r| r.ok).await;
    let g = shown_view(&mut p).await;
    c.check(
        "[a] view: works once the user points at the tab; the panel learns until when",
        r.ok && r.text.contains(&format!("URL: {dot}")) && g["on"] == true && g["until"].is_number(),
        format!("{} | {g}", r.text),
    );
    let r = placed(home, &mut p).await; // this test's Herdr has no window, so the page is never on screen
    c.check("view with place: none while the page is not on screen", r["error"] == "the page in the Browser panel is not on screen now" && r.get("data").is_none(), &r);
    let h = crate::hook::output(home, None);
    c.check("hook: prints the tab the user pointed at", h.as_deref().is_some_and(|h| h.contains("two?dot")), format!("{h:?}"));
    let _ = p.send(&json!({"op": "go", "id": uid, "url": format!("{dot}2")})).await;
    let r = view_until(&mut p, a, |r| r.ok && r.text.contains("?dot2")).await;
    c.check("[a] view: a same-site navigation keeps the session", r.ok, &r.text);
    let _ = p.send(&json!({"op": "viewEnd", "id": uid})).await;
    let r = view_until(&mut p, a, |r| !r.ok).await;
    c.check("[a] view: viewEnd (the address bar's chip) ends it", not_pointed(&r), &r.text);

    // Another site ends it, and coming back does not bring it back.
    start_view(&mut p, &uid, None).await;
    let _ = view_until(&mut p, a, |r| r.ok).await;
    let _ = p.send(&json!({"op": "go", "id": uid, "url": "data:text/html,<title>Secret</title>secret"})).await;
    let r = view_until(&mut p, a, |r| !r.ok && !r.text.contains("the page is loading")).await;
    let v = view_file_until(&file, |v| v["viewing"] == false).await;
    c.check(
        "[a] view: refused on a data: page, and the file names no page",
        !r.ok && r.text.contains("shows no web page") && !r.text.contains("Secret") && !v.to_string().contains("Secret"),
        format!("{} | {v}", r.text),
    );
    let _ = p.send(&json!({"op": "go", "id": uid, "url": dot})).await;
    let r = view_until(&mut p, a, |r| r.text.contains("not pointed")).await;
    c.check("[a] view: going to another site ended the session for good", not_pointed(&r), &r.text);

    // The session expires (2 s here), and survives a short hide of the panel.
    start_view(&mut p, &uid, Some(2)).await;
    let r = view_until(&mut p, a, |r| r.ok).await;
    hold(&mut p, 2500).await;
    let r2 = view(&mut p, a).await;
    let v = view_file_until(&file, |v| v["viewing"] == false).await;
    c.check("[a] view: the session expires", r.ok && not_pointed(&r2) && v.get("url").is_none(), format!("{} | {} | {v}", r.text, r2.text));
    start_view(&mut p, &uid, None).await;
    let r = view_until(&mut p, a, |r| r.ok).await;
    let _ = p.send(&json!({"op": "hide"})).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    let r2 = view(&mut p, a).await;
    c.check("[a] view: a short hide (Herdr's palette, a menu) keeps the session", r.ok && r2.ok, format!("{} | {}", r.text, r2.text));

    // A load from that page to localhost: until it commits, web.url says localhost while the old page is painted.
    let _ = p.send(&json!({"op": "go", "id": uid, "url": format!("{base}/slow")})).await;
    hold(&mut p, 700).await;
    let r = view(&mut p, a).await;
    let v = view_file_until(&file, |v| v["loading"] == true).await;
    c.check(
        "[a] view: refused while a load is pending, and the file names no page",
        !r.ok && r.text.contains("the page is loading") && !r.text.contains("dot") && v["loading"] == true && v.get("url").is_none() && !v.to_string().contains("dot"),
        format!("{} | {v}", r.text),
    );
    let r = view_until(&mut p, a, |r| r.ok).await;
    c.check("[a] view: the page once it loaded", r.ok && r.text.contains("Title: Slow"), &r.text);

    // The panel shows b's tabs: a sees nothing, b sees its own tab.
    let _ = p.send(&json!({"op": "show", "group": "t:selftest-b"})).await;
    let r = view_until(&mut p, a, |r| r.text.contains("another agent")).await;
    c.check("[a] view: refused while the panel shows another agent's tabs", !r.ok && r.text.contains("shows another agent's tabs"), &r.text);
    let r = view(&mut p, b).await;
    c.check("[b] view: its own tab while the panel shows it", r.ok && r.text.contains("your own tab"), &r.text);
    let ha = crate::hook::output(home, Some("selftest-a"));
    let hb = crate::hook::output(home, Some("selftest-b"));
    c.check("hook: only the terminal whose tabs are shown", ha.is_none() && hb.is_some_and(|h| h.contains("your own tab")), format!("{ha:?}"));
    // a's own tab on another host: an agent's own tabs need no session.
    let own = format!("http://localhost.:{port}/two?own");
    let r = a.tool("browser_navigate", json!({"url": own})).await;
    let _ = p.send(&json!({"op": "show", "group": "t:selftest-a"})).await;
    let r2 = view_until(&mut p, a, |r| r.ok).await;
    c.check("[a] view: its own tab on another host, with no session", r.ok && r2.ok && r2.text.contains(&format!("URL: {own}")) && r2.text.contains("your own tab"), format!("{} | {}", r.text, r2.text));
    let r = view(&mut p, b).await;
    c.check("[b] view: refused while the panel shows a's tabs", !r.ok && r.text.contains("shows another agent's tabs"), &r.text);
    let v = view_file_until(&file, |v| v["group"] == "t:selftest-a").await;
    let ha = crate::hook::output(home, Some("selftest-a"));
    let hb = crate::hook::output(home, Some("selftest-b"));
    c.check(
        "view file and hook: a's own tab, for a only",
        v["url"] == own.as_str() && ha.is_some_and(|h| h.contains("two?own")) && hb.is_none(),
        format!("{v} | {hb:?}"),
    );
    for (how, js, want) in [("pushState", "history.pushState({}, '', '?pushed'), 1", "?pushed"), ("replaceState", "history.replaceState({}, '', '?replaced'), 1", "?replaced")] {
        a.js(js).await;
        let r = view_until(&mut p, a, |r| r.ok && r.text.contains(want)).await;
        c.check(&format!("[a] view: works after {how} (same document)"), r.ok, &r.text);
    }
    let _ = p.send(&json!({"op": "show", "group": "user"})).await;
    let _ = p.send(&json!({"op": "hide"})).await;
    let v = view_file_until(&file, |v| v["shown"] == false).await;
    c.check("view file: shown false once the panel hides", v["shown"] == false && crate::hook::output(home, None).is_none(), &v);
}

#[cfg(test)]
mod tests {
    #[test]
    fn ref_of_finds_the_first_matching_line() {
        let t = "[note]\n- RootWebArea \"S\" [ref=e1]\n  - button \"Press me\" [ref=e12] (focused)\n  - button \"Press me too\" [ref=e13]\n";
        assert_eq!(super::ref_of(t, "button \"Press me\"").as_deref(), Some("e12"));
        assert_eq!(super::ref_of(t, "textbox"), None);
    }
}
