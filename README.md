# Opengeni.ai agent definitions for the Codefreeze.fi GitHub organization

[![Renovate](https://img.shields.io/badge/renovate-enabled-brightgreen.svg)](https://renovatebot.com)
[![code style: oxfmt](https://img.shields.io/badge/code_style-oxfmt-32f3e9.svg)](https://oxc.rs/docs/guide/usage/formatter.html)
[![Oxlint](https://img.shields.io/badge/Ox-lint-blue.svg)](https://oxc.rs/docs/guide/usage/linter.html)

Opengeni agent definitions for the [Codefreeze](https://codefreeze.fi) GitHub
organization.

Agents are managed as code with the
[`opengeni` CLI](https://docs.opengeni.ai/integrate/agents-as-code). Each agent
is one YAML file in `.opengeni/agents/`; its instructions live next to it in a
Markdown file when they are longer than a few lines.

## Layout

```text
.opengeni/
  agents/
    <key>.yaml          One Opengeni organization agent per file
    <key>.md            Instructions referenced from the YAML file
  create-api-key.ts     Creates an organization API key for deploys
  list-models.ts        Lists the organization's model IDs matching a suffix
  validate-agents.ts    Validates all agent files without calling the API
```

Agent files use the
[agent schema](https://cdn.jsdelivr.net/npm/opengeni/schemas/agent.schema.json)
and their `key` must match the file name. Deploying validates every file before
changing anything in Opengeni.

## Local setup

Copy `.envrc.example` to `.envrc` (it is git-ignored) and fill in the values.
The file is loaded by [direnv](https://direnv.net), or with `source .envrc`.

| Variable                   | Purpose                                                                    |
| -------------------------- | -------------------------------------------------------------------------- |
| `OPENGENI_ORGANIZATION_ID` | The Codefreeze organization id                                             |
| `OPENGENI_WORKSPACE_ID`    | Workspace used by `list-models.ts`                                         |
| `OPENGENI_API_KEY`         | Organization API key with `workspace:read`, `agents:read`, `agents:manage` |
| `OPENGENI_ADMIN_API_KEY`   | Organization admin key, only needed by `create-api-key.ts`                 |

Create an organization API key for deploys with:

```sh
node .opengeni/create-api-key.ts
```

The token is printed once. Store it as `OPENGENI_API_KEY`.

## PR review package

The PR review runner (`src/pr-review.ts`) is published as the
`@codefreezefi/opengeni-agents` package on GitHub Packages. It provides the
`opengeni-pr-review` command, which runs the PR review agents against the pull
request in `GITHUB_EVENT_PATH`, writes results to the step summary, and posts
or updates one PR comment per check. When a check reports no findings, it does
not post a comment and removes the comment from a previous run, if any.

By default the command runs all five checks:

- `pr-review-clarity` (`clarity`)
- `pr-review-documentation` (`documentation`) — also receives the current
  `README.md`
- `pr-review-security` (`security`) — also receives the `npm outdated --json`
  dependency report when the repository has a `package.json`
- `pr-review-test-coverage` (`test-coverage`) — also receives relevant existing
  test files for the changed modules
- `pr-review-domain-rules` (`domain-rules`) — also receives the repository's
  business and domain rules document, `docs/rules.md` by default or the file
  set in the `RULES_DOCUMENT` environment variable. The rules are numbered,
  grouped by topic, and written in the style of ASD-STE100 Simplified
  Technical English, each with the source files that implement it. The check
  fails when the change breaks or changes a documented rule without updating
  it, introduces a new rule without adding it to the rules document in the
  same PR, or adds rule text that does not follow the document style.

Use it from another repository:

```sh
npm install --save-exact @codefreezefi/opengeni-agents@0.5.2
npx opengeni-pr-review
```

Select specific checks by naming agents or checks as arguments:

```sh
npx opengeni-pr-review clarity security
npx opengeni-pr-review --agents=documentation,test-coverage
```

The consuming repository needs an `.npmrc` with the GitHub Packages scope and
must authenticate with a token that has `read:packages`:

```ini
@codefreezefi:registry=https://npm.pkg.github.com
```

```sh
export NODE_AUTH_TOKEN=... # GitHub token with read:packages
npm ci
```

In GitHub Actions, configure `actions/setup-node` with
`registry-url: https://npm.pkg.github.com`, `scope: "@codefreezefi"` and pass
`NODE_AUTH_TOKEN: ${{ secrets.GITHUB_TOKEN }}` to `npm ci`.

### PR improvement

The package also provides `opengeni-pr-improve`. It reads the PR review comments,
runs the `pr-review-improvement` agent (GLM 5.3), and applies the returned
full-file changes. The runner creates one commit for each addressed review
finding. Each commit message contains the finding, a detailed explanation and the
`[opengeni-improvement]` marker. The runner pushes the commits to the pull
request branch. It stops after three improvement attempts on a pull request, so
review and improvement cannot loop forever.

The runner reads the `check` matrix in the repository's `PR review` workflow to
find the enabled review agents. The runner gives the improvement agent the
published review instructions of the enabled agents, and a fix follows these
instructions. If the runner cannot fetch the published instructions, it uses the
short instruction summaries that are built into the runner.

The runner also reads the review comments that people write on the pull request
diff, and gives these comments to the agent. The agent addresses these comments
in the same way as review findings.

```sh
npx opengeni-pr-improve
```

The command needs the same Opengeni environment variables plus `GITHUB_TOKEN`
and `PR_NUMBER`. The checked-out commit must match the pull request head.
Set `OPENGENI_TRIGGER_REVIEW=push` when the push uses a collaborator token that
starts the `PR review` workflow automatically; otherwise the command dispatches
`PR review` through the Actions API.

Set `OPENGENI_IMPROVEMENT_FORCE=true` to run one more improvement attempt after a
person asks for it with a command in a pull request. The value also bypasses
the default limit of three automatic attempts. The runner sends any text after
`@codefreeze-geni` to the agent as the instruction, so the command can be open
ended. If the mention is not followed by text, the agent addresses the review
comments. Use `OPENGENI_COMMITTER_NAME` and `OPENGENI_COMMITTER_EMAIL` when commits
are pushed with a GitHub App so the bot identity is visible in the commit
history.

The workflow checks out the pull request head before it runs the composite
action. The action file on the pull request branch selects the runner version.
Update the pull request branch from `saga` to use a new runner version.

The command needs `OPENGENI_API_KEY` (an organization API key with
`workspace:read`, `agents:read`, `sessions:create`, `sessions:read`,
`sessions:control` and `stream:view`) and `OPENGENI_WORKSPACE_ID`.

### Create the `codefreeze-geni` GitHub App

This GitHub App is the bot identity that pushes improvement commits and receives
the `@codefreeze-geni` command. The runner sends any text after that mention to the
agent, so the app can decide what to do. One app serves every repository in the
organization, so
bot actions are not tied to a personal account and no per-repository PAT is
required.

1. Open the [GitHub App creation page](https://github.com/organizations/codefreezefi/settings/apps/new) as an organization owner.
2. Set:
   - **GitHub App name**: `codefreeze-geni`
   - **Homepage URL**: `https://github.com/codefreezefi/opengeni-agents`
   - **This app belongs to**: `codefreezefi`
3. Leave webhook fields empty. No application events are required.
4. Grant these repository permissions:

   - `contents`: read and write
   - `issues`: read and write
   - `metadata`: read-only
   - `packages`: read-only
   - `pull_requests`: read and write
   - `workflows`: read and write if the app may change workflow files

5. Install the app:

   1. Open the organization’s Developer settings page, then open **GitHub
      Apps**, and select `codefreeze-geni`.
   2. Choose **Install App**.
   3. Select **All repositories**, or select only the repositories that use the
      improvement agent.
   4. Choose **Install**. An organization owner may need to approve the
      installation.

6. On the app page, copy the **Client ID** and generate and download a private key.
7. Store the **Client ID** as an organization-level Actions variable:

   ```sh
   gh variable set GENI_APP_CLIENT_ID \
     --org codefreezefi \
     --visibility all \
     --body ...
   ```

8. Save the downloaded private key as `codefreeze-geni.pem`. Read that file directly into the organization-level Actions secret:

   ```sh
   gh secret set GENI_APP_PRIVATE_KEY \
     --org codefreezefi \
     --visibility all \
     < codefreeze-geni.pem
   ```

The `gh secret set` command reads the file exactly as you downloaded it. The secret keeps the original
`-----BEGIN ... PRIVATE KEY-----` and `-----END ... PRIVATE KEY-----` lines, and all the newlines in
between. Do not convert the key to a single line, wrap it in quotes, or Base64-encode it. The
workflow passes that secret value directly to `actions/create-github-app-token`.

If you prefer to create the secret in GitHub’s web UI, paste the file’s contents exactly as they
appear in the `.pem` file.

Workflows can then create a short-lived installation token with
`actions/create-github-app-token@v3`. The app bot user appears as `codefreeze-geni[bot]`.

A composite action cannot read the `secrets` context. The workflow must pass the
client ID and the private key to that action as inputs.

### Use the `codefreeze-geni` command

1. Open a pull request in a repository that runs the `geni-command` workflow.
2. Write a comment that mentions `@codefreeze-geni`.
3. Write your instruction after the mention.

```text
@codefreeze-geni focus only on the tests
```

The runner passes the text after the mention to the improvement agent, and the
agent decides what to do. If no text follows the mention, the agent addresses
the review comments. The command runs one more improvement pass after the
automatic limit. Trusted collaborators can use the command. The bot reacts with
the eyes emoji, then applies the fixes in one or more commits.

To publish a new version, update `version` in `package.json`, commit it, and
push a matching `v*` tag. The `Publish npm package` workflow publishes the
package to GitHub Packages:

```sh
git tag v0.5.2
git push origin v0.5.2
```

The workflow can also be started manually from the Actions tab.

## Commands

```sh
npm ci
npm run agents:validate        # validate YAML and instructions files locally
npm run agents:dry-run         # show changes against the published versions
npm run agents:deploy          # save drafts in Opengeni without publishing
npm run agents:deploy:publish  # save and publish the agents
npm run agents:export -- <key> # write an existing agent back to .opengeni/agents
npm run typecheck
npm run lint
npm run format:check
```

Find a model ID for an agent with:

```sh
node .opengeni/list-models.ts deepseek
```

## Continuous deployment

The workflow in `.github/workflows/agents.yaml` validates the repository on
every push and pull request. On a push to `saga` (or a manual workflow
dispatch), it runs `npm run agents:deploy:publish` to deploy and publish all
agents in `.opengeni/agents/`.

The `Actionlint` workflow checks the GitHub Actions workflow files in
`.github/workflows` with actionlint on every pull request and on every push to
`saga`. The check fails when actionlint reports an error.

### Configure the API key in GitHub

The workflow needs an organization API key with `workspace:read`, `agents:read`
and `agents:manage` stored as the repository secret `OPENGENI_API_KEY`.

1. Create the key locally. This requires `OPENGENI_ADMIN_API_KEY` and
   `OPENGENI_ORGANIZATION_ID` in your environment:

   ```sh
   node .opengeni/create-api-key.ts
   ```

   Copy the token printed to the terminal; it is shown only once.

2. Add it as an Actions secret in
   `https://github.com/codefreezefi/opengeni-agents/settings/secrets/actions`:
   choose **New repository secret**, set the name to `OPENGENI_API_KEY` and paste
   the token. Or use the GitHub CLI:

   ```sh
   gh secret set OPENGENI_API_KEY --repo codefreezefi/opengeni-agents
   ```

   The CLI prompts for the secret value, so it does not end up in your shell
   history.

3. Set organization id with a repository variable:

   ```sh
   gh variable set OPENGENI_ORGANIZATION_ID \
     --repo codefreezefi/opengeni-agents \
     --body ${OPENGENI_ORGANIZATION_ID}
   ```

   Or set it under **Settings** → **Secrets and variables** → **Actions** →
   **Variables** as `OPENGENI_ORGANIZATION_ID`.

After the secret is saved, push to `saga` or run the **Agents** workflow from the
**Actions** tab (choose **Run workflow**, optionally with **dry-run** enabled) to
deploy.

Published versions stay on existing chats unless a deploy moves them; running
`opengeni agents deploy .opengeni/agents --publish --move-running-chats` moves
running chats to the new version as well.
