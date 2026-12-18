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

By default the command runs all four checks:

- `pr-review-clarity` (`clarity`)
- `pr-review-documentation` (`documentation`) — also receives the current
  `README.md`
- `pr-review-security` (`security`) — also receives the `npm outdated --json`
  dependency report when the repository has a `package.json`
- `pr-review-test-coverage` (`test-coverage`) — also receives relevant existing
  test files for the changed modules

Use it from another repository:

```sh
npm install --save-exact @codefreezefi/opengeni-agents@0.4.0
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
the default limit of three automatic attempts. Use `OPENGENI_COMMITTER_NAME`
and `OPENGENI_COMMITTER_EMAIL` when commits are pushed with a GitHub App so the
bot identity is visible in the commit history.

The command needs `OPENGENI_API_KEY` (an organization API key with
`workspace:read`, `agents:read`, `sessions:create`, `sessions:read`,
`sessions:control` and `stream:view`) and `OPENGENI_WORKSPACE_ID`.

### GitHub App authentication

The runner can push and read pull-request data as a GitHub App installation. A
single app works for every repository in an organization, so the setup is not
tied to a personal account and does not need a token for each repository.

Create a private GitHub App for the organization with the name `Geni`. The app
bot user becomes `geni[bot]` and is mentionable as `@geni[bot]` or `@geni`.
Grant these permissions and install the app on every repository it must
improve:

| Permission      | Access         |
| --------------- | -------------- |
| `contents`      | Read and write |
| `issues`        | Read and write |
| `metadata`      | Read-only      |
| `packages`      | Read-only      |
| `pull_requests` | Read and write |
| `workflows`     | Read and write |

Store the app client ID in the variable `GENI_APP_CLIENT_ID` and the private key
in the secret `GENI_APP_PRIVATE_KEY`, preferably as organization-level Actions
configuration. In a workflow, create an installation token with
`actions/create-github-app-token@v3`, and pass that token to `GITHUB_TOKEN` and
`actions/checkout`. The push then starts workflows automatically, so
`OPENGENI_TRIGGER_REVIEW` must be `push`.

A comment command can set `OPENGENI_IMPROVEMENT_FORCE=true` for one more run:

```text
@geni address the PR comments
```

Use the app bot identity for commit authors through
`OPENGENI_COMMITTER_NAME` and `OPENGENI_COMMITTER_EMAIL`.

To publish a new version, update `version` in `package.json`, commit it, and
push a matching `v*` tag. The `Publish npm package` workflow publishes the
package to GitHub Packages:

```sh
git tag v0.4.0
git push origin v0.4.0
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
