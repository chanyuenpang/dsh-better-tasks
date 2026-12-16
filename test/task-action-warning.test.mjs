import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { createActionNoticeStore } from '../src/client.js'

const source = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8')
const component = source.slice(source.indexOf('function ActionNotice('), source.indexOf('function TaskContinueInput('))

function fixture() {
  const timers = new Map()
  let sequence = 0
  const notices = createActionNoticeStore({
    schedule(fn, delay) { timers.set(++sequence, { fn, delay }); return sequence },
    cancel(id) { timers.delete(id) },
  })
  const ActionNotice = vm.runInNewContext(component + '\nActionNotice', {
    requireModule: () => ({ useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() } }),
    element: (type, props, ...children) => ({ type, props, children }),
  })
  return { notices, timers, render: () => ActionNotice({ notices, t: id => id }) }
}

for (const [text, level, role] of [
  ['Message sent, but Goal resume failed', 'warning', 'status'],
  ['Could not open question panel', 'error', 'alert'],
  ['Pin unavailable', 'error', 'alert'],
  ['Task order write failed', 'error', 'alert'],
  ['Could not save settings', 'error', 'alert'],
]) {
  test(text + ': independently dismissible, and expires without a mounted viewer', () => {
    const f = fixture()
    f.notices.show(text, level)
    const [message, close] = f.render().children
    assert.equal(message.props.role, role)
    assert.equal(message.children[0], text)
    assert.equal(close.type, 'button')
    assert.equal(close.props['aria-label'], 'tasks.dismissWarning')
    close.props.onClick()
    assert.equal(f.render(), null)
    assert.equal(f.timers.size, 0)
    f.notices.show(text, level)
    const timer = f.timers.values().next().value
    assert.equal(timer.delay, 8000)
    timer.fn()
    assert.equal(f.render(), null)
    assert.equal(f.timers.size, 0)
  })
}

test('older timer and close button cannot dismiss a newer occurrence with the same text', () => {
  const f = fixture()
  f.notices.show(new Error('offline'))
  const staleExpiry = f.timers.get(1).fn
  const staleClose = f.render().children[1].props.onClick
  const previous = f.notices.source.getSnapshot()
  f.notices.show(new Error('offline'))
  const current = f.notices.source.getSnapshot()
  assert.notEqual(previous, current)
  assert.equal(f.timers.has(1), false)
  staleExpiry(); staleClose()
  assert.equal(f.notices.source.getSnapshot(), current)
  assert.equal(f.timers.get(2).delay, 8000)
})

test('lifetime close removes outstanding timers and ignores late operation results', () => {
  const f = fixture(), detach = f.notices.attach()
  f.notices.show('rename failed')
  detach()
  f.notices.show('late result')
  assert.equal(f.timers.size, 0)
  assert.equal(f.render(), null)
  const again = f.notices.attach()
  f.notices.show('a fresh attachment')
  assert.ok(f.render())
  again()
})

test('operation feedback is separate from ongoing service and retryable load states', () => {
  assert.match(source, /reportFailure\(taskPins\.moveBefore/)
  assert.match(source, /reportFailure\(taskPins\.setPinned/)
  assert.match(source, /result === false\) actionNotices\.show\(t\('tasks\.answerFailed'\)\)/)
  assert.match(source, /taskPins\.error !== null \? element\('div', \{ className: 'dbt-task-warning', role: 'status' \}/)
  assert.match(source, /finalState\?\.status === 'error' \? element\('button'/)
  assert.match(source, /onClick: \(\) => setAttempt\(value => value \+ 1\)/)
  assert.match(source, /notices\.show\(t\('settings\.writeFailed'\)\)/)
  assert.doesNotMatch(component, /goal|question|pin|save/i)
})
