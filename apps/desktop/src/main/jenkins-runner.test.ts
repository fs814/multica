// @vitest-environment node
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JenkinsRunner } from "./jenkins-runner";

describe.skipIf(process.platform === "win32")("Jenkins local wrappers", () => {
  let root: string;
  let runner: JenkinsRunner;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "server fixture "));
    runner = new JenkinsRunner(root);
    await mkdir(runner.root, { recursive: true });
    await writeFile(join(runner.root, "connect-agent.sh"), '#!/bin/sh\necho "agent $1"\nsleep 60\n', { mode: 0o755 });
    for (const node of ["macbook", "macstudio"]) {
      await writeFile(join(runner.root, "connect-" + node + ".sh"), "#!/bin/sh\nexec ./connect-agent.sh " + node + "\n");
    }
  });
  afterEach(async () => {
    await runner.stopAll();
    await rm(root, { recursive: true, force: true });
  });

  it("restricts execution to the two named wrappers, excluding symlinks and the helper", async () => {
    await writeFile(join(runner.root, "other.sh"), "exit 1");
    expect((await runner.catalog()).scripts.map(item => item.path)).toEqual(["connect-macbook.sh", "connect-macstudio.sh"]);
    for (const path of ["connect-agent.sh", "other.sh", "../connect-macbook.sh"]) {
      await expect(runner.run(path)).rejects.toThrow("Unknown Jenkins agent");
    }
    const script = join(runner.root, "connect-macbook.sh");
    await rm(script);
    await symlink(join(runner.root, "other.sh"), script);
    await expect(runner.run("connect-macbook.sh")).rejects.toThrow("catalog");
    await rm(join(runner.root, "connect-agent.sh"));
    expect((await runner.catalog()).scripts).toEqual([]);
  });

  it.each(["macbook", "macstudio"])("starts and stops %s with a fake helper", async node => {
    const script = "connect-" + node + ".sh";
    const run = await runner.run(script);
    expect((await runner.run(script)).id).toBe(run.id);
    await expect.poll(() => runner.output(run.id).output).toContain("agent " + node);
    await runner.stop(run.id);
    await expect.poll(() => runner.output(run.id).status).toBe("stopped");
  });
});
