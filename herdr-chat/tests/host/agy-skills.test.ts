import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAgySkills } from "../../host/providers/agy/profile.ts";

function writeSkill(base: string, folder: string, frontmatter: string) {
  const dir = join(base, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\n${frontmatter}\n---\n\n# ${folder}\n`);
}

test("readAgySkills: discovers local, user, plugin, and builtin skills with precedence and YAML blocks", () => {
  const root = mkdtempSync(join(tmpdir(), "agy-skills-"));
  try {
    const cwd = join(root, "repo");
    const home = join(root, "home");
    const wsSkills = join(cwd, ".agents", "skills");
    const userSkills = join(home, ".agents", "skills");
    const pluginSkills = join(home, ".gemini", "config", "plugins", "nova", "skills");
    const builtinSkills = join(home, ".gemini", "antigravity-cli", "builtin", "skills");
    const symlinkTarget = join(root, "shared-nova-design");

    writeSkill(wsSkills, "local-only", 'name: local-only\ndescription: "Workspace helper"');
    writeSkill(wsSkills, "nova-design", "name: nova-design\ndescription: Workspace override description");

    mkdirSync(symlinkTarget, { recursive: true });
    writeFileSync(
      join(symlinkTarget, "SKILL.md"),
      "---\nname: nova-design\ndescription: >-\n  Personal multi-line description\n  from symlink\n---\n\n# body\n",
    );
    mkdirSync(userSkills, { recursive: true });
    symlinkSync(symlinkTarget, join(userSkills, "nova-design"));

    writeSkill(pluginSkills, "nova-design", "name: nova-design\ndescription: Plugin duplicate");
    writeSkill(pluginSkills, "nova-plan", "name: nova-plan\ndescription: >-\n  Plan feature\n  in slices\n");

    const longDesc = "x".repeat(240);
    writeSkill(builtinSkills, "builtin-guide", `name: builtin-guide\ndescription: "${longDesc}"`);

    const list = readAgySkills(cwd, { homeDir: home });
    const byName = new Map(list.map((s) => [s.name, s]));

    assert.equal(list.every((s) => s.source === "skill"), true);
    assert.equal(byName.get("local-only")?.description, "Workspace helper");
    assert.equal(byName.get("nova-design")?.description, "Workspace override description");
    assert.equal(byName.get("nova-plan")?.description, "Plan feature in slices");
    assert.equal(byName.get("builtin-guide")?.description.length, 200);
    assert.equal(byName.get("builtin-guide")?.description.endsWith("…"), true);

    const listUserOnly = readAgySkills(join(root, "other"), { homeDir: home });
    const byNameUser = new Map(listUserOnly.map((s) => [s.name, s]));
    assert.equal(byNameUser.get("nova-design")?.description, "Personal multi-line description from symlink");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
