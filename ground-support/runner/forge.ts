import { runCheck } from "./run-check.ts";

export type PullRequestState =
  | { readonly state: "open" | "closed"; readonly headSha: string }
  | { readonly state: "merged"; readonly headSha: string; readonly mergedSha: string };

export type Forge = {
  readonly readPullRequest: (pullRequest: number) => Promise<PullRequestState>;
  readonly openPullRequest: (branch: string, base: string, title: string, body: string) => Promise<number>;
  readonly merge: (pullRequest: number, headSha: string) => Promise<string>;
  readonly closePullRequest: (pullRequest: number) => Promise<void>;
  readonly deleteRemoteBranch: (branch: string) => Promise<void>;
};

export function ghForge(repository: string, cwd: string, env: Readonly<Record<string, string>>): Forge {
  const gh = async (args: readonly string[], allowNotFound = false): Promise<string> => {
    const result = await runCheck({ name: "gh", argv: ["gh", ...args], cwd, env, timeoutMs: 120_000, outputCapBytes: 64 * 1024 });
    if (result.outcome === "passed") {
      return result.output.stdout.trim();
    }
    const detail = result.outcome === "not-started" ? result.reason : result.output.stderr.trim();
    if (allowNotFound && /HTTP 404/.test(detail)) {
      return "";
    }
    throw new Error(`gh ${args.slice(0, 2).join(" ")} ${result.outcome}: ${detail}`);
  };
  return {
    readPullRequest: async (pullRequest) => {
      const view = JSON.parse(
        await gh(["pr", "view", String(pullRequest), "--repo", repository, "--json", "state,headRefOid,mergeCommit"]),
      ) as { state: string; headRefOid: string; mergeCommit: { oid: string } | null };
      if (view.state === "MERGED" && view.mergeCommit !== null) {
        return { state: "merged", headSha: view.headRefOid, mergedSha: view.mergeCommit.oid };
      }
      return { state: view.state === "OPEN" ? "open" : "closed", headSha: view.headRefOid };
    },
    openPullRequest: async (branch, base, title, body) => {
      const url = await gh(["pr", "create", "--repo", repository, "--head", branch, "--base", base, "--title", title, "--body", body]);
      const number = Number(/\/pull\/(\d+)\s*$/.exec(url)?.[1]);
      if (!Number.isInteger(number)) {
        throw new Error(`gh pr create returned no pull request URL: ${url}`);
      }
      return number;
    },
    merge: async (pullRequest, headSha) => {
      const number = String(pullRequest);
      await gh(["pr", "merge", number, "--repo", repository, "--squash", "--match-head-commit", headSha]);
      return gh(["pr", "view", number, "--repo", repository, "--json", "mergeCommit", "--jq", ".mergeCommit.oid"]);
    },
    closePullRequest: async (pullRequest) => {
      await gh(["pr", "close", String(pullRequest), "--repo", repository]);
    },
    deleteRemoteBranch: async (branch) => {
      await gh(["api", "-X", "DELETE", `repos/${repository}/git/refs/heads/${branch}`], true);
    },
  };
}
