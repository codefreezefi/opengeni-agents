#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { appendFileSync, readFileSync } from "node:fs"
import process from "node:process"
import { OpenGeni } from "@opengeni/sdk/chat"

const AGENT_KEY = "pr-review-clarity"
const COMMENT_MARKER = "<!-- opengeni-pr-review:clarity -->"
const MAX_DIFF_CHARS = 120_000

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

const eventPath = requiredEnv("GITHUB_EVENT_PATH")
const event = parseJson(readFileSync(eventPath, "utf8"), "GITHUB_EVENT_PATH")
if (!isRecord(event) || !isRecord(event.pull_request)) {
  throw new Error("GITHUB_EVENT_PATH does not contain a pull_request event")
}

const pr = event.pull_request
const repository =
  envValue("GITHUB_REPOSITORY") ??
  (isRecord(event.repository) ? stringValue(event.repository.full_name) : undefined)
if (repository === undefined) throw new Error("GITHUB_REPOSITORY is required")

const number = pr.number
const base = isRecord(pr.base) ? pr.base : {}
const head = isRecord(pr.head) ? pr.head : {}
const baseSha = stringValue(base.sha)
const headSha = stringValue(head.sha)
if (typeof number !== "number" || baseSha === undefined || headSha === undefined) {
  throw new Error("Pull request event is missing number, base sha or head sha")
}

const git = (args: string[]): string =>
  execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  }).trimEnd()

const gitDiff = (...args: string[]): string =>
  git(["diff", "--no-color", ...args, `${baseSha}...${headSha}`])

const stat = gitDiff("--stat")
let diff = gitDiff("--unified=20")
if (diff.length > MAX_DIFF_CHARS) {
  diff = `${diff.slice(0, MAX_DIFF_CHARS)}\n\n[diff truncated at ${MAX_DIFF_CHARS} characters]`
}

const title = stringValue(pr.title) ?? ""
const author = isRecord(pr.user) ? (stringValue(pr.user.login) ?? "unknown") : "unknown"
const body = stringValue(pr.body) ?? "(no description)"
const prompt = [
  `Review pull request #${number} in ${repository}.`,
  "",
  `Title: ${title}`,
  `Author: ${author}`,
  `Base: ${stringValue(base.ref) ?? "unknown"} (${baseSha})`,
  `Head: ${stringValue(head.ref) ?? "unknown"} (${headSha})`,
  `URL: ${stringValue(pr.html_url) ?? ""}`,
  "",
  "Description:",
  body,
  "",
  "Changed files:",
  stat === "" ? "(none)" : stat,
  "",
  "Diff:",
  "````diff",
  diff,
  "````",
].join("\n")

const apiKey = requiredEnv("OPENGENI_API_KEY")
const workspaceId = requiredEnv("OPENGENI_WORKSPACE_ID")
const baseUrl = envValue("OPENGENI_API_BASE_URL")

const og = new OpenGeni({
  apiKey,
  ...(baseUrl === undefined ? {} : { baseUrl }),
  source: "registration-pr-review",
})

const chat = await og.chat({
  workspaceId,
  conversation: `${AGENT_KEY}:${repository}:${number}:${headSha}`,
  create: {
    agent: AGENT_KEY,
    unattended: true,
    sandboxBackend: "none",
    agentOverrides: "reject",
    metadata: {
      repository,
      pullRequest: number,
      headSha,
    },
  },
})

const reply = await chat.send(prompt)
const raw = reply.text.trim()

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

let review: ReviewResult
try {
  review = parseReview(raw)
} catch (error) {
  console.error("Agent reply was not valid JSON:")
  console.error(raw)
  const summaryPath = envValue("GITHUB_STEP_SUMMARY")
  if (summaryPath !== undefined) {
    appendFileSync(
      summaryPath,
      `## PR review: clarity\n\nAgent reply was not valid JSON:\n\n\`\`\`\n${raw}\n\`\`\`\n`,
    )
  }
  throw error
}

const formatComment = ({ passed, findings }: ReviewResult): string => {
  const lines = [COMMENT_MARKER, "## PR review: clarity", ""]
  if (passed) {
    lines.push("No clarity findings.")
  } else if (findings.length === 0) {
    lines.push("The agent reported a clarity failure without details.")
  } else {
    lines.push(`Found ${findings.length} clarity finding${findings.length === 1 ? "" : "s"}:`)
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

const comment = formatComment(review)

console.log(JSON.stringify({ ...review, sessionId: reply.sessionId }, null, 2))

const summaryPath = envValue("GITHUB_STEP_SUMMARY")
if (summaryPath !== undefined) {
  appendFileSync(summaryPath, `${comment}\n`)
}

type ReviewComment = {
  id: number
  body: string
  user: { login: string }
}

const isReviewComment = (candidate: unknown): candidate is ReviewComment =>
  isRecord(candidate) &&
  typeof candidate.body === "string" &&
  candidate.body.includes(COMMENT_MARKER) &&
  isRecord(candidate.user) &&
  candidate.user.login === "github-actions[bot]"

const token = envValue("GITHUB_TOKEN")
if (token !== undefined) {
  const headers = {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
    "content-type": "application/json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "codefreezefi-registration-pr-review",
  }
  const issueCommentsUrl = `https://api.github.com/repos/${repository}/issues/${number}/comments`
  const commentUpdateUrl = `https://api.github.com/repos/${repository}/issues/comments`
  try {
    const listResponse = await fetch(`${issueCommentsUrl}?per_page=100`, { headers })
    if (!listResponse.ok) {
      throw new Error(`listing comments failed with HTTP ${listResponse.status}`)
    }
    const comments = parseJson(await listResponse.text(), "GitHub comments response")
    const existing = Array.isArray(comments) ? comments.find(isReviewComment) : undefined
    const response =
      existing === undefined
        ? await fetch(issueCommentsUrl, {
            method: "POST",
            headers,
            body: JSON.stringify({ body: comment }),
          })
        : await fetch(`${commentUpdateUrl}/${existing.id}`, {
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

process.exitCode = review.passed ? 0 : 1
