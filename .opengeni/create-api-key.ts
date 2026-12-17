import { OpenGeniClient } from "@opengeni/sdk"
import { fromEnv } from "@bifravst/from-env"

const { adminApiKey, organizationId } = fromEnv({
  adminApiKey: "OPENGENI_ADMIN_API_KEY",
  organizationId: "OPENGENI_ORGANIZATION_ID",
})(process.env)

const adminClient = new OpenGeniClient({
  baseUrl: "https://app.opengeni.ai",
  apiKey: adminApiKey,
})
const { token } = await adminClient.createOrganizationApiKey(organizationId, {
  name: "Manage agents",
  policy: {
    preset: "custom",
    permissions: ["workspace:read", "agents:read", "agents:manage"],
    workspaceScope: {
      kind: "all",
    },
  },
})

console.log(token)
