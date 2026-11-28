import test from "node:test"
import assert from "node:assert/strict"
import { bindFromOption, createTuiCommands } from "../src/tui/commands.ts"

test("bindings honor option strings, trimming, and false disables", () => {
  assert.equal(bindFromOption(undefined, "<leader>p"), "<leader>p")
  assert.equal(bindFromOption("  <leader>x  ", "<leader>p"), "<leader>x")
  assert.equal(bindFromOption("", "<leader>p"), "<leader>p")
  assert.equal(bindFromOption("   ", "<leader>p"), "<leader>p")
  assert.equal(bindFromOption(42, "<leader>p"), "<leader>p")
  assert.equal(bindFromOption(false, "<leader>p"), false)
})

test("command definitions expose stable ids, slash names, and default binds", () => {
  const commands = createTuiCommands({
    options: {},
    runExclusively: () => () => {},
    picker: async () => {},
    workspaces: async () => {},
  })
  assert.deepEqual(commands.map(command => command.id), [
    "local.session-tabs.picker",
    "local.session-tabs.workspaces",
  ])
  assert.deepEqual(commands.map(command => command.bind), ["<leader>p", "<leader>k"])
  assert.deepEqual(commands.map(command => command.slash.name), ["tabs", "workspaces"])
  assert.deepEqual(commands.map(command => command.group), ["Session Tabs", "Session Tabs"])
  assert.deepEqual(commands.map(command => command.palette), [true, true])
})

test("configured binds override defaults and false disables the binding", () => {
  const commands = createTuiCommands({
    options: { pickerBind: " ctrl+p ", workspacesBind: false },
    runExclusively: () => () => {},
    picker: async () => {},
    workspaces: async () => {},
  })
  assert.equal(commands[0].bind, "ctrl+p")
  assert.equal(commands[1].bind, false)
})

test("each command runs its flow through the exclusive wrapper", async () => {
  const executed = []
  const runExclusively = flow => () => {
    executed.push(flow)
  }
  const picker = async () => {}
  const workspaces = async () => {}
  const commands = createTuiCommands({
    options: {},
    runExclusively,
    picker,
    workspaces,
  })
  commands[0].run()
  commands[1].run()
  assert.deepEqual(executed, [picker, workspaces])
})
