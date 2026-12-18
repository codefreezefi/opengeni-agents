#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process"
import { appendFileSync, existsSync, readFileSync } from "node:fs"
import { basename } from "node:path"
import process from "node:process"
import { OpenGeni } from "@opengeni/sdk/chat"

const REVIEW_AGENTS = [
  { key: "pr-review-clarity", check: "clarity", label: "clarity" },
  { key: "pr-review-documentation", check: "documentation", label: "documentation" },
  { key: "pr-review-security", check: "security", label: "security" },
  { key: "pr-review-test-coverage", check: "test-coverage", label: "test coverage" },
  { key: "pr-review-domain-rules", check: "domain-rules", label: "domain rules" },
] as const

type ReviewAgent = (typeof REVIEW_AGENTS)[number]

const MAX_DIFF_CHARS = 120_000
const MAX_CONTEXT_CHARS = 40_000
const MAX_REPORT_CHARS = 40_000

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

const parseAgentSelection = (args: string[]): ReviewAgent[] => {
  const names: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (argument === "--agents") {
      const value = args[index + 1]
      if (value === undefined) throw new Error("--agents needs a value")
      names.push(...value.split(","))
      index += 1
    } else if (argument.startsWith("--agents=")) {
      names.push(...argument.slice("--agents=".length).split(","))
    } else {
      names.push(argument)
    }
  }
  const requested = names.map((name) => name.trim()).filter((name) => name !== "")
  if (requested.length === 0) return [...REVIEW_AGENTS]
  const selected = requested.map((name) => {
    const agent = REVIEW_AGENTS.find(
      (candidate) => candidate.key === name || candidate.check === name,
    )
    if (agent === undefined) {
      throw new Error(
        `Unknown agent '${name}'. Choose one of: ${REVIEW_AGENTS.map((candidate) => candidate.check).join(", ")}.`,
      )
    }
    return agent
  })
  return [...new Set(selected)]
}

const markdownFence = (language: string, text: string): string =>
  `\`\`\`\`${language}\n${text}\n\`\`\`\``

const eventPath = envValue("GITHUB_EVENT_PATH")
const event =
  eventPath === undefined
    ? undefined
    : parseJson(readFileSync(eventPath, "utf8"), "GITHUB_EVENT_PATH")
const eventPullRequest =
  isRecord(event) && isRecord(event.pull_request) ? event.pull_request : undefined
const repository =
  envValue("GITHUB_REPOSITORY") ??
  (isRecord(event) && isRecord(event.repository)
    ? stringValue(event.repository.full_name)
    : undefined)
if (repository === undefined) throw new Error("GITHUB_REPOSITORY is required")

const githubRequest = async (path: string): Promise<unknown> => {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${requiredEnv("GITHUB_TOKEN")}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "codefreezefi-opengeni-pr-review",
    },
  })
  if (!response.ok) {
    throw new Error(`GitHub API GET ${path} failed with HTTP ${response.status}`)
  }
  const text = await response.text()
  return text.trim() === "" ? undefined : parseJson(text, `GitHub response for ${path}`)
}

const parsePullNumber = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value
  if (typeof value === "string" && /^\d+$/u.test(value.trim())) {
    const parsed = Number(value.trim())
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
  }
  return undefined
}

let number: number
let pr: Record<string, unknown>
if (eventPullRequest !== undefined) {
  const eventNumber = parsePullNumber(eventPullRequest.number)
  if (eventNumber === undefined) throw new Error("Pull request event is missing number")
  number = eventNumber
  pr = eventPullRequest
} else {
  const envNumber = parsePullNumber(envValue("PR_NUMBER"))
  if (envNumber === undefined) {
    throw new Error("PR_NUMBER is required when the event is not a pull_request event")
  }
  number = envNumber
  const fetched = await githubRequest(`/repos/${repository}/pulls/${number}`)
  if (!isRecord(fetched)) throw new Error("Pull request response is not an object")
  pr = fetched
}

const base = isRecord(pr.base) ? pr.base : {}
const head = isRecord(pr.head) ? pr.head : {}
const baseSha = stringValue(base.sha)
const headSha = stringValue(head.sha)
if (baseSha === undefined || headSha === undefined) {
  throw new Error("Pull request is missing base sha or head sha")
}
const baseRef = stringValue(base.ref) ?? "unknown"
const headRef = stringValue(head.ref) ?? "unknown"
const title = stringValue(pr.title) ?? ""
const author = isRecord(pr.user) ? (stringValue(pr.user.login) ?? "unknown") : "unknown"
const body = stringValue(pr.body) ?? "(no description)"
const url = stringValue(pr.html_url) ?? ""

const git = (args: string[]): string =>
  execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  }).trimEnd()

const gitDiff = (...args: string[]): string =>
  git(["diff", "--no-color", ...args, `${baseSha}...${headSha}`])

const stat = gitDiff("--stat")
const diff = truncate(gitDiff("--unified=20"), MAX_DIFF_CHARS)
const changedFiles = gitDiff("--name-only")
  .split("\n")
  .map((path) => path.trim())
  .filter((path) => path !== "")

const basePrompt = [
  `Review pull request #${number} in ${repository}.`,
  "",
  `Title: ${title}`,
  `Author: ${author}`,
  `Base: ${baseRef} (${baseSha})`,
  `Head: ${headRef} (${headSha})`,
  `URL: ${url}`,
  "",
  "Description:",
  body,
  "",
  "Changed files:",
  stat === "" ? "(none)" : stat,
  "",
  "Diff:",
  markdownFence("diff", diff),
].join("\n")

const readOptionalFile = (path: string): string | undefined => {
  if (!existsSync(path)) return undefined
  try {
    return stringValue(readFileSync(path, "utf8"))
  } catch {
    return undefined
  }
}

const dependencyReport = (): string | undefined => {
  if (!existsSync("package.json")) return undefined
  const result = spawnSync("npm", ["outdated", "--json"], {
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 5 * 1024 * 1024,
  })
  const stdout = result.stdout.trim()
  if (stdout !== "") return truncate(stdout, MAX_REPORT_CHARS)
  return result.status === 0 ? "{}" : undefined
}

const RULES_DOCUMENT_CANDIDATES = [
  "docs/rules.md",
  "RULES.md",
  "docs/RULES.md",
  "docs/business-rules.md",
  "docs/domain-rules.md",
] as const

type RulesDocument = { path: string; content: string }

const rulesDocumentContext = (): RulesDocument | undefined => {
  const configured = envValue("RULES_DOCUMENT")
  const candidates = configured === undefined ? [...RULES_DOCUMENT_CANDIDATES] : [configured]
  for (const path of candidates) {
    const content = readOptionalFile(path)
    if (content !== undefined) return { path, content }
  }
  return undefined
}

const isTestFile = (path: string): boolean =>
  /(^|\/)(__tests__|tests?)\//u.test(path) || /\.(test|spec)\.[^/]+$/u.test(path)

const existingTestsContext = (): string | undefined => {
  const stems = [
    ...new Set(
      changedFiles
        .filter((path) => !isTestFile(path))
        .map((path) =>
          basename(path)
            .replace(/\.[^.]+$/u, "")
            .toLowerCase(),
        )
        .filter((stem) => stem !== ""),
    ),
  ]
  if (stems.length === 0) return undefined
  const testFiles = git(["ls-files"])
    .split("\n")
    .filter((path) => path !== "" && isTestFile(path))
    .filter((path) => stems.some((stem) => path.toLowerCase().includes(stem)))
  const sections: string[] = []
  let total = 0
  for (const path of testFiles.slice(0, 10)) {
    const content = readOptionalFile(path)
    if (content === undefined) continue
    const section = `### ${path}\n\n${markdownFence("", content)}`
    if (total + section.length > MAX_CONTEXT_CHARS) break
    sections.push(section)
    total += section.length
  }
  if (sections.length === 0) return undefined
  return `Existing test files for the changed modules:\n\n${sections.join("\n\n")}`
}

const selectAgents = parseAgentSelection(process.argv.slice(2))
const wantsCheck = (check: string): boolean => selectAgents.some((agent) => agent.check === check)
const contexts = {
  readme: wantsCheck("documentation") ? readOptionalFile("README.md") : undefined,
  dependencyReport: wantsCheck("security") ? dependencyReport() : undefined,
  existingTests: wantsCheck("test-coverage") ? existingTestsContext() : undefined,
  rulesDocument: wantsCheck("domain-rules") ? rulesDocumentContext() : undefined,
}

const buildPrompt = (agent: ReviewAgent): string => {
  const sections = [basePrompt]
  if (agent.check === "documentation") {
    sections.push(
      contexts.readme === undefined
        ? "Current README.md: the repository has no README.md."
        : `Current README.md after the change:\n\n${markdownFence("markdown", truncate(contexts.readme, MAX_CONTEXT_CHARS))}`,
    )
  }
  if (agent.check === "security") {
    sections.push(
      contexts.dependencyReport === undefined
        ? "Dependency report: not available (npm outdated --json could not run)."
        : `Dependency report (npm outdated --json):\n\n${markdownFence("json", contexts.dependencyReport)}`,
    )
  }
  if (agent.check === "test-coverage") {
    sections.push(
      contexts.existingTests ?? "Existing test files for the changed modules: none found.",
    )
  }
  if (agent.check === "domain-rules") {
    sections.push(
      contexts.rulesDocument === undefined
        ? "Rules document: not found. The repository has no business and domain rules document."
        : `Business and domain rules from ${contexts.rulesDocument.path}:\n\n${markdownFence(
            "markdown",
            truncate(contexts.rulesDocument.content, MAX_CONTEXT_CHARS),
          )}`,
    )
  }
  return sections.join("\n\n")
}

type ReviewFinding = {
  file: string
  line: number | string
  problem: string
  fix: string
}

type ReviewResult = {
  passed: boolean
  findings: ReviewFinding[]
}

const parseFinding = (value: unknown): ReviewFinding => {
  const finding = isRecord(value) ? value : {}
  const line = finding.line
  return {
    file: stringValue(finding.file) ?? "unknown",
    line: typeof line === "number" || typeof line === "string" ? line : "?",
    problem: stringValue(finding.problem) ?? "",
    fix: stringValue(finding.fix) ?? "",
  }
}

// The agent may wrap its JSON in prose or a code fence.
const extractJsonObject = (text: string): string => /\{[\s\S]*\}/.exec(text)?.[0] ?? text.trim()

const parseReview = (text: string): ReviewResult => {
  const parsed = parseJson(extractJsonObject(text), "Agent reply")
  if (!isRecord(parsed)) throw new Error("Agent reply is not a JSON object")
  const findings = Array.isArray(parsed.findings) ? parsed.findings.map(parseFinding) : []
  return {
    passed: parsed.pass === true && findings.length === 0,
    findings,
  }
}

const formatComment = (agent: ReviewAgent, { passed, findings }: ReviewResult): string => {
  const lines = [`<!-- opengeni-pr-review:${agent.check} -->`, `## PR review: ${agent.label}`, ""]
  if (passed) {
    lines.push(`No ${agent.label} findings.`)
  } else if (findings.length === 0) {
    lines.push(`The agent reported a ${agent.label} failure without details.`)
  } else {
    lines.push(
      `Found ${findings.length} ${agent.label} finding${findings.length === 1 ? "" : "s"}:`,
    )
    for (const [index, finding] of findings.entries()) {
      lines.push(
        "",
        `### ${index + 1}. \`${finding.file}\` line ${finding.line}`,
        "",
        `**Problem:** ${finding.problem}`,
        "",
        `**Fix:** ${finding.fix}`,
      )
    }
  }
  return `${lines.join("\n")}\n`
}

const appendSummary = (markdown: string): void => {
  const summaryPath = envValue("GITHUB_STEP_SUMMARY")
  if (summaryPath !== undefined) appendFileSync(summaryPath, `${markdown}\n`)
}

type ReviewComment = {
  id: number
  body: string
  user: { login: string }
}

const isReviewComment = (marker: string) => {
  return (candidate: unknown): candidate is ReviewComment =>
    isRecord(candidate) &&
    typeof candidate.body === "string" &&
    candidate.body.includes(marker) &&
    isRecord(candidate.user) &&
    candidate.user.login === "github-actions[bot]"
}

const commentHeaders = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  accept: "application/vnd.github+json",
  "content-type": "application/json",
  "x-github-api-version": "2022-11-28",
  "user-agent": "codefreezefi-opengeni-pr-review",
})

const issueCommentsUrl = (): string =>
  `https://api.github.com/repos/${repository}/issues/${number}/comments`
const commentUpdateUrl = (): string => `https://api.github.com/repos/${repository}/issues/comments`

const findReviewComment = async (
  marker: string,
  headers: Record<string, string>,
): Promise<ReviewComment | undefined> => {
  const listResponse = await fetch(`${issueCommentsUrl()}?per_page=100`, { headers })
  if (!listResponse.ok) {
    throw new Error(`listing comments failed with HTTP ${listResponse.status}`)
  }
  const comments = parseJson(await listResponse.text(), "GitHub comments response")
  return Array.isArray(comments) ? comments.find(isReviewComment(marker)) : undefined
}

const upsertComment = async (marker: string, comment: string): Promise<void> => {
  const token = envValue("GITHUB_TOKEN")
  if (token === undefined) return
  const headers = commentHeaders(token)
  try {
    const existing = await findReviewComment(marker, headers)
    const response =
      existing === undefined
        ? await fetch(issueCommentsUrl(), {
            method: "POST",
            headers,
            body: JSON.stringify({ body: comment }),
          })
        : await fetch(`${commentUpdateUrl()}/${existing.id}`, {
            method: "PATCH",
            headers,
            body: JSON.stringify({ body: comment }),
          })
    if (!response.ok) {
      throw new Error(`saving the comment failed with HTTP ${response.status}`)
    }
  } catch (error) {
    console.warn(
      `Could not post the PR comment: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

const clearComment = async (marker: string): Promise<void> => {
  const token = envValue("GITHUB_TOKEN")
  if (token === undefined) return
  const headers = commentHeaders(token)
  try {
    const existing = await findReviewComment(marker, headers)
    if (existing === undefined) return
    const response = await fetch(`${commentUpdateUrl()}/${existing.id}`, {
      method: "DELETE",
      headers,
    })
    if (!response.ok) {
      throw new Error(`deleting the comment failed with HTTP ${response.status}`)
    }
  } catch (error) {
    console.warn(
      `Could not clear the PR comment: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

const apiKey = requiredEnv("OPENGENI_API_KEY")
const workspaceId = requiredEnv("OPENGENI_WORKSPACE_ID")
const baseUrl = envValue("OPENGENI_API_BASE_URL")

const og = new OpenGeni({
  apiKey,
  ...(baseUrl === undefined ? {} : { baseUrl }),
  source: "opengeni-pr-review",
})

const settled = await Promise.allSettled(
  selectAgents.map(async (agent) => {
    const chat = await og.chat({
      workspaceId,
      conversation: `${agent.key}:${repository}:${number}:${headSha}`,
      create: {
        agent: agent.key,
        unattended: true,
        sandboxBackend: "none",
        agentOverrides: "reject",
        metadata: {
          repository,
          pullRequest: number,
          headSha,
          check: agent.check,
        },
      },
    })
    const reply = await chat.send(buildPrompt(agent))
    return { agent, reply, raw: reply.text.trim() }
  }),
)

type FailedResult = { failed: boolean }
const failedResults: FailedResult[] = []

for (const [index, outcome] of settled.entries()) {
  const agent = selectAgents[index]
  if (outcome.status === "rejected") {
    failedResults.push({ failed: true })
    console.error(`[${agent.check}] Agent run failed:`)
    console.error(outcome.reason)
    appendSummary(
      `## PR review: ${agent.label}\n\nAgent run failed:\n\n${markdownFence("", String(outcome.reason))}\n`,
    )
    continue
  }

  const { reply, raw } = outcome.value
  let review: ReviewResult
  try {
    review = parseReview(raw)
  } catch (error) {
    failedResults.push({ failed: true })
    console.error(`[${agent.check}] Agent reply was not valid JSON:`)
    console.error(raw)
    appendSummary(
      `## PR review: ${agent.label}\n\nAgent reply was not valid JSON:\n\n${markdownFence("", raw)}\n`,
    )
    console.error(error)
    continue
  }

  console.log(
    JSON.stringify(
      { check: agent.check, agent: agent.key, ...review, sessionId: reply.sessionId },
      null,
      2,
    ),
  )
  const markdown = formatComment(agent, review)
  appendSummary(markdown)
  const marker = `<!-- opengeni-pr-review:${agent.check} -->`
  if (review.passed) {
    await clearComment(marker)
  } else {
    await upsertComment(marker, markdown)
  }
  if (!review.passed) failedResults.push({ failed: true })
}

process.exitCode = failedResults.length > 0 ? 1 : 0
