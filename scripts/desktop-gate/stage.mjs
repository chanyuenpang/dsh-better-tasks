// Run with the signed Desktop installation's bundled Node, never in the live profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { root, slugs } from '../fork-versions.mjs'

const json = path => JSON.parse(readFileSync(path, 'utf8'))
const write = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const hashes = dir => Object.fromEntries(['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'cordis.patch.yml']
  .map(file => [file, sha(join(dir, file))]))
assert.equal(process.env.DSH_PROFILE, 'desktop')
const live = realpathSync(process.env.DSH_PROFILE_DIR)
const runtime = join(dirname(process.env.DSH_NODE_EXECUTABLE), 'resources/runtime/primary-runtime/dependencies')
assert.equal(realpathSync(process.execPath), realpathSync(join(runtime, 'node/bin/node.exe')))
const release = realpathSync(process.argv[2])
const manifest = json(join(release, 'release-manifest.json'))
const { assets, dshVersion, tasksVersion, id } = manifest
const main = '@veewo/dsh-better-tasks'
assert.equal(id, `dsh-v${dshVersion}-tasks-v${tasksVersion}`)
assert.equal(dshVersion, json(join(runtime, '../runtime.json')).desktopVersion)
assert.deepEqual(assets.map(a => a.name).sort(), [main, ...slugs.map(s => '@deepseek-ai/dsh-client-' + s)].sort())
const sourceHashes = hashes(live)
const source = json(join(live, 'package.json'))
const selected = source.dsh.profile.bundles.filter(n => n !== 'dsh-cindy-host')
if (!selected.includes(main)) selected.push(main)
const dependencies = { ...source.dependencies }
for (const asset of assets) {
  assert.equal(asset.version, asset.name === main ? tasksVersion : dshVersion)
  assert.equal(asset.filename, `${asset.name.slice(1).replace('/', '-')}-${asset.version}.tgz`)
  assert.equal(basename(asset.filename), asset.filename)
  const archive = join(release, asset.filename)
  assert.equal(sha(archive), asset.archiveSha256)
  dependencies[asset.name] = 'file:' + archive.replaceAll('\\', '/')
}
const base = resolve(root, '.local/desktop-gate')
const tag = 'run-' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z-' + randomBytes(3).toString('hex')
const run = join(base, 'runs', tag)
const profile = join(run, 'home/profiles/desktop')
mkdirSync(join(base, 'runs'), { recursive: true })
assert.equal(realpathSync(join(base, 'runs')), join(base, 'runs'))
mkdirSync(run)
for (const dir of ['home/profiles/desktop', 'os-home/AppData/Local', 'os-home/AppData/Roaming', 'tmp', 'install-tmp', 'agents', 'workspace']) {
  mkdirSync(join(run, dir), { recursive: true })
}
// Never pass a live link or profile subtree through. Freeze the reviewed viewer payload only.
for (const [name, spec] of Object.entries(dependencies)) {
  if (spec.startsWith('link:')) {
    assert.equal(name, 'dsh-better-file-viewer', `Review and isolate link: ${name}`)
    const src = realpathSync(join(live, 'node_modules', name))
    const viewer = join(run, 'file-viewer')
    mkdirSync(join(viewer, 'locale'), { recursive: true })
    for (const dir of ['', 'locale']) for (const file of readdirSync(join(src, dir))) {
      if (dir ? !/^[\w-]+\.json$/.test(file) : !/^(client[\w.-]*\.js|index\.js|package\.json|cordis\.patch\.yml|icon\.svg)$/.test(file)) continue
      copyFileSync(join(src, dir, file), join(viewer, dir, file))
    }
    dependencies[name] = 'link:' + viewer.replaceAll('\\', '/')
  } else if (spec.startsWith('file:')) {
    assert.match(spec, /^file:[a-z]:[\\/].+\.tgz$/i, `Review local source: ${name}`)
  } else assert.match(spec, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/, `Review dependency: ${name}`)
}
write(join(profile, 'package.json'), { name: 'dsh-profile-desktop', private: true, dependencies, dsh: { profile: { bundles: selected } } })
for (const file of ['pnpm-workspace.yaml', 'pnpm-lock.yaml']) copyFileSync(join(live, file), join(profile, file))
// Reviewed rc.4 non-secret config. Compare with the intended deployment before each new run.
writeFileSync(join(profile, 'cordis.patch.yml'), `- id: dsh-cindy-host
  disabled: true
- id: cindy-host
  disabled: true
- id: ui-cua
  config:
    enabled: false
- id: desktop-product-telemetry
  disabled: true
- id: webserver
  config:
    host: 127.0.0.1
    port: 0
- id: ui-conversation
  config:
    busyEnter: steer
- id: better-tasks-ui
  config:
    defaultTodoExpanded: true
    columnLayout: auto
    titleEmphasis: task
    sidebarView: tasks
`, { flag: 'wx' })
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(systemroot|windir|systemdrive|comspec|pathext|path)$/i.test(k)))
const home = join(run, 'install-home')
Object.assign(env, { DSH_HOME: join(run, 'home'), HOME: home, USERPROFILE: home, APPDATA: join(home, 'Roaming'),
  LOCALAPPDATA: join(home, 'Local'), TMP: join(run, 'install-tmp'), TEMP: join(run, 'install-tmp') })
execFileSync(process.execPath, [join(runtime, 'pnpm/bin/pnpm.mjs'), 'install', '--ignore-scripts', '--prefer-offline',
  '--no-frozen-lockfile', '--registry=https://registry.npmjs.org', '--store-dir=' + join(base, 'store'), '--cache-dir=' + join(base, 'cache')],
{ cwd: profile, env, stdio: 'inherit' })
for (const name of Object.keys(dependencies)) {
  assert(realpathSync(join(profile, 'node_modules', name)).startsWith(run + sep), `External link: ${name}`)
}
for (const asset of assets) {
  const pkg = join(profile, 'node_modules', asset.name)
  const installed = json(join(pkg, 'package.json'))
  assert.equal(installed.name, asset.name)
  assert.equal(installed.version, asset.version)
  if (asset.name === main) assert.equal(installed.engines.dsh, dshVersion)
  asset.clientPath = 'lib/client.js'
  assert.equal(sha(join(pkg, asset.clientPath)), asset.clientSha256)
}
write(join(run, 'prepared.json'), { kind: 'profile', id, dshVersion, selectedBundleOrder: selected, assets, sourceHashes, configHashes: hashes(profile) })
console.log(run)
