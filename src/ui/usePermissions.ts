/**
 * 四个受保护权限的订阅 —— 权限变化时界面实时更新。
 *
 * `useIsAllowedTo` 是 hook,必须在顶层无条件调用,所以集中在这里,
 * 由 useCaliper 调用一次后把纯逻辑结果(`isAllowed` / `permissionReason`)往下传。
 */
import { useIsAllowedTo } from "@framer/plugin"

import type { ActionId, PermissionChecks } from "../core/permissions.ts"
import { isAllowed, isReadOnlyProject, permissionReason, type PermissionReason } from "../core/permissions.ts"

export function usePermissionChecks(): PermissionChecks {
  const createCodeFile = useIsAllowedTo("createCodeFile")
  const setFileContent = useIsAllowedTo("CodeFile.setFileContent")
  const setAttributes = useIsAllowedTo("Node.setAttributes")
  const setPluginData = useIsAllowedTo("Node.setPluginData")
  return { createCodeFile, setFileContent, setAttributes, setPluginData }
}

export interface PermissionApi {
  /** 这个动作现在能不能做 —— 界面 disabled 的唯一来源 */
  can: (action: ActionId) => boolean
  /** 置灰原因(文案 key),能做为 null */
  reason: (action: ActionId) => PermissionReason | null
  /** 只读项目:库和画布都写不了 */
  readOnlyProject: boolean
}

export function makePermissionApi(checks: PermissionChecks, docExists: boolean): PermissionApi {
  return {
    can: action => isAllowed(action, docExists, checks),
    reason: action => permissionReason(action, docExists, checks),
    readOnlyProject: isReadOnlyProject(docExists, checks),
  }
}
