#!/usr/bin/env node
/**
 * Caliper 只读 CLI 的入口。
 *
 * 直接跑:`node caliper/cli/caliper.ts status --project <项目ID>`
 * (Node 24+ 原生运行 .ts,不加构建步骤;见 )
 */

import { execute } from "./lib/cli.ts"
import { realDeps } from "./lib/framer.ts"

const { body, exitCode } = await execute(process.argv.slice(2), realDeps())
process.stdout.write(`${JSON.stringify(body, null, 2)}\n`)
process.exitCode = exitCode
