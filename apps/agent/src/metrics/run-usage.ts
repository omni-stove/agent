import type { GitHubClient } from "../github/client";
import { readZipEntry } from "../github/zip";
import type { AgentUsage } from "../planner/types";
import { parseAgentUsage } from "../planner/validate";
import type { RepoName } from "../types";

/** The artifact issue-worker.yml uploads its agent's usage in, and the file in it. */
export const USAGE_ARTIFACT = "agent-usage";
const USAGE_FILE = "usage.json";

/** What {@link readRunUsage} reads from GitHub. */
export type RunArtifacts = Pick<
	GitHubClient,
	"listRunArtifacts" | "downloadArtifact"
>;

/**
 * Reads the usage an attempt of a workflow run spent, from the `agent-usage` artifact the run uploaded
 * (issue-worker.yml's "Upload usage"), as GitHub keeps a reusable workflow's outputs out of reach of anything
 * outside the calling run.
 *
 * An artifact uploaded before `attemptStartedAt` is an earlier attempt's, which a re-run keeps listing under the
 * same run, so it is not taken; of the rest the newest is.
 *
 * @param run The run and when the attempt to read started (Unix epoch milliseconds; `null` takes the newest
 *   artifact of any attempt).
 * @returns The usage, or `null` when the attempt uploaded none (its agent never ran, or the artifact expired).
 * @throws If GitHub fails, or the artifact holds no `usage.json` matching agent-usage.schema.json.
 */
export async function readRunUsage(
	github: RunArtifacts,
	run: { repo: RepoName; runId: string; attemptStartedAt: number | null },
): Promise<AgentUsage | null> {
	const artifacts = await github.listRunArtifacts({
		repo: run.repo,
		runId: run.runId,
		name: USAGE_ARTIFACT,
	});
	const candidates = artifacts.filter(
		(artifact) =>
			artifact.name === USAGE_ARTIFACT &&
			!artifact.expired &&
			(run.attemptStartedAt === null ||
				artifact.createdAt >= run.attemptStartedAt),
	);
	if (candidates.length === 0) {
		return null;
	}
	const newest = candidates.reduce((a, b) =>
		b.createdAt > a.createdAt ? b : a,
	);
	const zip = await github.downloadArtifact({
		repo: run.repo,
		artifactId: newest.id,
	});
	const file = await readZipEntry(zip, USAGE_FILE);
	if (file === null) {
		throw new Error(
			`artifact ${newest.id} (${USAGE_ARTIFACT}) has no ${USAGE_FILE}`,
		);
	}
	const parsed = parseAgentUsage(JSON.parse(new TextDecoder().decode(file)));
	if (!parsed.ok) {
		throw new Error(
			`${USAGE_FILE} of artifact ${newest.id} does not match agent-usage.schema.json: ${parsed.errors.join("; ")}`,
		);
	}
	return parsed.usage;
}
