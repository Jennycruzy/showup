import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const script = join(import.meta.dirname, "check-repo.sh");
const jenny = "Jennycruzy <103373316+Jennycruzy@users.noreply.github.com>";
const holly = "holybunnie <122739099+holybunnie@users.noreply.github.com>";

function message(text: string, author = jenny) {
  const dir = mkdtempSync(join(tmpdir(), "msg-"));
  const file = join(dir, "m");
  writeFileSync(file, text + "\n");
  const [name, mail] = [author.split(" <")[0]!, author.split(" <")[1]!.replace(">", "")];
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: mail,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: mail,
  };
  return spawnSync("bash", [script, "--msg", file], { env, encoding: "utf8" });
}

describe("commit message check", () => {
  const withHolly = `Release the deposit at the door\n\nCo-authored-by: ${holly}`;
  const withJenny = `Release the deposit at the door\n\nCo-authored-by: ${jenny}`;

  it("accepts either teammate with the other as trailer", () => {
    expect(message(withHolly).status).toBe(0);
    expect(message(withJenny, holly).status).toBe(0);
  });

  it("accepts a message without the trailer", () => {
    expect(message("Release the deposit at the door").status).toBe(0);
    expect(message("Release the deposit at the door", holly).status).toBe(0);
  });

  it("rejects the author's own name as trailer", () => {
    expect(message(withJenny).status).toBe(1);
  });

  it("rejects a third co-author", () => {
    expect(message(`${withHolly}\nCo-authored-by: Someone <a@b.example>`).status).toBe(1);
  });

  it("rejects an identity that is not a teammate", () => {
    expect(message(withHolly, "Someone <a@b.example>").status).toBe(1);
  });

  it("rejects internal labels and tool names", () => {
    expect(message(`Finish ${"G"}3 loop\n\nCo-authored-by: ${holly}`).status).toBe(1);
    expect(message(`Add Cl${"a"}ude helper\n\nCo-authored-by: ${holly}`).status).toBe(1);
  });
});

describe("staged diff check", () => {
  function staged(file: string, body: string) {
    const dir = mkdtempSync(join(tmpdir(), "repo-"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    writeFileSync(join(dir, file), body);
    execFileSync("git", ["add", "-f", file], { cwd: dir });
    return spawnSync("bash", [script], { cwd: dir, encoding: "utf8" });
  }

  it("passes ordinary code", () => {
    expect(staged("a.ts", "export const a = 1;\n").status).toBe(0);
  });

  it("blocks a key assignment", () => {
    expect(staged("a.ts", `const ENGINE_KEY = "0x${"ab".repeat(32)}";\n`).status).toBe(1);
  });

  it("blocks env files", () => {
    expect(staged("server.env", "A=1\n").status).toBe(1);
  });
});
