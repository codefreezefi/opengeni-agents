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
