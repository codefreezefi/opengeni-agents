import { loadAgentDirectory } from "opengeni"

const directory = process.argv[2] ?? ".opengeni/agents"
const result = loadAgentDirectory(directory)

for (const warning of result.warnings) {
  console.warn(`warning: ${warning}`)
}

if (result.errors.length > 0) {
  for (const error of result.errors) {
    console.error(`error: ${error}`)
  }
  console.error(
    `${result.errors.length} problem${result.errors.length === 1 ? "" : "s"} found in ${directory}.`,
  )
  process.exitCode = 1
} else {
  for (const agent of result.agents) {
    console.log(`${agent.key}\tok\t${agent.configHash}\t${agent.path}`)
  }
}
