/**
 * 「复制给你的 Agent」的安装提示词。
 *
 * 纯函数,不碰 framer / React。商店用户拿不到 CLI(商店包只含面板),
 * 所以面板给一段提示词,用户粘给自己的 Agent,由 Agent 从 GitHub 克隆并读 SKILL.md。
 *
 * 提示词刻意用英文且不随界面语言翻译:接收方是 Agent,不是人;
 * 命令、路径、文件名是契约,翻译只会引入歧义。
 * 仓库地址和 SKILL 路径与 storage/serialize.ts 的文件头说明保持一致(有测试守)。
 */

export const AGENT_REPO_URL = "https://github.com/zhangxiaodesign/Caliper-Framer-Plugin"
export const AGENT_SKILL_PATH = "cli/SKILL.md"
/** CLI 直接运行 .ts(不加构建步骤),要求的最低 Node 主版本 */
export const AGENT_NODE_MIN = 24

export function buildAgentPrompt(projectId: string | null): string {
  const id = projectId && projectId.trim().length > 0 ? projectId.trim() : null
  const projectLine = id
    ? `This Framer project's id is ${id}. Use only this project.`
    : "Ask me for this Framer project's id before running any command (it is in the Framer project URL). Use only that project."
  return [
    "I manage design variables (spacing, radius, size and anchor values) in a Framer project with the Caliper plugin. " +
      "Set up the Caliper agent tools, then wait for my instructions.",
    "",
    `1. Get the tools. Clone ${AGENT_REPO_URL} into a folder you can reuse (for example ~/caliper-agent) and run \`npm ci\` inside it. The CLI runs TypeScript directly and needs Node.js ${AGENT_NODE_MIN} or newer.`,
    `2. Read ${AGENT_SKILL_PATH} in that repository from top to bottom before you run anything. It is the source of truth for commands, JSON output and safety rules.`,
    "3. Run the CLI as: node <repo>/cli/caliper.ts <command> --project <projectId>",
    `4. ${projectLine} Never list, open or connect to any other Framer project.`,
    "5. The CLI reaches Framer through the official Framer MCP (mcp-remote). If it needs me to sign in to Framer, stop and tell me; do not sign in for me and do not look for stored credentials.",
    "6. Writes are dry runs by default. Show me the plan and only add --apply after I agree. Read the branch notice in the output before merging anything back.",
    "7. When setup is done, run `status` and `variables list`, then tell me what you found.",
  ].join("\n")
}
