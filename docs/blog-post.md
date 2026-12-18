# A simple software factory with OpenGeni and Melious on GitHub Actions

The final system is deliberately small:

- GitHub Actions owns the workflow.
- OpenGeni owns the agents.
- Melious hosts the models.
- A private GitHub App named `codefreeze-geni` owns the bot identity.

Together they produce four independent review checks and one optional improvement pass on every pull request.

## One repository for all checks

The design keeps every agent definition and both runner scripts in one repository,
[`codefreezefi/opengeni-agents`](https://github.com/codefreezefi/opengeni-agents).

That single source of truth makes the whole setup reusable without making it a
monolith:

- Every repository in the organization can opt in to the exact checks it wants by installing the shared package and listing the checks in its workflow.
- `registration` opts in to all four review checks today.
- A repository that only needs some of them can choose a smaller subset without copying any agent code.
- The improvement flow stays centrally managed in the same package, so the output shape, the commit-per-finding rule, and the three-attempt limit are consistent everywhere.

In other words, the checks are central, but each repository can choose how much of the system it wants to turn on.

## What the factory builds

Every pull request starts with four Opengeni review agents:

- `clarity`
- `documentation`
- `security`
- `test-coverage`

Each one reports a dedicated GitHub check. A pull request does not pass or fail as one anonymous blob; it fails on the specific check that needs attention and stays green on the ones that do not.

If a review fails, OpenGeni also runs a fifth agent, `pr-review-improvement`, with the review comments, the pull request description, the diff, and the affected files. That agent asks Melious-hosted GLM 5.3 for the smallest set of changes that addresses the findings, and the runner turns those changes into one commit per finding.

## Where the pieces live

The agent definitions and the two runners live in `codefreezefi/opengeni-agents`:

- [`src/pr-review.ts`](https://github.com/codefreezefi/opengeni-agents/blob/saga/src/pr-review.ts)
- [`src/pr-improve.ts`](https://github.com/codefreezefi/opengeni-agents/blob/saga/src/pr-improve.ts)
- [`.opengeni/agents`](https://github.com/codefreezefi/opengeni-agents/tree/saga/.opengeni/agents)

The GitHub Actions glue lives in `codefreezefi/registration`:

- [`pr-review.yaml`](https://github.com/codefreezefi/registration/blob/saga/.github/workflows/pr-review.yaml)
- [`pr-improvement.yaml`](https://github.com/codefreezefi/registration/blob/saga/.github/workflows/pr-improvement.yaml)
- [`geni-command.yaml`](https://github.com/codefreezefi/registration/blob/saga/.github/workflows/geni-command.yaml)
- [`create-geni-token`](https://github.com/codefreezefi/registration/blob/saga/.github/actions/create-geni-token/action.yml)
- [`geni-improve`](https://github.com/codefreezefi/registration/blob/saga/.github/actions/geni-improve/action.yml)

The package itself is [`@codefreezefi/opengeni-agents`](https://github.com/orgs/codefreezefi/packages/npm/package/opengeni-agents), published to GitHub Packages.

## How the review step works

The workflow runs each review agent separately. A pull request gets four GitHub checks, not one combined verdict. This is where OpenGeni and Melious divide the work:

- OpenGeni formats the prompts and turns each agent’s reply into structured JSON.
- Melious provides the model behind each agent.
- GitHub Actions posts the results as native checks.

Because the contract is plain JSON, the `src/pr-review.ts` runner can create the same checks every time and the agent YAML files remain ordinary, reviewable source code.

## How the improvement step works

When a review fails, `pr-improvement.yaml` runs the improvement agent. The relevant inputs are already on the pull request:

- the failed agent comments
- the changed files
- the current file contents
- the open review findings
- the PR title and description

The improvement agent then returns one fix per finding. The runner turns each fix into its own commit, so the history stays inspectable and a bad fix can be reverted in isolation.

The automatic loop is capped at three improvement attempts. The command workflow exposes an explicit fourth path:

```text
@codefreeze-geni focus only on the tests
```

The words after the mention are passed directly to the improvement agent. Unlike a shell command, the instruction is interpreter-agnostic; like a shell command, it is still bounded by the workflow and the repository.

## The bot identity

A private GitHub App named `codefreeze-geni` signs the commits and commands the workflow. Its credentials live as organization-level Actions secrets, and the token is created by
[`create-geni-token`](https://github.com/codefreezefi/registration/blob/saga/.github/actions/create-geni-token/action.yml)
in the same job that consumes it. The App token is short-lived, scoped to the repository, and never persisted across jobs.

The bot account is not a personal access token and not a user-owned credential. It is an App with its own permissions and its own identity, so the workflow’s writes are auditable as machine actions rather than as some particular person.

## Why this is a factory

The setup is a factory because each stage is explicit and reviewable:

1. OpenGeni defines the agents.
2. Melious runs the models.
3. GitHub Actions wires the checkpoints into the pull request lifecycle.
4. The bot turns accepted agent output into commits.
5. The repository keeps the whole process in plain, linkable source files.

No single component hides the others. The agent definitions are YAML, the runners are TypeScript, the workflow is ordinary GitHub Actions markup, and the model hosting is isolated behind OpenGeni’s API. That separation is what keeps the factory simple.

## Source code

The full implementation lives in two repositories:

- Agents and runners:
  [`codefreezefi/opengeni-agents`](https://github.com/codefreezefi/opengeni-agents)
- Workflows and GitHub Actions glue:
  [`codefreezefi/registration`](https://github.com/codefreezefi/registration)

If you want to see how the pieces are connected, start with
[`src/pr-review.ts`](https://github.com/codefreezefi/opengeni-agents/blob/saga/src/pr-review.ts)
and
[`src/pr-improve.ts`](https://github.com/codefreezefi/opengeni-agents/blob/saga/src/pr-improve.ts),
then follow the workflow files in `registration`.

The result is not a large platform. It is a small, explicit system with four review agents, one improvement agent, and one GitHub Actions workflow that keeps them from becoming magic.
