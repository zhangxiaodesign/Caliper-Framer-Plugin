/**
 * framer 兼容层:在生成的脚本前拼接的一段 JS,把已停用的 `framer.*` 旧 API
 * 映射到 Framer MCP 会话里的 `api.*`。
 *
 * 脚本生成器(scripts / writeScripts / bindScripts / controlScripts / versions)
 * 一行不改 —— 它们继续写 `framer.*`,由这段 shim 接住。shim 和脚本拼成同一段
 * 程序,顶层 `const framer` 在词法作用域里就够;exec worker 里 `globalThis`
 * 不存在(实测),不能走全局赋值。
 * 只读脚本行为不变;写命令走 api.files.write / api.tree.patch。
 *
 * 输出通道:MCP exec 对 console.log 的捕获每行截到约 2000 字符(实测;快照 payload 带整份文档源,远超这个限,且 console 对象冻结、
 * eval / Function 构造都被禁,改不了捕获)。改为:shim 把 console.log 的输出
 * 捕获进 `__caliperCaptured` 数组,传输层在程序尾追加
 * `return { __caliperCaptured }`,完整输出经 exec 的 result 字段(不截断,
 * 实测 200KB 完整)带回 —— 脚本生成器和标记解析器都不改。
 * exec worker 里 console 是冻结对象,只能词法遮蔽,不能属性赋值。
 *
 * 节点适配:
 * - MCP Node 没有 setAttributes:Proxy 注入,转 api.tree.patch(同步)。
 * - MCP Node 没有 typedControls / controls:控件值是扁平 `$control__<key>`
 * 属性,类型/标题在 api.controls.components 的定义里(定义键已含前缀)。
 * shim 按组件定义合成旧形状 typedControls[裸键] = {type,title,value};
 * 定义 type 为 "${number}px…" 格式模板的映射成 "padding"(旧 API 口径,
 * core/controlBinding.supportedControlType 只认 number / padding)。
 * - 旧 originalId / isReplica 在 MCP 上是 $originalId / $isReplica:别名。
 * - 控件写入 {controls:{裸键:值}} 翻译成 {"$control__裸键":值} 再 patch,
 * 逐键原子,不碰其它控件(嵌套合并语义风险随之消除)。
 * - 所有返回节点的方法(getNode/getParent/getChildren/getNodesWithType)
 * 统一包 Proxy;组件定义按 component id 缓存、批量预取。
 *
 * 已知降级:
 * - `file.versionId` / `file.getVersions()`:MCP 不暴露代码文件版本史,
 * library versions / restore 会如实报 getVersions 失败,而不是编造版本号。
 * - `getProjectInfo()` 返回 open_project 时的项目 id(MCP 没有等价接口)。
 */

export interface FramerShimInput {
  /** open_project 打开的项目 id;shim 注入给 framer.getProjectInfo() */
  projectId: string
}

/** 捕获 console 输出的变量名;传输层在程序尾追加 return 引用它 */
export const CALIPER_CAPTURE_VAR = "__caliperCaptured"

/**
 * 生成要拼在脚本最前面的 shim 源码。程序跑在 Framer 里,顶层 await 可用
 * (生成的脚本本来就带顶层 await)。
 */
export function buildFramerShim(input: FramerShimInput): string {
  const projectId = JSON.stringify(input.projectId)
  return `// Caliper transport shim: maps the retired framer.* API onto Framer MCP's api.*.
if (typeof api === "undefined") {
  throw new Error("Framer exec context is missing the api global; run this program through the Framer MCP exec tool")
}
const __caliperProjectId = ${projectId}
// console 捕获:MCP 对 console.log 的捕获每行截约 2000 字符,长 payload 会断;
// console 对象冻结、eval / Function 构造被禁,只能词法遮蔽这里。
// 输出进数组,传输层在程序尾 return 给 result 字段(不截断)。
const ${CALIPER_CAPTURE_VAR} = []
function __caliperFormat(args) {
  if (args.length === 1 && typeof args[0] === "string") return args[0]
  return args.map(function (a) { return typeof a === "string" ? a : String(a) }).join(" ")
}
const console = {
  log: function (...args) { ${CALIPER_CAPTURE_VAR}.push(__caliperFormat(args)) },
  error: function (...args) { ${CALIPER_CAPTURE_VAR}.push(__caliperFormat(args)) },
  warn: function (...args) { ${CALIPER_CAPTURE_VAR}.push(__caliperFormat(args)) },
}
const __caliperCaps = await api.getCapabilities().catch(function () { return null })
// 组件控件定义缓存:component id → 定义(或 {__error})。批量预取,逐节点查表。
const __caliperDefCache = new Map()
async function __caliperLoadDefs(componentIds) {
  const wanted = []
  for (const id of componentIds) {
    if (typeof id === "string" && id !== "" && !__caliperDefCache.has(id) && wanted.indexOf(id) === -1) wanted.push(id)
  }
  if (wanted.length === 0) return
  try {
    const defs = await api.controls.components(wanted)
    for (const id of wanted) __caliperDefCache.set(id, (defs && defs[id]) || {})
  } catch (e) {
    const message = e && typeof e.message === "string" ? e.message : String(e)
    for (const id of wanted) __caliperDefCache.set(id, { __error: message })
  }
}
function __caliperControlType(meta) {
  const t = meta && typeof meta.type === "string" ? meta.type : ""
  if (t === "number") return "number"
  // padding 类控件的定义 type 是 "\${number}px | …" 格式模板;旧 API 口径叫 padding。
  if (t.indexOf("\${number}px") !== -1) return "padding"
  return t
}
function __caliperTypedControls(node, def) {
  const out = {}
  const controls = def && def.controls && typeof def.controls === "object" ? def.controls : {}
  for (const fullKey of Object.keys(controls)) {
    const meta = controls[fullKey]
    const bare = fullKey.replace(/^\\$control__/, "")
    out[bare] = {
      type: __caliperControlType(meta),
      title: meta && typeof meta.title === "string" ? meta.title : null,
      value: node[fullKey],
    }
  }
  return out
}
function __caliperWrap(node) {
  if (node === null || node === undefined) return node
  const extras = {
    setAttributes: function (update) {
      let attrs = update
      if (update && typeof update === "object" && update.controls && typeof update.controls === "object") {
        attrs = Object.assign({}, update)
        const controls = attrs.controls
        delete attrs.controls
        for (const key of Object.keys(controls)) {
          attrs["$control__" + String(key).replace(/^\\$control__/, "")] = controls[key]
        }
      }
      return api.tree.patch(node.id, attrs)
    },
    originalId: typeof node.$originalId === "string" && node.$originalId !== ""
      ? node.$originalId
      : (typeof node.originalId === "string" && node.originalId !== "" ? node.originalId : null),
    isReplica: (node.$isReplica !== undefined ? node.$isReplica : node.isReplica) === true,
  }
  if (node.type === "ComponentInstanceNode") {
    const def = __caliperDefCache.get(node.component)
    if (def === undefined) extras.__controlsError = "controls definition was not loaded for component " + String(node.component)
    else if (def.__error) extras.__controlsError = "controls definition read failed: " + def.__error
    else extras.typedControls = __caliperTypedControls(node, def)
  }
  return new Proxy(node, {
    get: function (target, property) {
      if (property === "typedControls" && extras.__controlsError) throw new Error(extras.__controlsError)
      if (property in extras) return extras[property]
      return Reflect.get(target, property)
    },
  })
}
function __caliperInstanceComponentIds(nodes) {
  const ids = []
  for (const node of nodes) {
    if (node && node.type === "ComponentInstanceNode") ids.push(node.component)
  }
  return ids
}
const framer = {
  async getCodeFiles() {
    const listed = await api.components.list()
    const paths = Object.keys(listed.project.code)
    const files = []
    for (const path of paths) {
      const file = await api.files.read(path)
      files.push({
        name: path,
        content: file.source,
        setFileContent: function (next) { return api.files.write(path, next) },
        versionId: null,
        getVersions: async function () {
          throw new Error("Code file version history is not available through Framer MCP")
        },
      })
    }
    return files
  },
  async createCodeFile(path, content) { return api.files.create(path, content) },
  isAllowedTo(_action) { return __caliperCaps === null ? true : __caliperCaps.canManageCodeFiles },
  async getNode(id) {
    const node = api.tree.getNode(id)
    await __caliperLoadDefs(__caliperInstanceComponentIds([node]))
    return __caliperWrap(node)
  },
  async getParent(id) {
    const node = api.tree.getParentNodeFor(id)
    await __caliperLoadDefs(__caliperInstanceComponentIds([node]))
    return __caliperWrap(node)
  },
  async getNodesWithType(type) {
    const nodes = api.tree.getNodesOfTypes(type)
    await __caliperLoadDefs(__caliperInstanceComponentIds(nodes))
    return nodes.map(__caliperWrap)
  },
  async getChildren(id) {
    // serialize(depth:1) 只给 id 和序列化属性,缺 isBreakpoint / position /
    // originalId 等 Node 属性(实测);再逐个 getNode 拿完整 Node。
    // getNode 是同步的(规格 ),这里只是本地查表,不增加往返。
    const serialized = await api.tree.serialize(id, { depth: 1 })
    if (serialized === null || serialized === undefined) return []
    const children = Array.isArray(serialized.children) ? serialized.children : []
    const nodes = children
      .map(function (child) { return api.tree.getNode(child.id) })
      .filter(function (node) { return node !== null && node !== undefined })
    await __caliperLoadDefs(__caliperInstanceComponentIds(nodes))
    return nodes.map(__caliperWrap)
  },
  async getProjectInfo() { return { id: __caliperProjectId } },
}
`
}