import { OpenGeniClient } from "@opengeni/sdk"
import { fromEnv } from "@bifravst/from-env"

const { apiKey, workspaceId } = fromEnv({
  apiKey: "OPENGENI_API_KEY",
  workspaceId: "OPENGENI_WORKSPACE_ID",
})(process.env)

const client = new OpenGeniClient({
  baseUrl: "https://app.opengeni.ai",
  apiKey,
})
const { models } = await client.getWorkspaceModelCatalog(workspaceId)

const requestedModelId = process.argv[process.argv.length - 1]
console.log(`Requested Model ID: ${requestedModelId}`)
for (const model of models) {
  if (!model.id.endsWith(requestedModelId)) continue
  console.log(`ID: ${model.id}, Label: ${model.label}`)
}
