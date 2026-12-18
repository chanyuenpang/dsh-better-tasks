import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const [action, input, portText, timeoutText] = process.argv.slice(2)
const root = await realpath(input)
const home = await realpath(join(root, 'home'))
const profile = await realpath(join(home, 'profiles/desktop'))
assert.equal(home.toLowerCase(), join(root, 'home').toLowerCase())
assert.equal(profile.toLowerCase(), join(root, 'home/profiles/desktop').toLowerCase())
const json = async p => JSON.parse(await readFile(p, 'utf8'))
const pkg = await json(join(root, 'prepared.json'))
const sha = b => createHash('sha256').update(b).digest('hex')
const installed = new Map()
const baseline = [
  '@deepseek-ai/dsh-client-ui-layout', '@deepseek-ai/dsh-client-ui-workspace',
  '@deepseek-ai/dsh-client-ui-user-questions', '@deepseek-ai/dsh-client-ui-input-trigger',
  '@deepseek-ai/dsh-client-ui-commands', '@deepseek-ai/dsh-client-ui-conversation', '@veewo/dsh-better-tasks',
]
const expected = baseline
assert.deepEqual(pkg.assets.map(asset => asset.name).sort(), [...expected].sort())
for (const asset of pkg.assets) {
  assert.match(asset.clientPath, /^(?!.*\.\.)[a-zA-Z0-9_/.-]+\.js$/)
  const dir = join(profile, 'node_modules', asset.name)
  const actual = await realpath(join(dir, asset.clientPath))
  assert.ok(actual.toLowerCase().startsWith((join(profile, 'node_modules') + sep).toLowerCase()), `Outside isolated pnpm root: ${asset.name}`)
  const manifest = await json(join(dir, 'package.json'))
  assert.equal(manifest.name, asset.name)
  assert.equal(manifest.version, asset.version)
  const bytes = await readFile(actual)
  assert.equal(sha(bytes), asset.clientSha256, asset.name)
  let js = bytes.toString('utf8').replace(/(?:\r?\n)?\/\/# sourceURL=[^\r\n]*(?:\r?\n)?$/, '').replace(/(?:\r?\n)?\/\/# sourceMappingURL=[^\r\n]*(?:\r?\n)?$/, '')
  if (!js.endsWith('\n')) js += '\n'
  installed.set(asset.name, { archiveClientSha256: asset.clientSha256, executableSha256: sha(js + ';\n') })
}
if (action === 'verify') {
  console.log(`Offline audit only: ${installed.size} exact clients inside ${root}`)
} else {
  assert.equal(action, 'observe')
  const port = Number(portText)
  assert.ok(Number.isSafeInteger(port) && port > 0 && port < 65536)
  const seconds = Number(timeoutText)
  assert.ok(Number.isSafeInteger(seconds) && seconds >= 30 && seconds <= 300)
  const base = `http://127.0.0.1:${port}`
  const cdpErrors = []
  const deadline = Date.now() + seconds * 1000
  let shell, browser
  const record = { result: 'FAIL', fixture: pkg.kind, installed: Object.fromEntries(installed) }
  const out = join(root, 'browser-result.json')
  const sanitize = text => String(text).replace(/([?&]token=|Bearer\s+)[^&\s"']+/ig, '$1[redacted]')
  async function get(path) {
    const r = await fetch(base + path, { signal: AbortSignal.timeout(2500), redirect: 'error' })
    assert.ok(r.ok, `${path} returned ${r.status}`)
    return r.json()
  }
  async function connect(url, event) {
    const parsed = new URL(url)
    assert.equal(parsed.origin, `ws://127.0.0.1:${port}`)
    assert.match(parsed.pathname, /^\/devtools\/(page|browser)\/[A-Za-z0-9-]+$/)
    const ws = new WebSocket(parsed)
    const pending = new Map()
    let sequence = 0
    ws.addEventListener('message', ev => {
      const p = JSON.parse(ev.data)
      if (p.id === undefined) { event?.(p); return }
      const handlers = pending.get(p.id)
      if (!handlers) return
      pending.delete(p.id)
      clearTimeout(handlers.timer)
      if (p.error) handlers.reject(Error(p.error.message)); else handlers.resolve(p.result)
    })
    await new Promise((res, rej) => {
      const timer = setTimeout(() => { ws.close(); rej(Error('CDP open timeout')) }, 3500)
      ws.addEventListener('open', () => { clearTimeout(timer); res() }, { once: true })
      ws.addEventListener('error', () => { clearTimeout(timer); rej(Error('CDP connection error')) }, { once: true })
    })
    return {
      send(method, params = {}) {
        return new Promise((resolve, reject) => {
          const id = ++sequence
          const timer = setTimeout(() => { pending.delete(id); reject(Error(`${method} timed out`)) }, 9000)
          pending.set(id, { resolve, reject, timer })
          ws.send(JSON.stringify({ id, method, params }))
        })
      },
      close() { ws.close() },
    }
  }
  // Installed only on the sandbox renderer's one observer reload. Forward the
  // original factory unchanged; never instantiate a second Cordis registry.
  function captureSystem() {
    let facade
    Object.defineProperty(window, '__ModuleLoader__', {
      configurable: true,
      get() { return facade },
      set(value) {
        facade = value
        if (!value || value.__btCaptured) return
        value.__btCaptured = true
        const create = value.create
        value.create = function (...args) {
          const result = Reflect.apply(create, this, args)
          window.__btSystem = result
          return result
        }
      },
    })
  }
  function sampleCore() {
    const system = window.__btSystem
    if (!system?.entries?.loader) return null
    const { loader, state } = system.entries
    return {
      active: [...loader.entries()].filter(e => e.fiber?.state === 2).map(e => e.options.name),
      failures: state.getSnapshot().failures.map(f => f.id),
      layout: !!loader.ctx.get('layout'), workspace: !!loader.ctx.get('uiWorkspace'),
      conversation: !!loader.ctx.get('uiConversation'), sidebar: !!document.querySelector('aside.dbt-sidebar'),
    }
  }
  try {
    while (Date.now() < deadline) {
      const targets = await get('/json/list')
      const target = targets.find(o => o.type === 'page' && o.url === 'dsh-app://app/')
      if (target) { shell = await connect(target.webSocketDebuggerUrl, ev => {
        if (ev.method === 'Runtime.exceptionThrown') cdpErrors.push(sanitize(ev.params.exceptionDetails.exception?.description ?? ev.params.exceptionDetails.text))
        if (ev.method === 'Runtime.consoleAPICalled' && ev.params.type === 'error') cdpErrors.push(sanitize(ev.params.args.map(a => a.description ?? a.value ?? '').join(' ')))
      }); break }
      await delay(350)
    }
    assert.ok(shell, 'dsh-app://app/ target not seen; use isolated welcome Skip (no sign-in).')
    const evaluate = async expression => {
      const res = await shell.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (res.exceptionDetails) throw Error(sanitize(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text))
      return res.result.value
    }
    await shell.send('Runtime.enable')
    const before = await evaluate('Boolean(window.dshDesktop && location.href === "dsh-app://app/")')
    assert.ok(before, 'Desktop preload is not present on the initial shell')
    record.initialNativePreload = before
    const sample = '({ sidebar: Boolean(document.querySelector("aside.dbt-sidebar")), shell: location.href === "dsh-app://app/", native: Boolean(window.dshDesktop), loaderMode: window.__ModuleLoader__?.mode, boot: Boolean(window.__DSH_BOOT__) })'
    while (Date.now() < deadline) {
      try {
        record.workspaceBoot = await evaluate(sample)
        const { sidebar, shell: appPage, native, boot, loaderMode } = record.workspaceBoot
        if (sidebar && appPage && native && boot && loaderMode === 'live') break
      } catch (error) { if (!/context was destroyed|Cannot find context/i.test(error.message)) throw error }
      await delay(350)
    }
    assert.ok(record.workspaceBoot?.sidebar && record.workspaceBoot?.loaderMode === 'live', 'Native workspace and Better Tasks sidebar did not activate')
    await shell.send('Page.enable')
    await shell.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${captureSystem})()` })
    await shell.send('Page.reload',{ignoreCache:true})
    record.rendererRestartsForObserver = 1
    while(Date.now()<deadline){
      try {
        record.core = await evaluate(`(${sampleCore})()`)
        if(record.core?.sidebar && record.core.workspace && record.core.layout && record.core.conversation && [...expected,'@deepseek-ai/dsh-client-ui-session'].every(n=>record.core.active.includes(n)))break
      } catch(e) { if(!/context was destroyed|Cannot find context/i.test(e.message))throw e }
      await delay(300)
    }
    assert.ok(record.core?.sidebar && record.core.workspace && record.core.layout && record.core.conversation)
    assert.deepEqual(record.core.failures,[])
    assert.ok([...expected,'@deepseek-ai/dsh-client-ui-session'].every(n=>record.core.active.includes(n)))
    const facts = await evaluate(`(async () => {
      const boot = window.__DSH_BOOT__;
      if (location.href !== 'dsh-app://app/' || window.__ModuleLoader__?.mode !== 'live' || !document.querySelector('aside.dbt-sidebar')) throw Error('No activated Better Tasks sidebar');
      const requirements = ${JSON.stringify(expected)};
      const checks = [];
      for (const name of requirements) {
        const row = boot.entries.find(row=>row.id===name);
        if (!row) throw Error('Missing boot row: '+name);
        const url = new URL(row.url, location.href);
        if (url.protocol !== 'dsh-app:' || url.hostname !== 'app' || !url.pathname.startsWith('/plugins/')) throw Error('Non-desktop client URL: '+name);
        const res = await fetch(url, { redirect: 'error' });
        const js = (await res.text()).replace(/^\\/\\/# sourceMappingURL=[^\\r\\n]*(?:\\r?\\n)?$/m, '');
        const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(js)))].map(x=>x.toString(16).padStart(2,'0')).join('');
        checks.push({ name, status:res.status, servedExecutableSha256:hex });
      }
      const resourceNames = new Set(performance.getEntriesByType('resource').map(r => r.name));
      const bootBatches = boot.batches.filter(b => b.phase === 'bootstrap' || b.phase === 'application');
      const started = [...new Set(bootBatches.filter(b => resourceNames.has(new URL(b.url,location.href).href)).flatMap(b => b.entries))];
      return { release:boot.release, configured:boot.entries.map(e=>e.id), startupResources:started,
        compositorLoaded:window.__ModuleLoader__.mode==='live', checks, nativePreload:Boolean(window.dshDesktop) };
    })()`)
    record.release = facts.release
    record.configuredEntries = facts.configured.length
    record.startupCandidateResources = expected.filter(name => facts.startupResources.includes(name))
    record.nativePreload = facts.nativePreload
    record.errors = [...new Set(cdpErrors)].map(sanitize)
    record.checks = facts.checks.map(check => ({ ...check, match: check.status === 200 && installed.get(check.name)?.executableSha256 === check.servedExecutableSha256 }))
    assert.equal(facts.release?.version, pkg.dshVersion)
    for (const slug of ['session','workspace','layout','conversation']) assert(facts.configured.includes('@deepseek-ai/dsh-client-ui-'+slug))
    assert.ok(facts.nativePreload && facts.compositorLoaded)
    assert.ok(expected.every(name => facts.configured.includes(name)))
    // Electron's local dsh-app: handler does not necessarily populate resource
    // timing for bootstrap batches. Actual sidebar DOM plus native boot table
    // and exact executable-response bytes are the startup proof.
    record.resourceTimingExposesStartupBatches = record.startupCandidateResources.length > 0
    assert.ok(!facts.configured.some(name => /cindy-host|dsh-client-ui-sidebar$/.test(name)))
    assert.equal(record.errors.length, 0)
    assert.ok(record.checks.length === expected.length && record.checks.every(row => row.match))
    record.result = 'PASS'
  } catch (error) { record.error = sanitize(error.message) }
  finally {
    await writeFile(out, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' })
    shell?.close()
    try {
      browser = await connect((await get('/json/version')).webSocketDebuggerUrl)
      await browser.send('Browser.close')
    } catch {} finally { browser?.close() }
    process.exitCode = record.result === 'PASS' ? 0 : 1
  }
}
