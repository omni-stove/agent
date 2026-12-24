import type { RequestOpenDeps } from "./request-open";

const notUsed = async (): Promise<never> => {
	throw new Error("not used in these tests");
};

/**
 * What `requestTool` needs for `open` alone, in a channel bound to a repo, for the tests of `request`: no other
 * thread has a request on the repo, recording the thread's new request succeeds, and reading a material or a file
 * fails the test.
 *
 * @example
 *   requestTool({ ...deps, ...OPEN_DEPS });
 */
export const OPEN_DEPS = {
	directory: { async link() {} },
	reader: { read: notUsed },
	files: { download: notUsed },
	threadId: "slack:C1:1.0",
	threadUrl: "https://example.slack.com/archives/C1/p1",
	requests: { recentRequests: async () => [] },
	unbound: null,
} satisfies Pick<
	RequestOpenDeps,
	| "directory"
	| "reader"
	| "files"
	| "threadId"
	| "threadUrl"
	| "requests"
	| "unbound"
>;
