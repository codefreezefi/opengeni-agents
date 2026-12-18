# Four review agents and one improvement bot

The final setup gives every pull request four independent review checks and one optional improvement bot:

- `clarity`
- `documentation`
- `security`
- `test-coverage`
- `@codefreeze-geni` on demand

The first four checks are Opengeni agents that live in
[`codefreezefi/opengeni-agents`](https://github.com/codefreezefi/opengeni-agents/tree/saga/.opengeni/agents).
The fifth is a separate Opengeni improvement agent, driven by a [`codefreeze-geni` GitHub App](https://github.com/codefreezefi/opengeni-agents/blob/saga/README.md#create-the-codefreeze-geni-github-app)
that pushes commits to the pull request branch without using a personal account.

## How the pieces fit together

- `src/pr-review.ts` runs one or more review agents and reports their JSON verdicts:
  [runner](https://github.com/codefreezefi/opengeni-agents/blob/saga/src/pr-review.ts)
- `src/pr-improve.ts` reads the review comments, builds a context prompt, asks the improvement agent for fixes, and creates one commit per finding:
  [runner](https://github.com/codefreezefi/opengeni-agents/blob/saga/src/pr-improve.ts)
- `pr-review.yaml` runs each review agent as its own GitHub Actions check:
  [workflow](https://github.com/codefreezefi/registration/blob/saga/.github/workflows/pr-review.yaml)
- `pr-improvement.yaml` runs the improvement agent after a failed review:
  [workflow](https://github.com/codefreezefi/registration/blob/saga/.github/workflows/pr-improvement.yaml)
- `geni-command.yaml` handles the `@codefreeze-geni` comment command:
  [workflow](https://github.com/codefreezefi/registration/blob/saga/.github/workflows/geni-command.yaml)
- `create-geni-token/action.yml` creates the GitHub App installation token:
  [action](https://github.com/codefreezefi/registration/blob/saga/.github/actions/create-geni-token/action.yml)
- `geni-improve/action.yml` wires the runner into the workflow:
  [action](https://github.com/codefreezefi/registration/blob/saga/.github/actions/geni-improve/action.yml)

## What the checks do

`pr-review.yaml` runs each agent separately. Each agent gets only the context it needs:

- the pull request description and diff
- the files it should read
- the dependency report for security
- relevant existing tests for test coverage

GitHub then reports one check per agent. A pull request does not pass or fail as one monolithic result; it fails on the checks that need attention and remains green on the ones that do not.

## What the improvement agent does

When a review fails, `pr-improvement.yaml` runs the improvement agent. It reads the failed review comments, the PR description, the diff, and the affected files, then asks the Opengeni improvement agent for fixes:

1. Collect the review comments and the files they mention.
2. Build one prompt per improvement run.
3. Ask the Opengeni agent for file replacements.
4. Commit each fix separately.
5. Push the commits with the GitHub App token.
6. Trigger a new review run if needed.

The workflow limits automatic improvements to three attempts per pull request. A comment can request another run explicitly:

```text
@codefreeze-geni address the PR comments
```

The text after the mention is passed directly to the agent, so the instruction can be arbitrary:

```text
@codefreeze-geni focus only on the tests
```

## Why the bot is useful

The workflow is not “AI writes code and we all look the other way.” The interesting part is that the agent is one part of the loop:

- Opengeni owns the model and the workspace.
- The runner owns the prompt, commit messages, and limits.
- GitHub owns the permissions, status checks, and pull request metadata.
- The `codefreeze-geni` App owns the bot identity.

That division keeps the setup auditable. The agent never sees a long-lived personal token, the runner never sends arbitrary commits straight to the default branch, and GitHub Actions still records exactly what happened.

## Where the code lives

All of the moving parts are in two repositories:

- Agent definitions and runner:
  [`codefreezefi/opengeni-agents`](https://github.com/codefreezefi/opengeni-agents/tree/saga)
- Workflow glue and GitHub Actions metadata:
  [`codefreezefi/registration`](https://github.com/codefreezefi/registration/tree/saga)

The package is published as
[`@codefreezefi/opengeni-agents`](https://github.com/orgs/codefreezefi/packages/npm/package/opengeni-agents).
The review and improvement workflows install that package directly from GitHub Packages, so the same code can run in multiple repositories without duplicating the agent code.

## Final shape

One repository defines the agents and the review logic. Another repository defines how they plug into GitHub Actions. The bot is a private GitHub App, the checks are explicit, and the agent code is still ordinary TypeScript. That is the whole architecture.
