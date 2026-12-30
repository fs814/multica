import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { JENKINS_AGENTS } from "@multica/core/constants/jenkins";
import { LocalToolsRunner } from "./local-tools-runner";

export class JenkinsRunner extends LocalToolsRunner {
  constructor(settings = process.env.MULTICA_SETTINGS_DIR || join(homedir(), "sourcecode", "Settings")) {
    super("darwin", join(settings, "binmac", "work", "jenkins"));
  }

  // LocalToolsRunner.run rechecks this catalog before spawning a script.
  override async catalog() {
    const files = new Set((await readdir(this.root, { withFileTypes: true }))
      .filter(entry => entry.isFile()).map(entry => entry.name));
    const scripts = JENKINS_AGENTS
      .filter(({ script }) => files.has("connect-agent.sh") && files.has(script))
      .map(({ script }) => ({ path: script, name: script }));
    return { root: this.root, platform: "darwin", scripts };
  }

  override run(path: string) {
    if (!JENKINS_AGENTS.some(agent => agent.script === path)) {
      return Promise.reject(new Error("Unknown Jenkins agent"));
    }
    return super.run(path);
  }
}
