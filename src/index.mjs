// 门面：跨目录（test/、bin/）只从这里 import 本插件，不直接摸 src/ 里的零件。
export { main } from './main.mjs'
export { DESCRIBE, describeLine } from './describe.mjs'
export {
  DEFAULT_BASE,
  DEFAULT_NAMESPACE,
  DOC_SPECS,
  dataHomeOf,
  fail,
  findOnPath,
  homeOf,
  msysHomeHint,
  requireToken,
  resolveAgentMan,
  resolveConfig,
} from './config.mjs'
export { docUrlOf, createApi } from './api.mjs'
export { renderSituation, situationCore } from './render.mjs'
export { renderMemory } from './render-memory.mjs'
export { stampOf } from './render-shared.mjs'
export { emptyState, hashOf, loadState, saveState, statePath } from './state.mjs'
export { agentManVersion, collectSources, runAgentMan } from './host.mjs'
export { agoOf, agoPhrase, buildDocs, senseLine, statusJson, statusView } from './view.mjs'
export { missingTocDocs, tocNodesOf } from './toc.mjs'
export { syncRun } from './sync.mjs'