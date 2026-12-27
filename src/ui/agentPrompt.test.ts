import { test } from "node:test"
import assert from "node:assert/strict"

import { HEADER } from "../storage/serialize.ts"
import { AGENT_NODE_MIN, AGENT_REPO_URL, AGENT_SKILL_PATH, buildAgentPrompt } from "./agentPrompt.ts"

test("提示词带项目 id,并限定只用这个项目", () => {
  const text = buildAgentPrompt("projExample123456789")
  assert.match(text, /project's id is projExample123456789/)
  assert.match(text, /Never list, open or connect to any other Framer project/)
})

test("没拿到项目 id 时让 Agent 先问用户,不留占位符", () => {
  for (const id of [null, "", "   "]) {
    const text = buildAgentPrompt(id)
    assert.match(text, /Ask me for this Framer project's id/)
    assert.doesNotMatch(text, /undefined|null/)
  }
})

test("提示词覆盖安装、读 SKILL、登录与写入的安全规则", () => {
  const text = buildAgentPrompt("p")
  assert.ok(text.includes(AGENT_REPO_URL))
  assert.ok(text.includes(AGENT_SKILL_PATH))
  assert.match(text, new RegExp(`Node\\.js ${AGENT_NODE_MIN} or newer`))
  assert.match(text, /npm ci/)
  assert.match(text, /sign in to Framer, stop and tell me/)
  assert.match(text, /dry runs by default/)
  assert.match(text, /--apply after I agree/)
})

test("仓库地址和 SKILL 路径与库文件顶部说明一致(两处入口不能指向不同地方)", () => {
  assert.ok(HEADER.includes(AGENT_REPO_URL))
  assert.ok(HEADER.includes(AGENT_SKILL_PATH))
})
