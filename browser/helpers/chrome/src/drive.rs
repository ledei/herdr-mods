//! Where an agent's browser tools act: its own tabs, or the person's tab it took with
//! `herdr-panel take browser --why ...` (the side panel's ownership map, data/panel/owners.json,
//! written by panel-header). Same rules as panel/lib/owners.js `browserRoute`; the fixture
//! panel/test/fixtures/browser-route.json pins both. Fails closed: no quest, no recorded take, a
//! missing or broken map all mean the agent's own tabs. Who the agent is (every quest it is in, its
//! role) comes from the quests' members.json, never from the map or a request.

use std::path::Path;

use serde_json::{json, Map, Value};

/// owners.js DENY.off and DENY.takenBack, word for word (a test checks owners.js still says this).
pub const DENY_OFF: &str = "The person turned off agent drives for this quest. Work in your own tab instead (herdr-panel open <panel> --new).";
pub const DENY_TAKEN_BACK: &str = "The person took this tab back. Work in your own tab instead (herdr-panel open <panel> --new); you may drive it again only when they allow it from Quest Tabs.";
/// The call after a drive ended: not run, so old refs and x,y never land on another page.
pub const ENDED: &str = "Your drive of the person's tab ended (they took it back, or you released it): your browser tools act in your own tab again. Read the page there (browser_read_page) before you act.";

/// Tools that act on a tab: they follow a drive. tabs, select_element, view and a `wait` of ms do not.
const DRIVEN: [&str; 13] = ["navigate", "screenshot", "read_page", "find", "click", "type", "key", "form_input", "scroll", "get_page_text", "javascript", "wait", "mark"];
/// Tools that read a ring only the agent's own tabs keep.
const OWN_ONLY: [&str; 2] = ["console", "network"];

#[derive(Debug, Clone, PartialEq)]
pub struct Who {
    pub by: String,
    pub name: String,
    pub provider: Option<String>,
    pub role: String,
    pub quest: String,
    /// Every quest this terminal is in (sorted): Off or a Take back in any of them refuses a drive.
    pub quests: Vec<String>,
}

#[derive(Debug, PartialEq)]
pub enum Route {
    Own,
    Drive(String),
    Refused(&'static str),
}

/// owners.js `browserRoute` over the parsed map. A map that is not what panel-header writes (an
/// object with `tabs` and `quests` objects) is no map: the agent's own tabs.
pub fn route(owners: &Value, who: Option<&Who>) -> Route {
    let Some(who) = who else { return Route::Own };
    let (Some(tabs), Some(quests)) = (owners.get("tabs").and_then(Value::as_object), owners.get("quests").and_then(Value::as_object)) else { return Route::Own };
    // Only a tab of the person's ("browser:<n>"): not an agent tab, not the bare panel name (no browser tab was open),
    // recorded for a quest this agent is in.
    let mine = |q: &Value| q.as_str().is_some_and(|q| who.quests.iter().any(|x| x == q));
    let hit = tabs.iter().find(|(id, e)| id.starts_with("browser:") && e["driver"] == who.by.as_str() && e["kind"] == "browser" && e["mode"] == "driving-yours" && mine(&e["quest"]));
    let Some((tab, _)) = hit else { return Route::Own };
    let qs = || who.quests.iter().filter_map(|q| quests.get(q));
    if qs().any(|q| q["allow"] == false) {
        return Route::Refused(DENY_OFF);
    }
    // A Take back of any of the person's tabs in any of its quests: no drive of the person's tabs until they allow it.
    let prefix = format!("{}|", who.by);
    if qs().any(|q| q["taken"].as_object().is_some_and(|t| t.keys().any(|k| k.starts_with(&prefix)))) {
        return Route::Refused(DENY_TAKEN_BACK);
    }
    Route::Drive(tab.clone())
}

/// owners.js `memberOf` over one quest's parsed members.json (quests: just this one).
fn member_of(m: &Value, terminal: &str, quest: &str) -> Option<Who> {
    let who = |v: &Value, role: &str| Who {
        by: terminal.to_string(),
        name: v["name"].as_str().unwrap_or(role).to_string(),
        provider: v["provider"].as_str().map(str::to_string),
        role: role.to_string(),
        quest: quest.to_string(),
        quests: vec![quest.to_string()],
    };
    if m["coordinator"]["terminal"] == terminal {
        return Some(who(&m["coordinator"], "coordinator"));
    }
    let mem = m["members"].as_object()?.values().find(|x| x["terminal"] == terminal)?;
    Some(who(mem, mem["role"].as_str().unwrap_or("worker")))
}

fn read_json(p: &Path) -> Value {
    std::fs::read(p).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null)
}

/// guard.mjs `identify` (owners.js `whoAmong`): who this terminal is over every quest under
/// data/herdr-swarm. quest: the first where it was added as a member (not its own coordinator seat),
/// else the first; role: a reviewer or verifier anywhere stays one; quests: all of them.
pub fn identify(app_home: &Path, terminal: Option<&str>) -> Option<Who> {
    let terminal = terminal?;
    let root = app_home.join("data").join("herdr-swarm");
    let mut quests: Vec<String> = std::fs::read_dir(&root).ok()?.flatten().filter(|d| d.path().is_dir()).filter_map(|d| d.file_name().into_string().ok()).collect();
    quests.sort();
    let hits: Vec<Who> = quests.iter().filter_map(|q| member_of(&read_json(&root.join(q).join("members.json")), terminal, q)).collect();
    let main = hits.iter().find(|w| w.role != "coordinator").or(hits.first())?;
    let strict = hits.iter().find(|w| w.role == "reviewer" || w.role == "verifier");
    Some(Who {
        role: strict.unwrap_or(main).role.clone(),
        quests: hits.iter().map(|w| w.quest.clone()).collect(),
        ..main.clone()
    })
}

pub fn read_owners(app_home: &Path) -> Value {
    read_json(&app_home.join("data").join("panel").join("owners.json"))
}

/// The named cursor's colour: the provider colours the panel uses (panel-header PROVIDER).
pub fn provider_color(p: Option<&str>) -> &'static str {
    match p {
        Some("claude") => "#d97757",
        Some("agy") => "#5b9cf6",
        Some("codex") => "#34c78b",
        _ => "#96989d",
    }
}

/// Points one request at the person's tab when this agent drives it: adds `drive` (the tab id) and
/// `cursor` {name, color} for herdr-web, which checks the map again. `drove` is the tab the last call
/// drove on this connection, so the first call after a drive ends is refused once with ENDED.
pub fn steer(app_home: &Path, terminal: Option<&str>, drove: &mut Option<String>, op: &str, args: &Value, req: &mut Map<String, Value>) -> Result<(), String> {
    let follows = DRIVEN.contains(&op) || OWN_ONLY.contains(&op);
    if !follows || !args["tab"].is_null() {
        return Ok(()); // an explicit tab is one of the agent's own
    }
    let who = identify(app_home, terminal);
    match route(&read_owners(app_home), who.as_ref()) {
        Route::Own => match drove.take() {
            Some(_) => Err(ENDED.into()),
            None => Ok(()),
        },
        Route::Refused(reason) => {
            *drove = None;
            Err(reason.into())
        }
        Route::Drive(_) if OWN_ONLY.contains(&op) => Err(format!(
            "browser_{op} reads your own tabs only (the person's tab keeps no {op} log). Pass tab (an id from browser_tabs) to read one of yours."
        )),
        Route::Drive(tab) => {
            let who = who.expect("a drive has a member");
            req.insert("drive".into(), json!(tab));
            req.insert("cursor".into(), json!({"name": who.name, "color": provider_color(who.provider.as_deref())}));
            *drove = Some(tab);
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = include_str!("../../../../panel/test/fixtures/browser-route.json");
    const OWNERS_JS: &str = include_str!("../../../../panel/lib/owners.js");

    fn who(v: &Value) -> Option<Who> {
        v.is_object().then(|| Who {
            by: v["by"].as_str().unwrap().into(),
            name: "x".into(),
            provider: None,
            role: v["role"].as_str().unwrap().into(),
            quest: v["quest"].as_str().unwrap().into(),
            quests: match v["quests"].as_array() {
                Some(a) => a.iter().map(|q| q.as_str().unwrap().into()).collect(),
                None => vec![v["quest"].as_str().unwrap().into()],
            },
        })
    }

    #[test]
    fn route_agrees_with_owners_js_on_the_shared_fixture() {
        let f: Value = serde_json::from_str(FIXTURE).unwrap();
        for c in f["cases"].as_array().unwrap() {
            let want = match (c["want"]["target"].as_str().unwrap(), c["want"]["reason"].as_str()) {
                ("own", _) => Route::Own,
                ("drive", _) => Route::Drive(c["want"]["tab"].as_str().unwrap().into()),
                (_, Some("off")) => Route::Refused(DENY_OFF),
                (_, Some("takenBack")) => Route::Refused(DENY_TAKEN_BACK),
                other => panic!("fixture case {other:?}"),
            };
            assert_eq!(route(&c["owners"], who(&c["who"]).as_ref()), want, "{}", c["name"]);
        }
    }

    #[test]
    fn deny_texts_are_owners_js_word_for_word() {
        assert!(OWNERS_JS.contains(&format!("off: {}", json!(DENY_OFF))), "DENY.off changed in owners.js");
        assert!(OWNERS_JS.contains(&format!("takenBack: {}", json!(DENY_TAKEN_BACK))), "DENY.takenBack changed in owners.js");
    }

    fn home(owners: Value) -> std::path::PathBuf {
        let h = std::env::temp_dir().join(format!("herdr-drive-test-{}-{}", std::process::id(), rand_tag()));
        std::fs::create_dir_all(h.join("data/herdr-swarm/gate")).unwrap();
        std::fs::create_dir_all(h.join("data/panel")).unwrap();
        let members = json!({"coordinator": {"name": "coordinator", "terminal": "t1"},
            "members": {"fe": {"name": "fe-dev", "role": "worker", "provider": "codex", "terminal": "t21"}}});
        std::fs::write(h.join("data/herdr-swarm/gate/members.json"), members.to_string()).unwrap();
        std::fs::write(h.join("data/panel/owners.json"), owners.to_string()).unwrap();
        h
    }

    fn rand_tag() -> u128 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
    }

    fn taken(q: Value) -> Value {
        json!({"tabs": {"browser:2": {"kind": "browser", "driver": "t21", "mode": "driving-yours", "quest": "gate"}}, "quests": {"gate": q}})
    }

    #[test]
    fn identify_spans_every_quest_and_the_agents_own_quest_hides_nothing() {
        let h = home(json!({}));
        // The agent made a quest of its own ("0000" sorts first) with itself as coordinator.
        std::fs::create_dir_all(h.join("data/herdr-swarm/0000")).unwrap();
        std::fs::write(h.join("data/herdr-swarm/0000/members.json"), json!({"coordinator": {"name": "me", "terminal": "t21"}}).to_string()).unwrap();
        let w = identify(&h, Some("t21")).unwrap();
        assert_eq!((w.quest.as_str(), w.role.as_str(), w.quests.clone()), ("gate", "worker", vec!["0000".to_string(), "gate".to_string()]));
        // Its drive recorded under "0000" while the person turned "gate" off: refused, not driven.
        let o = json!({"tabs": {"browser:2": {"kind": "browser", "driver": "t21", "mode": "driving-yours", "quest": "0000"}}, "quests": {"gate": {"allow": false}}});
        assert_eq!(route(&o, Some(&w)), Route::Refused(DENY_OFF));
        let _ = std::fs::remove_dir_all(h);
    }

    #[test]
    fn identify_reads_the_quests_members() {
        let h = home(json!({}));
        let w = identify(&h, Some("t21")).unwrap();
        assert_eq!((w.name.as_str(), w.provider.as_deref(), w.role.as_str(), w.quest.as_str()), ("fe-dev", Some("codex"), "worker", "gate"));
        assert_eq!(identify(&h, Some("t1")).unwrap().role, "coordinator");
        assert_eq!(identify(&h, Some("t9")), None);
        assert_eq!(identify(&h, None), None);
        let _ = std::fs::remove_dir_all(h);
    }

    #[test]
    fn steer_drives_refuses_and_says_once_when_the_drive_ended() {
        let h = home(taken(json!({"allow": true})));
        let mut drove = None;
        let mut req = Map::new();
        steer(&h, Some("t21"), &mut drove, "click", &json!({"x": 1, "y": 2}), &mut req).unwrap();
        assert_eq!(req["drive"], "browser:2");
        assert_eq!(req["cursor"], json!({"name": "fe-dev", "color": "#34c78b"}));
        let mut m = Map::new();
        steer(&h, Some("t21"), &mut drove, "mark", &json!({"clear": true}), &mut m).unwrap();
        assert_eq!(m["drive"], "browser:2");
        // An explicit tab is the agent's own; tabs and view never follow.
        for (op, args) in [("click", json!({"tab": 4})), ("tabs", json!({})), ("view", json!({})), ("select_element", json!({}))] {
            let mut r = Map::new();
            steer(&h, Some("t21"), &mut drove, op, &args, &mut r).unwrap();
            assert!(r.get("drive").is_none(), "{op}");
        }
        let mut r = Map::new();
        assert!(steer(&h, Some("t21"), &mut drove, "console", &json!({}), &mut r).unwrap_err().contains("reads your own tabs only"));
        // Taken back: the map lists it as taken (a lagging mirror still lists the drive) -> refused with the reason.
        std::fs::write(h.join("data/panel/owners.json"), taken(json!({"taken": {"t21|browser:2": {"kind": "browser", "at": 5}}})).to_string()).unwrap();
        assert_eq!(steer(&h, Some("t21"), &mut drove, "navigate", &json!({"url": "x"}), &mut Map::new()), Err(DENY_TAKEN_BACK.into()));
        // The mirror caught up (no entry): the drive ended once, then the own tab.
        drove = Some("browser:2".into());
        std::fs::write(h.join("data/panel/owners.json"), json!({"tabs": {}}).to_string()).unwrap();
        assert_eq!(steer(&h, Some("t21"), &mut drove, "click", &json!({"x": 1, "y": 1}), &mut Map::new()), Err(ENDED.into()));
        let mut r = Map::new();
        steer(&h, Some("t21"), &mut drove, "click", &json!({"x": 1, "y": 1}), &mut r).unwrap();
        assert!(r.get("drive").is_none());
        // Not in a quest, or a broken map: own tab.
        std::fs::write(h.join("data/panel/owners.json"), "{not json").unwrap();
        let mut r = Map::new();
        steer(&h, Some("t21"), &mut None, "click", &json!({"x": 1, "y": 1}), &mut r).unwrap();
        assert!(r.get("drive").is_none());
        // A written entry in a map with no quests object (not panel-header's shape): no drive.
        std::fs::write(h.join("data/panel/owners.json"), json!({"tabs": {"browser:2": {"kind": "browser", "driver": "t21", "mode": "driving-yours", "quest": "gate"}}}).to_string()).unwrap();
        let mut r = Map::new();
        steer(&h, Some("t21"), &mut None, "click", &json!({"x": 1, "y": 1}), &mut r).unwrap();
        assert!(r.get("drive").is_none());
        let _ = std::fs::remove_dir_all(h);
    }
}
