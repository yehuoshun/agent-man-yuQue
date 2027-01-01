// 测试假件门面：公开名从这里统一 re-export，用例只 import 这一个文件。
// 假本体在 fake-agent-man.mjs，假语雀在 fake-yuque.mjs，各自按职责独立。
export {
  FAKE_AT,
  FAKE_UPDATED_AT,
  SCENARIO_DEFAULT,
  SCENE_AT,
  makeAgentMan,
  sceneOf,
} from './fake-agent-man.mjs'
export {
  MOCK_TOKEN,
  clearDir,
  closeAllFakes,
  startYuque,
} from './fake-yuque.mjs'
