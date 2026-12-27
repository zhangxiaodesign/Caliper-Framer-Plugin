import { test } from "node:test"
import assert from "node:assert/strict"

import { parseArgs } from "./args.ts"
import { CliError } from "./errors.ts"

test("四条只读命令都能解析,项目 id 可在命令前后", () => {
  assert.deepEqual(parseArgs(["status", "--project", "p1"]), {
    command: { kind: "status" },
    projectId: "p1",
    offpageSnapshot: null,
  })
  assert.deepEqual(parseArgs(["--project", "p1", "variables", "list"]), {
    command: { kind: "variables-list" },
    projectId: "p1",
    offpageSnapshot: null,
  })
  assert.deepEqual(parseArgs(["bindings", "get", "n1", "--project=p1"]), {
    command: { kind: "bindings-get", nodeId: "n1" },
    projectId: "p1",
    offpageSnapshot: null,
  })
  assert.deepEqual(parseArgs(["audit", "-p", "p1"]), {
    command: { kind: "audit" },
    projectId: "p1",
    offpageSnapshot: null,
  })
})

test("help 不需要项目 id", () => {
  assert.deepEqual(parseArgs(["--help"]), { command: { kind: "help" }, projectId: null, offpageSnapshot: null })
  assert.deepEqual(parseArgs(["help"]), { command: { kind: "help" }, projectId: null, offpageSnapshot: null })
})

test("缺 --project 报 USAGE", () => {
  assert.throws(
    () => parseArgs(["status"]),
    (error: unknown) => error instanceof CliError && error.code === "USAGE"
  )
})

test("--project 缺值报 USAGE", () => {
  assert.throws(
    () => parseArgs(["status", "--project"]),
    (error: unknown) => error instanceof CliError && error.code === "USAGE"
  )
  assert.throws(
    () => parseArgs(["status", "--project="]),
    (error: unknown) => error instanceof CliError && error.code === "USAGE"
  )
})

test("未知命令、缺 nodeId、多余参数都报 USAGE", () => {
  const cases = [
    ["bind", "--project", "p1"],
    ["variables", "set", "x", "--project", "p1"],
    ["bindings", "get", "--project", "p1"],
    ["status", "extra", "--project", "p1"],
    ["--nope", "status", "--project", "p1"],
  ]
  for (const argv of cases) {
    assert.throws(
      () => parseArgs(argv),
      (error: unknown) => error instanceof CliError && error.code === "USAGE",
      `should reject: ${argv.join(" ")}`
    )
  }
})

test("第 4a 期:sync / preset apply / --sync 都能解析", () => {
  assert.deepEqual(parseArgs(["sync", "--var", "v_a", "--var", "v_b", "--project", "p1"]), {
    command: { kind: "sync", vars: ["v_a", "v_b"], apply: false },
    projectId: "p1",
    offpageSnapshot: null,
  })
  assert.deepEqual(parseArgs(["sync", "--apply", "--project=p1"]), {
    command: { kind: "sync", vars: [], apply: true },
    projectId: "p1",
    offpageSnapshot: null,
  })
  assert.deepEqual(parseArgs(["preset", "apply", "n1", "p_card", "--project", "p1"]), {
    command: { kind: "preset-apply", nodeId: "n1", presetId: "p_card", apply: false },
    projectId: "p1",
    offpageSnapshot: null,
  })
  assert.deepEqual(
    parseArgs(["variables", "set", "v_a", "--value", "24", "--sync", "--apply", "--project", "p1"]),
    {
      command: {
        kind: "variables-set",
        id: "v_a",
        values: [{ breakpoint: "*", valueText: "24" }],
        apply: true,
        sync: true,
      },
      projectId: "p1",
    offpageSnapshot: null,
    }
  )
})

test("第 4a 期:preset 缺参数 / 未知子命令报 USAGE", () => {
  for (const argv of [
    ["preset", "apply", "n1", "--project", "p1"],
    ["preset", "nope", "n1", "p_card", "--project", "p1"],
  ]) {
    assert.throws(
      () => parseArgs(argv),
      (error: unknown) => error instanceof CliError && error.code === "USAGE"
    )
  }
})

test("第 4c 期:offpage snapshot / confirm 与 --offpage-snapshot 都能解析", () => {
  assert.deepEqual(parseArgs(["offpage", "snapshot", "n1", "n2", "--project", "p1"]), {
    command: { kind: "offpage-snapshot", nodeIds: ["n1", "n2"] },
    projectId: "p1",
    offpageSnapshot: null,
  })
  assert.deepEqual(parseArgs(["offpage", "confirm", "result.json", "--project", "p1"]), {
    command: { kind: "offpage-confirm", path: "result.json" },
    projectId: "p1",
    offpageSnapshot: null,
  })
  assert.deepEqual(
    parseArgs(["bind", "n1", "gap.vertical", "v_a", "--offpage-snapshot", "s.json", "--project", "p1"]),
    {
      command: { kind: "bind", nodeId: "n1", target: "gap.vertical", variableId: "v_a", apply: false },
      projectId: "p1",
      offpageSnapshot: "s.json",
    }
  )
  assert.deepEqual(parseArgs(["sync", "--offpage-snapshot", "s.json", "--project", "p1"]), {
    command: { kind: "sync", vars: [], apply: false },
    projectId: "p1",
    offpageSnapshot: "s.json",
  })

  for (const argv of [
    ["offpage", "snapshot", "--project", "p1"],
    ["offpage", "confirm", "--project", "p1"],
    ["offpage", "nope", "--project", "p1"],
    ["status", "--offpage-snapshot", "s.json", "--project", "p1"],
    ["undo", "20261116T101530-ab12", "--offpage-snapshot", "s.json", "--project", "p1"],
  ]) {
    assert.throws(
      () => parseArgs(argv),
      (error: unknown) => error instanceof CliError && error.code === "USAGE",
      `should reject: ${argv.join(" ")}`
    )
  }
})

test("路线图 B2:variables rename-group 解析 from / to / --category / --apply", () => {
  assert.deepEqual(
    parseArgs(["variables", "rename-group", "spacing", "space", "--category", "spacing", "--apply", "--project", "p1"]),
    {
      command: {
        kind: "variables-rename-group",
        from: "spacing",
        to: "space",
        category: "spacing",
        apply: true,
      },
      projectId: "p1",
      offpageSnapshot: null,
    }
  )
  assert.deepEqual(parseArgs(["variables", "rename-group", "spacing", "space", "--project=p1"]).command, {
    kind: "variables-rename-group",
    from: "spacing",
    to: "space",
    category: null,
    apply: false,
  })
  for (const argv of [
    ["variables", "rename-group", "spacing", "--project", "p1"],
    ["variables", "rename-group", "--project", "p1"],
    ["variables", "rename-group", "spacing", "space", "extra", "--project", "p1"],
    ["variables", "rename-group", "spacing", "space", "--sync", "--project", "p1"],
  ]) {
    assert.throws(
      () => parseArgs(argv),
      (error: unknown) => error instanceof CliError && error.code === "USAGE",
      `should reject: ${argv.join(" ")}`
    )
  }
})

test("scan 解析 --page / --out / --include-near / --all-layers,page 去掉前后空白", () => {
  assert.deepEqual(
    parseArgs([
      "scan",
      "--page",
      " /portfolio ",
      "--out",
      "plan.json",
      "--include-near",
      "--all-layers",
      "--project",
      "p1",
    ]).command,
    { kind: "scan", page: "/portfolio", out: "plan.json", includeNear: true, allLayers: true }
  )
  assert.deepEqual(parseArgs(["scan", "--page=/", "--project=p1"]).command, {
    kind: "scan",
    page: "/",
    out: null,
    includeNear: false,
    allLayers: false,
  })
})

test("scan 缺 --page / 空 --page / 写选项 / 多余参数都报 USAGE", () => {
  for (const argv of [
    ["scan", "--project", "p1"],
    ["scan", "--page", " ", "--project", "p1"],
    ["scan", "--page", "--project", "p1"],
    ["scan", "--page", "/", "--apply", "--project", "p1"],
    ["scan", "--page", "/", "extra", "--project", "p1"],
    ["scan", "page", "/", "--project", "p1"],
  ]) {
    assert.throws(
      () => parseArgs(argv),
      (error: unknown) => error instanceof CliError && error.code === "USAGE",
      `should reject: ${argv.join(" ")}`
    )
  }
})
