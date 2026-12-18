#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { dirname, resolve, sep } from "node:path"
import process from "node:process"
import { OpenGeni } from "@opengeni/sdk/chat"

const AGENT_KEY = "pr-review-improvement"
const IMPROVEMENT_MARKER = "[opengeni-improvement]"
const IMPROVEMENT_COMMENT_MARKER = "<!-- opengeni-pr-improvement -->"
const REVIEW_COMMENT_MARKER = "<!-- opengeni-pr-review:"
const MAX_ATTEMPTS = 3
const MAX_DIFF_CHARS = 100_000
const MAX_FILE_CHARS = 100_000
const MAX_TOTAL_FILE_CHARS = 200_000

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const stringValue = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined

const envValue = (name: string): string | undefined => stringValue(process.env[name])

const requiredEnv = (name: string): string => {
  const value = envValue(name)
  if (value === undefined) throw new Error(`${name} is required`)
  return value
}

const parseJson = (text: string, what: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${what} is not valid JSON`)
  }
}

const truncate = (text: string, limit: number): string =>
  text.length > limit ? `${text.slice(0, limit)}\n\n[truncated at ${limit} characters]` : text

const markdownFence = (language: string, text: string): string =>
  `\`\`\`\`${language}\n${text}\n\`\`\`\``

const appendSummary = (markdown: string): void => {
  const summaryPath = envValue("GITHUB_STEP_SUMMARY")
  if (summaryPath !== undefined) appendFileSync(summaryPath, `${markdown}\n`)
}

const git = (args: string[]): string =>
  execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  }).trimEnd()

const githubHeaders: Record<string, string> = {
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
  "user-agent": "codefreezefi-opengeni-pr-improve",
}

const githubRequest = async (
  path: string,
  options: { method?: string; body?: string } = {},
): Promise<unknown> => {
  const token = requiredEnv("GITHUB_TOKEN")
  const response = await fetch(`https://api.github.com${path}`, {
    ...(options.method === undefined ? {} : { method: options.method }),
    ...(options.body === undefined ? {} : { body: options.body }),
    headers: {
      ...githubHeaders,
      authorization: `Bearer ${token}`,
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
    },
  })
  if (!response.ok) {
    throw new Error(
      `GitHub API ${options.method ?? "GET"} ${path} failed with HTTP ${response.status}`,
    )
  }
  const text = await response.text()
  return text.trim() === "" ? undefined : parseJson(text, `GitHub response for ${path}`)
}

type ReviewComment = {
  id: number
  body: string
  user: { login: string }
}

const isBotComment = (candidate: unknown): candidate is ReviewComment =>
  isRecord(candidate) &&
  typeof candidate.id === "number" &&
  typeof candidate.body === "string" &&
  isRecord(candidate.user) &&
  candidate.user.login === "github-actions[bot]"

const eventPath = envValue("GITHUB_EVENT_PATH")
const event =
  eventPath === undefined
    ? undefined
    : parseJson(readFileSync(eventPath, "utf8"), "GITHUB_EVENT_PATH")
const eventPullRequest =
  isRecord(event) && isRecord(event.pull_request) ? event.pull_request : undefined
const eventWorkflowRun =
  isRecord(event) && isRecord(event.workflow_run) ? event.workflow_run : undefined
const eventWorkflowPr =
  eventWorkflowRun !== undefined &&
  Array.isArray(eventWorkflowRun.pull_requests) &&
  isRecord(eventWorkflowRun.pull_requests[0])
    ? eventWorkflowRun.pull_requests[0]
    : undefined

const repository =
  envValue("GITHUB_REPOSITORY") ??
  (isRecord(event) && isRecord(event.repository)
    ? stringValue(event.repository.full_name)
    : undefined)
if (repository === undefined) throw new Error("GITHUB_REPOSITORY is required")
requiredEnv("GITHUB_TOKEN")

const conclusion =
  envValue("CONCLUSION") ??
  (eventWorkflowRun === undefined ? undefined : stringValue(eventWorkflowRun.conclusion))
if (conclusion !== undefined && conclusion !== "failure") {
  console.log(`PR review run concluded with ${conclusion}; skipping improvement.`)
  appendSummary(`## PR improvement\n\nSkipped: the PR review run concluded with ${conclusion}.\n`)
  process.exit(0)
}

const parsePullNumber = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value
  if (typeof value === "string" && /^\d+$/u.test(value.trim())) {
    const parsed = Number(value.trim())
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
  }
  return undefined
}

const resolveOpenPullNumber = async (): Promise<number | undefined> => {
  const fromEnv = parsePullNumber(envValue("PR_NUMBER"))
  if (fromEnv !== undefined) return fromEnv
  const fromEvent =
    parsePullNumber(eventPullRequest?.number) ?? parsePullNumber(eventWorkflowPr?.number)
  if (fromEvent !== undefined) return fromEvent
  const headSha =
    envValue("HEAD_SHA") ??
    (eventWorkflowRun === undefined ? undefined : stringValue(eventWorkflowRun.head_sha))
  if (headSha !== undefined) {
    const pulls = await githubRequest(`/repos/${repository}/commits/${headSha}/pulls`)
    if (!Array.isArray(pulls)) return undefined
    const openPull = pulls.find(
      (candidate) =>
        isRecord(candidate) &&
        stringValue(candidate.state) === "open" &&
        parsePullNumber(candidate.number) !== undefined,
    )
    return isRecord(openPull) ? parsePullNumber(openPull.number) : undefined
  }
  const headBranch =
    envValue("HEAD_BRANCH") ??
    (eventWorkflowRun === undefined ? undefined : stringValue(eventWorkflowRun.head_branch))
  if (headBranch === undefined) return undefined
  const owner = repository.split("/")[0]
  if (owner === undefined) return undefined
  const pulls = await githubRequest(
    `/repos/${repository}/pulls?state=open&head=${encodeURIComponent(`${owner}:${headBranch}`)}`,
  )
  if (!Array.isArray(pulls)) return undefined
  const openPull = pulls.find(
    (candidate) => isRecord(candidate) && parsePullNumber(candidate.number) !== undefined,
  )
  return isRecord(openPull) ? parsePullNumber(openPull.number) : undefined
}

const number = await resolveOpenPullNumber()
if (number === undefined) {
  console.log("No open pull request found for this workflow run; skipping improvement.")
  appendSummary("## PR improvement\n\nSkipped: no open pull request matches this workflow run.\n")
  process.exit(0)
}

const upsertImprovementComment = async (comment: string): Promise<void> => {
  const commentsPath = `/repos/${repository}/issues/${number}/comments`
  const comments = await githubRequest(`${commentsPath}?per_page=100`)
  const existing = Array.isArray(comments)
    ? comments
        .filter(isBotComment)
        .find((candidate) => candidate.body.includes(IMPROVEMENT_COMMENT_MARKER))
    : undefined
  if (existing === undefined) {
    await githubRequest(commentsPath, { method: "POST", body: JSON.stringify({ body: comment }) })
  } else {
    await githubRequest(`/repos/${repository}/issues/comments/${existing.id}`, {
      method: "PATCH",
      body: JSON.stringify({ body: comment }),
    })
  }
}

const triggerReviewWorkflow = async (ref: string): Promise<void> => {
  await githubRequest(`/repos/${repository}/actions/workflows/pr-review.yaml/dispatches`, {
    method: "POST",
    body: JSON.stringify({
      ref,
      inputs: { "pr-number": String(number) },
    }),
  })
}

const pullRequest = await githubRequest(`/repos/${repository}/pulls/${number}`)
if (!isRecord(pullRequest)) throw new Error("Pull request response is not an object")
if (stringValue(pullRequest.state) !== "open") {
  console.log("Pull request is not open; skipping improvement.")
  appendSummary("## PR improvement\n\nSkipped: the pull request is not open.\n")
  process.exit(0)
}
const head = isRecord(pullRequest.head) ? pullRequest.head : {}
const base = isRecord(pullRequest.base) ? pullRequest.base : {}
const headRef = stringValue(head.ref)
const baseRef = stringValue(base.ref)
const baseSha = stringValue(base.sha)
const headSha = stringValue(head.sha)
const headRepository = isRecord(head.repo) ? stringValue(head.repo.full_name) : undefined
if (
  headRef === undefined ||
  baseRef === undefined ||
  baseSha === undefined ||
  headSha === undefined
) {
  throw new Error("Pull request is missing head or base information")
}
if (headRepository !== undefined && headRepository !== repository) {
  throw new Error("The improvement agent can only push to pull requests from this repository")
}

const currentHead = git(["rev-parse", "HEAD"])
if (currentHead !== headSha) {
  console.log(
    `Checked out commit ${currentHead} does not match current pull request head ${headSha}; skipping stale improvement run.`,
  )
  appendSummary(
    "## PR improvement\n\nSkipped: the workflow checked out a commit that is not the current pull request head.\n",
  )
  process.exit(0)
}

const baseRemoteRef = `origin/${baseRef}`
try {
  git(["rev-parse", "--verify", baseRemoteRef])
} catch {
  git(["fetch", "origin", baseRef])
}
const previousAttempts = git(["log", "--format=%s", `${baseRemoteRef}..HEAD`])
  .split("\n")
  .filter((subject) => subject.includes(IMPROVEMENT_MARKER))
const attempt = previousAttempts.length + 1
if (attempt > MAX_ATTEMPTS) {
  console.log(`Maximum of ${MAX_ATTEMPTS} improvement attempts reached; skipping.`)
  appendSummary(
    `## PR improvement\n\nSkipped: the workflow already ran ${MAX_ATTEMPTS} improvement attempts for this pull request.\n`,
  )
  await upsertImprovementComment(
    `${IMPROVEMENT_COMMENT_MARKER}\n## PR improvement\n\nStopped: the workflow reached the maximum of ${MAX_ATTEMPTS} improvement attempts.\n`,
  )
  process.exit(0)
}

const rawComments = await githubRequest(
  `/repos/${repository}/issues/${number}/comments?per_page=100`,
)
const reviewComments = Array.isArray(rawComments)
  ? rawComments
      .filter(isBotComment)
      .map((candidate) => candidate.body)
      .filter((body) => body.includes(REVIEW_COMMENT_MARKER))
  : []
const findingComments = reviewComments.filter(
  (body) => body.includes("Found ") || body.includes("The agent reported"),
)
if (findingComments.length === 0) {
  console.log("No review findings found; nothing to improve.")
  appendSummary("## PR improvement\n\nNo review findings found; nothing to improve.\n")
  process.exit(0)
}

const referencedFiles = [
  ...new Set(
    findingComments.flatMap((comment) =>
      [...comment.matchAll(/^### \d+\.\s+`([^`]+)`/gmu)].map((match) => match[1].trim()),
    ),
  ),
].filter((path) => path !== "")

const gitDiff = (...args: string[]): string =>
  git(["diff", "--no-color", ...args, `${baseSha}...${headSha}`])
const stat = gitDiff("--stat")
const diff = truncate(gitDiff("--unified=20"), MAX_DIFF_CHARS)
const changedFiles = gitDiff("--name-only")
  .split("\n")
  .map((path) => path.trim())
  .filter((path) => path !== "")

const skippedFile = (path: string): boolean =>
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|composer\.lock|Gemfile\.lock)$/u.test(
    path,
  ) || /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|woff2?|ttf|eot|mp[34]|mov|avi|class|jar)$/iu.test(path)

const fileSections: string[] = []
let totalFileChars = 0
for (const path of [...new Set([...referencedFiles, ...changedFiles])]) {
  if (skippedFile(path) || path.startsWith("/") || path.split("/").includes("..")) continue
  if (!existsSync(path) || !statSync(path).isFile()) continue
  const content = readFileSync(path, "utf8")
  if (content.includes("\u0000")) continue
  const remaining = MAX_TOTAL_FILE_CHARS - totalFileChars
  if (remaining <= 0) break
  const captured = truncate(content, Math.min(MAX_FILE_CHARS, remaining))
  fileSections.push(`### ${path}\n\n${markdownFence("", captured)}`)
  totalFileChars += captured.length
}

const title = stringValue(pullRequest.title) ?? ""
const author = isRecord(pullRequest.user)
  ? (stringValue(pullRequest.user.login) ?? "unknown")
  : "unknown"
const body = stringValue(pullRequest.body) ?? "(no description)"
const prompt = [
  `Fix the PR review findings for pull request #${number} in ${repository}.`,
  "",
  `Title: ${title}`,
  `Author: ${author}`,
  `Base: ${baseRef} (${baseSha})`,
  `Head: ${headRef} (${headSha})`,
  `URL: ${stringValue(pullRequest.html_url) ?? ""}`,
  "",
  "Description:",
  body,
  "",
  "Review findings:",
  findingComments.join("\n\n---\n\n"),
  "",
  "Changed files:",
  stat === "" ? "(none)" : stat,
  "",
  "Diff:",
  markdownFence("diff", diff),
  "",
  "Current file contents:",
  fileSections.length === 0 ? "(none)" : fileSections.join("\n\n"),
].join("\n")

const apiKey = requiredEnv("OPENGENI_API_KEY")
const workspaceId = requiredEnv("OPENGENI_WORKSPACE_ID")
const baseUrl = envValue("OPENGENI_API_BASE_URL")
const og = new OpenGeni({
  apiKey,
  ...(baseUrl === undefined ? {} : { baseUrl }),
  source: "opengeni-pr-improve",
})

const chat = await og.chat({
  workspaceId,
  conversation: `${AGENT_KEY}:${repository}:${number}:${headSha}:attempt-${attempt}`,
  create: {
    agent: AGENT_KEY,
    unattended: true,
    sandboxBackend: "none",
    agentOverrides: "reject",
    metadata: {
      repository,
      pullRequest: number,
      headSha,
      attempt,
    },
  },
})

const reply = await chat.send(prompt)
const raw = reply.text.trim()
const extractJsonObject = (text: string): string => /\{[\s\S]*\}/.exec(text)?.[0] ?? text.trim()

type FileChange = { path: string; content: string }
type ImprovementResult = { summary: string; changes: FileChange[] }

const parseImprovement = (text: string): ImprovementResult => {
  const parsed = parseJson(extractJsonObject(text), "Agent reply")
  if (!isRecord(parsed)) throw new Error("Agent reply is not a JSON object")
  if (!Array.isArray(parsed.changes)) throw new Error("Agent reply is missing changes")
  const changes = parsed.changes.map((item) => {
    if (!isRecord(item)) throw new Error("Agent change is not an object")
    const path = stringValue(item.path)
    const content = typeof item.content === "string" ? item.content : undefined
    if (path === undefined || content === undefined) {
      throw new Error("Agent change needs path and content")
    }
    return { path, content }
  })
  return { summary: stringValue(parsed.summary) ?? "", changes }
}

let improvement: ImprovementResult
try {
  improvement = parseImprovement(raw)
} catch (error) {
  console.error(`[${AGENT_KEY}] Agent reply was not valid improvement JSON:`)
  console.error(raw)
  appendSummary(
    `## PR improvement\n\nAgent reply was not valid JSON:\n\n${markdownFence("", raw)}\n`,
  )
  throw error
}

const repositoryRoot = process.cwd()
const resolvedChanges = improvement.changes.map((change) => {
  const relative = change.path.replace(/\\/gu, "/")
  if (relative.startsWith("/") || relative.split("/").includes("..")) {
    throw new Error(`Unsafe change path: ${change.path}`)
  }
  const fullPath = resolve(repositoryRoot, relative)
  if (!fullPath.startsWith(`${repositoryRoot}${sep}`)) {
    throw new Error(`Change path escapes the repository: ${change.path}`)
  }
  return { relative, fullPath, content: change.content }
})

for (const change of resolvedChanges) {
  mkdirSync(dirname(change.fullPath), { recursive: true })
  writeFileSync(change.fullPath, change.content, "utf8")
}

const changedPaths = resolvedChanges.map((change) => change.relative)
if (changedPaths.length === 0 || git(["status", "--porcelain"]) === "") {
  console.log("The improvement agent made no changes.")
  appendSummary("## PR improvement\n\nThe improvement agent made no changes.\n")
  await upsertImprovementComment(
    `${IMPROVEMENT_COMMENT_MARKER}\n## PR improvement\n\nThe improvement agent made no changes on attempt ${attempt}.\n`,
  )
  process.exit(1)
}

git(["add", "--", ...changedPaths])
git([
  "-c",
  "user.name=opengeni-improvement[bot]",
  "-c",
  "user.email=41898282+github-actions[bot]@users.noreply.github.com",
  "commit",
  "-m",
  `chore: apply PR review fixes (attempt ${attempt}) ${IMPROVEMENT_MARKER}`,
])
git(["push", "origin", `HEAD:${headRef}`])
await triggerReviewWorkflow(headRef)

const summary = improvement.summary === "" ? "(no summary)" : improvement.summary
console.log(
  JSON.stringify({ attempt, summary, files: changedPaths, sessionId: reply.sessionId }, null, 2),
)
appendSummary(
  `## PR improvement (attempt ${attempt})\n\n${summary}\n\nChanged files:\n\n${changedPaths.map((path) => `- \`${path}\``).join("\n")}\n`,
)
await upsertImprovementComment(
  `${IMPROVEMENT_COMMENT_MARKER}\n## PR improvement (attempt ${attempt})\n\n${summary}\n\nChanged files:\n\n${changedPaths.map((path) => `- \`${path}\``).join("\n")}\n`,
)
