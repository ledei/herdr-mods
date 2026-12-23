// The Plan tab's document picker (design: QuestPlanDocs.dc.html): pure state, no drawing.
// `dir` is where the quest's designs/ folder is for image(); `selected` is a design slug or null (the plan).
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "today", "yesterday" or "Dec 10": the day a design was approved, in plain words. */
export function dayLabel(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return "today";
  if (diff === 1) return "yesterday";
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

/** Drops the snapshot of every design whose PNG is not among `names` (file names in the quest's designs/ folder), so the placeholder shows instead of a missing image. */
export function withExistingSnapshots(list, names) {
  const have = new Set(names);
  return list.map((d) => (typeof d.snapshot === "string" && !have.has(d.snapshot.replace(/^designs\//, "")) ? { ...d, snapshot: null } : d));
}

export function pickerModel({ planName = "plan.md", planUpdated = "", designs = [], dir = "", selected = null, now = new Date() }) {
  const list = [...designs]
    .sort((a, b) => String(a.approvedAt).localeCompare(String(b.approvedAt)))
    .map((d) => ({ ...d, day: d.late ? "not approved" : dayLabel(d.approvedAt, now), thumb: d.snapshot ? `${dir}/${d.snapshot}` : null }));
  const n = list.filter((d) => !d.late).length; // a late one came after the approval
  const hit = selected && list.find((d) => d.slug === selected);
  const current = hit
    ? { kind: "design", name: hit.title, design: hit, preview: hit.thumb, badge: hit.late ? "Not approved" : `Approved ${hit.day}` }
    : { kind: "plan", name: planName };
  return {
    planName,
    planUpdated,
    summary: `${planName} \u00b7 ${n} design${n === 1 ? "" : "s"} approved`,
    designs: list,
    current,
  };
}
