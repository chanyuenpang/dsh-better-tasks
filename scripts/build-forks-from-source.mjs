// Build the client-UI forks from the pinned upstream source tag.
//
// Why source and not the published lib/client.js: the npm tarballs ship only built
// `lib/` (the `"./src/*"` export maps to files that are not published), so patching
// built JS is the only option when no source is available. The tag is available, so
// the fork is a real source fork: reviewed `src/` deltas on top of a pinned tag,
// built through the unmodified official tsdown preset.
//
// The build root is deliberately standalone. The official preset's node half needs a
// workspace-wide `tsc -b` project graph, which the fork does not change. With
// DSH_BUILD_FACE unset the preset's client entry is `src/client/index.ts`, so a
// client-only build goes straight from TSX to the browser artifact and needs only the
// preset plus the four monorepo-internal modules it imports.
//
// Verified: building an UNMODIFIED 0.2.0-rc.2 ui-layout this way reproduces the
// published npm artifact exactly, up to seed-derived CSS class hashes and build-path
// region comments (see scripts/compare-client-bundles.mjs).
//
// usage:
//   node scripts/build-forks-from-source.mjs --stage          # (re)create .srcbuild from the tag
//   node scripts/build-forks-from-source.mjs --build          # build every slug that has a src patch
//   node scripts/build-forks-from-source.mjs --emit-patch ui-layout
//   node scripts/build-forks-from-source.mjs --source <extracted-tag-dir> ...

import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { applyPatch, createTwoFilesPatch, parsePatch } from 'diff'
import { assertForkExternals, assertResolvedBuildLog } from './verify-fork-externals.mjs'
import { resolveLine, requestedVersion, slugs } from './fork-versions.mjs'

const run = promisify(execFile)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const buildRoot = join(root, '.srcbuild')

const flag = (name) => process.argv.includes(`--${name}`)
const valueOf = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`)
  return at === -1 ? fallback : process.argv[at + 1]
}

// The target line. Without --version this is the active line from source.lock.json, so
// the historical single-line workflow is unchanged; with --version it is any line
// registered in provenance/versions.json.
const line = resolveLine(requestedVersion())
const lock = line
const tag = lock.tag
const commit = lock.commit
// Overlay files that differ per line live in src-overlay/<slug>/<overlayVariant>/.
// The default variant is the flat src-overlay/<slug>/ tree.
const overlayVariant = valueOf('variant', line.overlayVariant ?? 'default')

const sourceRoot = await resolveSourceRoot()
if (sourceRoot === null) {
  throw new Error(
    `upstream source tree unavailable. Vendor the pinned tarball at `
    + `third_party/source/${tag}.tar.gz (sha256 ${lock.tarballSha256}), or pass `
    + `--source <extracted tag dir>.`,
  )
}

/**
 * Locate the pinned tag source tree.
 *
 * The vendored tarball is the pinned artifact, so it is verified and extracted into a
 * temp cache rather than committed as an expanded tree.
 * @returns the extracted repository root, or null when neither source is available.
 */
async function resolveSourceRoot() {
  const explicit = valueOf('source', null)
  if (explicit !== null) {
    if (!existsSync(explicit)) throw new Error(`--source does not exist: ${explicit}`)
    return explicit
  }
  const tarball = join(root, 'third_party', 'source', `${tag}.tar.gz`)
  if (!existsSync(tarball)) return null
  const digest = createHash('sha256').update(await readFile(tarball)).digest('hex')
  if (digest !== lock.tarballSha256) {
    throw new Error(`vendored source tarball sha256 mismatch: expected ${lock.tarballSha256}, got ${digest}`)
  }
  const cache = join(tmpdir(), `dsh-src-${tag}`)
  const repoRoot = join(cache, `deepseek-harness-${tag}`)
  if (!existsSync(repoRoot)) {
    console.log(`extracting ${tag} source to ${cache}`)
    await mkdir(cache, { recursive: true })
    // Avoid GNU tar's drive-letter remote syntax without flags that bsdtar rejects.
    await run('tar', ['-xzf', basename(tarball), '-C', cache], { cwd: dirname(tarball) })
  }
  return repoRoot
}

const clean = (value) => value.replace(/^\uFEFF/, '')
const slash = (value) => value.replaceAll('\\', '/')
const filesBelow = async (dir) => {
  const out = []
  const walk = async (at) => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      const child = join(at, entry.name)
      if (entry.isDirectory()) await walk(child)
      else if (entry.isFile()) out.push(child)
    }
  }
  await walk(dir)
  return out
}

// ---------------------------------------------------------------- stage

async function stage() {
  // Keep node_modules: re-staging is a routine step and the toolchain install is slow.
  await rm(join(buildRoot, 'packages'), { recursive: true, force: true })
  await rm(join(buildRoot, 'scripts'), { recursive: true, force: true })
  await mkdir(join(buildRoot, 'packages', 'client', 'modules', 'src', 'client'), { recursive: true })
  await mkdir(join(buildRoot, 'packages', 'client', 'web', 'src'), { recursive: true })
  await mkdir(join(buildRoot, 'scripts'), { recursive: true })

  // The official preset and the four monorepo-internal modules it imports.
  await cp(join(sourceRoot, 'packages', 'client', 'tsdown.client.ts'), join(buildRoot, 'packages', 'client', 'tsdown.client.ts'))
  await cp(join(sourceRoot, 'scripts', 'client-build-environment.ts'), join(buildRoot, 'scripts', 'client-build-environment.ts'))
  await cp(join(sourceRoot, 'scripts', 'bundle-input-isolation.ts'), join(buildRoot, 'scripts', 'bundle-input-isolation.ts'))
  // 0.2.1-rc.2: the client preset also imports the experimental-package policy (it decides
  // whether a package name is exempt from the experimental banner). Staging without it leaves
  // tsdown unable to load its config at all.
  if (existsSync(join(sourceRoot, 'scripts', 'experimental-package-policy.ts'))) {
    await cp(join(sourceRoot, 'scripts', 'experimental-package-policy.ts'), join(buildRoot, 'scripts', 'experimental-package-policy.ts'))
  }
  await cp(join(sourceRoot, 'packages', 'client', 'modules', 'src', 'client'), join(buildRoot, 'packages', 'client', 'modules', 'src', 'client'), { recursive: true })
  // 0.2.2-rc.1: the preset resolves package assets through modules/src/assets.ts, so the
  // config file cannot even load without it next to the client manifest module.
  if (existsSync(join(sourceRoot, 'packages', 'client', 'modules', 'src', 'assets.ts'))) {
    await cp(join(sourceRoot, 'packages', 'client', 'modules', 'src', 'assets.ts'), join(buildRoot, 'packages', 'client', 'modules', 'src', 'assets.ts'))
  }
  // 0.3: the official preset shares chunk naming and validation with client-modules.
  const chunks = 'packages/client/modules/src/chunks.ts'
  if (existsSync(join(sourceRoot, chunks))) await cp(join(sourceRoot, chunks), join(buildRoot, chunks))
  // 0.4 shares manifest parsing between the Client preset and module loader.
  const protocol = 'packages/client/modules/src/protocol.ts'
  if (existsSync(join(sourceRoot, protocol))) await cp(join(sourceRoot, protocol), join(buildRoot, protocol))
  await cp(join(sourceRoot, 'packages', 'client', 'web', 'src', 'platform.ts'), join(buildRoot, 'packages', 'client', 'web', 'src', 'platform.ts'))
  for (const name of await readdir(sourceRoot)) {
    if (/^tsconfig.*\.json$/.test(name)) await cp(join(sourceRoot, name), join(buildRoot, name))
  }

  // The preset keeps only platform modules and `dsh.client.external` external; every
  // other bare import is resolved and INLINED. So the build root must be able to
  // resolve all of them, exactly as the monorepo can. Two gaps made that fail here,
  // and rolldown turned each into an external require() the runtime cannot answer:
  //
  //   1. third-party libraries (clsx) — the monorepo resolves them from its install;
  //      the standalone root declares only its toolchain, so they were absent.
  //   2. inline-safe @deepseek-ai wire layers (util-workspace-path,
  //      api-workspace-controller/default-workspace, ...) — the monorepo resolves
  //      them through the root tsconfig `paths` into the real source tree, but the
  //      standalone root carries only three of the hundreds of packages those
  //      entries point at.
  //
  // Fix 1: install the client packages' own third-party dependencies.
  const toolchain = { ...lock.buildToolchain }
  const alreadyPinned = new Set(Object.keys(toolchain))
  for (const slug of slugs) {
    const manifest = JSON.parse(await readFile(join(sourceRoot, 'packages', 'client', slug, 'package.json'), 'utf8'))
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const [name, range] of Object.entries(manifest[section] ?? {})) {
        // @deepseek-ai layers come from the tag source (fix 2); @types come from the
        // toolchain. Adding either from the registry would shadow the pinned pair.
        if (name.startsWith('@deepseek-ai/') || name.startsWith('@types/')) continue
        if (alreadyPinned.has(name)) continue
        alreadyPinned.add(name)
        toolchain[name] = range
      }
    }
  }

  // 0.3 inlines text-search. Its npm import must resolve from the standalone
  // install, not from the pristine tag cache (which has no node_modules).
  const search = 'packages/util/text-search'
  if (existsSync(join(sourceRoot, search, 'package.json'))) {
    const { dependencies } = JSON.parse(await readFile(join(sourceRoot, search, 'package.json'), 'utf8'))
    if (dependencies?.fuzzysort) {
      toolchain.fuzzysort = dependencies.fuzzysort
      await cp(join(sourceRoot, search, 'src'), join(buildRoot, search, 'src'), { recursive: true })
    }
  }

  // Fix 2: repoint the copied `paths` at the extracted tag source. Rewriting the
  // values is equivalent to the monorepo layout without copying hundreds of
  // packages, and every `--build` re-derives it from the vendored tarball.
  // Textual rather than JSON: the root configs are JSONC and carry comments, and a
  // reserialize would drop them (and the file's own explanatory header).
  for (const name of await readdir(buildRoot)) {
    if (!/^tsconfig.*\.json$/.test(name)) continue
    const configPath = join(buildRoot, name)
    const text = await readFile(configPath, 'utf8')
    if (!text.includes('./packages/')) continue
    const config = text.replace(/(["'])\.\/packages\//g, (_m, quote) => `${quote}${slash(sourceRoot)}/packages/`)
    await writeFile(configPath, existsSync(join(buildRoot, search, 'src'))
      ? config.replaceAll(`${slash(sourceRoot)}/${search}/src`, `${slash(buildRoot)}/${search}/src`)
      : config)
  }

  for (const slug of slugs) {
    await cp(join(sourceRoot, 'packages', 'client', slug), join(buildRoot, 'packages', 'client', slug), { recursive: true })
    await rm(join(buildRoot, 'packages', 'client', slug, 'tests'), { recursive: true, force: true })
    // Project references describe the workspace `tsc -b` graph; a client-only rolldown
    // build resolves types through the preset, and rolldown aborts on a dangling ref.
    const configPath = join(buildRoot, 'packages', 'client', slug, 'tsconfig.json')
    let config = JSON.parse(await readFile(configPath, 'utf8'))
    if (!config.extends && config.files?.length === 0 && existsSync(join(buildRoot, 'packages', 'client', slug, 'tsconfig.client.json'))) {
      config = JSON.parse(await readFile(join(buildRoot, 'packages', 'client', slug, 'tsconfig.client.json'), 'utf8'))
    }
    delete config.references
    await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`)
    // Client-only face: the official preset verbatim, minus the node half.
    // 0.2.1-rc.2 changed clientBundle's first argument from the package NAME to the package
    // DIRECTORY (it now reads `<dir>/package.json` itself), so the generated config passes
    // import.meta.dirname and keeps the node-half filter on the same package name.
    await writeFile(join(buildRoot, 'packages', 'client', slug, 'tsdown.build.ts'), `// Generated by scripts/build-forks-from-source.mjs -- do not edit.
import { clientBundle } from '../tsdown.client.ts'

const base = clientBundle(import.meta.dirname, ['lib/types/index.js'])

export default (inlineConfig) => base(inlineConfig).filter((config) => config.name !== ${JSON.stringify(`@deepseek-ai/dsh-client-${slug}`)})
`)
  }

  const manifest = {
    name: 'dsh-client-ui-fork-srcbuild',
    private: true,
    type: 'module',
    version: lock.version,
    description: 'Generated standalone source-build root for the better-tasks client UI forks.',
    devDependencies: toolchain,
  }
  await writeFile(join(buildRoot, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)

  console.log(`staged ${tag} source at .srcbuild (${slugs.length} packages)`)
  // Reinstall whenever the declared set changes. The install used to be gated on
  // "tsdown is present", so a dependency added later stayed missing while the build
  // kept succeeding with an external require() nobody serves.
  const fingerprint = createHash('sha256').update(JSON.stringify(manifest.devDependencies)).digest('hex')
  const marker = join(buildRoot, 'node_modules', '.dsh-fork-deps')
  const installed = existsSync(marker) ? (await readFile(marker, 'utf8')).trim() : null
  if (installed !== fingerprint) {
    console.log(installed === null ? 'installing build toolchain...' : 'build dependencies changed; reinstalling...')
    await run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: buildRoot, shell: true })
    await writeFile(marker, fingerprint)
  }
}

// ---------------------------------------------------- a layer / b layer split
//
// The fork is deliberately two layers, and the split is what makes a dsh upgrade
// mechanical:
//
//   b layer = the pristine upstream package, copied by stage() and never edited
//   a layer = src-overlay/<slug>/**  our own files, copied on top verbatim
//             src-patches/<slug>/*.patch  the few hunks that must live in a b-layer
//                                          file, kept as small as possible
//
// Overlay files used to be encoded as "creation hunks" inside the recorded patch.
// That made every upgrade look like a 48-file merge even though 16 of those files
// are entirely ours and could never conflict. Keeping them as real files in a real
// directory means an upgrade reads them, does not diff them, and the review surface
// is only the patch.
//
// Build order is therefore: stage upstream -> overlay -> patches. Overlay first is
// required: a recorded patch may edit a file that only exists in our layer.

const overlayDirFor = (slug) => join(root, 'src-overlay', slug)
const patchDirFor = (slug) => join(root, 'src-patches', slug)

/**
 * The overlay source for one slug.
 *
 * A takeover is a rewrite of an upstream module's algorithm, and upstream may reshape
 * that module's API between lines. When our version has to diverge per line, it lives
 * in src-overlay/<slug>/<variant>/; the flat src-overlay/<slug>/ tree remains the
 * default and is used when no variant directory exists.
 * @param slug - fork package name.
 * @returns absolute directory holding this line's a-layer files.
 */
function overlaySourceFor(slug) {
  const variantDir = join(overlayDirFor(slug), overlayVariant)
  if (overlayVariant !== 'default' && existsSync(variantDir)) return variantDir
  return overlayDirFor(slug)
}

/**
 * Whether a slug has any a-layer files.
 * @param slug - fork package name.
 * @returns true when src-overlay/<slug> exists.
 */
function hasOverlay(slug) {
  return existsSync(overlayDirFor(slug))
}

/**
 * Copy the a layer over the staged b layer.
 *
 * Files land at their final package-relative path, so an overlay file may sit
 * anywhere under `src/`, including next to the upstream modules it wraps.
 * @param slug - fork package name.
 * @returns number of files copied.
 */
async function applyOverlay(slug) {
  const dir = overlaySourceFor(slug)
  if (!existsSync(dir)) return 0
  // A variant directory is scanned as its own root, so paths inside it are already
  // package-relative. A flat default tree is scanned the same way.
  const packageRoot = join(buildRoot, 'packages', 'client', slug)
  const files = await filesBelow(dir)
  for (const file of files) {
    const target = join(packageRoot, 'src', relative(dir, file))
    await mkdir(dirname(target), { recursive: true })
    await cp(file, target)
  }
  return files.length
}

/**
 * Whether a slug has anything at all to build: our layer or an upstream edit.
 * @param slug - fork package name.
 * @returns true when the slug is part of the fork library.
 */
async function isForked(slug) {
  return hasOverlay(slug) || (await recordedPatches(slug)) !== null
}

/**
 * Normalize a patch path: forward slashes, and escaped-backslash segments from the
 * recorded (Windows-generated) diffs turned into real separators. Without this the
 * segment literal `client\\index.ts` is treated as a directory name.
 * @param value - raw path from the patch header.
 * @returns a clean package-relative-safe path.
 */
const patchPath = (value) => slash(value).replace(/\\+/g, '/').replaceAll('//', '/')

/**
 * Candidate patch files for one slug, in application order.
 *
 * A per-line patch is the normal case. When a line has no patch of its own, the patch
 * recorded for the newest line STRICTLY OLDER than the target is the legitimate
 * starting point: this fork's upstream edits are almost entirely additive, and any hunk
 * upstream has since absorbed fails loudly in applyFilePatch rather than being silently
 * reapplied. A patch recorded for a NEWER line is never used — it was written against
 * source this build does not have.
 * @param slug - fork package name.
 * @returns absolute paths to try, or null when the slug records no patch at all.
 */
async function recordedPatches(slug) {
  const dir = patchDirFor(slug)
  if (!existsSync(dir)) return null
  const own = join(dir, `${lock.version}-better-tasks.patch`)
  if (existsSync(own)) return [own]
  const older = (await readdir(dir))
    .filter((name) => name.endsWith('-better-tasks.patch'))
    .map((name) => ({ name, version: name.slice(0, -'-better-tasks.patch'.length) }))
    .filter((entry) => compareVersions(entry.version, lock.version) < 0)
    .sort((a, b) => compareVersions(b.version, a.version))
  return older.length === 0 ? null : [join(dir, older[0].name)]
}

/**
 * Compare two dsh version strings the way the semver prerelease ordering does.
 *
 * Good enough for the numeric-with-prerelease-tag shapes this repository records
 * (`0.2.2-rc.1`, `0.2.2-alpha.3`); it only needs a total order, not full semver.
 * @param left - version string.
 * @param right - version string.
 * @returns negative when left < right, positive when left > right, 0 when equal.
 */
function compareVersions(left, right) {
  const split = (value) => value.split(/[.+-]/)
  const a = split(left)
  const b = split(right)
  for (let at = 0; at < Math.max(a.length, b.length); at += 1) {
    const x = a[at]
    const y = b[at]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = Number(x)
    const ny = Number(y)
    const bothNumeric = !Number.isNaN(nx) && !Number.isNaN(ny)
    if (bothNumeric) {
      if (nx !== ny) return nx < ny ? -1 : 1
      continue
    }
    // A prerelease identifier sorts before a numeric one, per semver.
    if (!Number.isNaN(nx)) return 1
    if (!Number.isNaN(ny)) return -1
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/**
 * Apply one file patch, detecting stale application explicitly.
 *
 * A patch with no context lines that removes as many lines as the whole file (the
 * signature of a generated type/dictionary replacement) can "apply" at a wrong offset,
 * because the diff library only checks the removed lines against a guessed location.
 * For those hunks the line count is pinned to the staged file so they cannot land at a
 * stale position.
 * @param before - current file contents.
 * @param filePatch - one parsed file patch.
 * @param rel - path, for error messages.
 * @returns patched contents.
 */
function applyFilePatch(before, filePatch, rel) {
  const removed = filePatch.hunks.reduce((total, hunk) => total + (hunk.oldLines ?? 0), 0)
  const claimsWholeFile = filePatch.hunks.some((hunk) => (hunk.oldLines ?? 0) > 0
    && hunk.lines.every((line) => line.startsWith('-') || line.startsWith('+')))
  if (claimsWholeFile) {
    const actual = before.split('\n').length - (before.endsWith('\n') ? 1 : 0)
    if (removed !== actual) {
      throw new Error(
        `${rel}: patch replaces ${removed} lines but the staged upstream file has ${actual}; `
        + 'this upstream file changed shape on this line — re-emit the patch for it',
      )
    }
  }
  const next = applyPatch(before, filePatch)
  if (next === false) throw new Error(`patch no longer applies: ${rel}`)
  return next
}

async function applyRecordedPatches(slug) {
  const paths = await recordedPatches(slug)
  if (paths === null) return false
  const packageRoot = join(buildRoot, 'packages', 'client', slug)
  for (const file of paths) {
    for (const filePatch of parsePatch(clean(await readFile(file, 'utf8')))) {
      const rel = patchPath(filePatch.newFileName ?? '').replace(/^[ab]\//, '')
      if (!rel.startsWith(`packages/client/${slug}/`)) {
        throw new Error(`${slash(file)} targets ${rel}, outside packages/client/${slug}/`)
      }
      const target = join(packageRoot, rel.slice(`packages/client/${slug}/`.length))
      // A creation patch has no target on disk yet; treat a missing file as empty.
      let before = ''
      try {
        before = await readFile(target, 'utf8')
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      await writeFile(target, applyFilePatch(before, filePatch, rel))
    }
  }
  return true
}

async function emitPatch(slug) {
  const pristine = join(sourceRoot, 'packages', 'client', slug)
  const forked = join(buildRoot, 'packages', 'client', slug)
  const pristineFiles = await filesBelow(join(pristine, 'src'))
  const parts = []
  const seen = new Set()
  for (const file of pristineFiles) {
    const rel = slash(relative(pristine, file))
    seen.add(rel)
    const before = await readFile(file, 'utf8')
    const after = await readFile(join(forked, rel), 'utf8')
    if (before === after) continue
    parts.push(createTwoFilesPatch(
      `a/packages/client/${slug}/${rel}`,
      `b/packages/client/${slug}/${rel}`,
      before,
      after,
      '',
      '',
      { context: 3 },
    ))
  }
  // Files the fork ADDS are the a layer and live in src-overlay/<slug>/, so they
  // are no longer emit targets. The loop above already reports any difference
  // between a pristine file and its staged copy, which is exactly the patch.
  if (parts.length === 0) throw new Error(`${slug}: .srcbuild source is identical to the tag; nothing to emit`)
  await mkdir(patchDirFor(slug), { recursive: true })
  const out = join(patchDirFor(slug), `${lock.version}-better-tasks.patch`)
  await writeFile(out, parts.join(''), 'utf8')
  console.log(`emitted ${slash(relative(root, out))} (${parts.length} files, ${(await stat(out)).size} bytes)`)
}

// ---------------------------------------------------------------- build

const sha256 = (value) => createHash('sha256').update(value).digest('hex')

/** Replaced per slug with that fork's own source hash; see the stamp below. */
const BUILD_REVISION_PLACEHOLDER = '__BUILD_REVISION__'

async function build() {
  const env = {
    ...process.env,
    DSH_CLIENT_COMMIT_HASH: commit,
    DSH_CLIENT_TITLE: lock.title,
    DSH_CLIENT_BUILD_PROFILE: lock.profile,
    NODE_ENV: 'production',
  }
  const results = []
  for (const slug of slugs) {
    if (!(await isForked(slug))) {
      results.push([slug, 'SKIP', 'no a layer and no src-patches recorded; forks/ left untouched'])
      continue
    }
    await stage_package_check(slug)
    // Order matters: our files land first so a recorded patch can edit a file
    // that only exists in our layer.
    const overlayFiles = await applyOverlay(slug)
    await applyRecordedPatches(slug)
    // Run the staged tool with this exact Node, not npx's potentially older runtime.
    const tsdown = await run(process.execPath, [join(buildRoot, 'node_modules/tsdown/dist/run.mjs'), '--config', 'tsdown.build.ts'], {
      cwd: join(buildRoot, 'packages', 'client', slug),
      env,
    })
    // rolldown does NOT fail an unresolvable bare import: tsdown decides the
    // specifier is not external, resolution fails, and rolldown downgrades to an
    // `[UNRESOLVED_IMPORT]` warning while emitting an external `require()` anyway.
    // The runtime has no module-table row for that specifier, so the client plugin
    // fails to instantiate in the browser while every Host-side check still passes.
    // Turn that warning into a build failure.
    const log = `${tsdown.stdout ?? ''}${tsdown.stderr ?? ''}`
    assertResolvedBuildLog(log, slug)
    const built = await readFile(join(buildRoot, 'packages', 'client', slug, 'lib', 'client.js'), 'utf8')
    // Stamp the fork's own build revision into its region-boundary error payload.
    // The browser's localStorage is an append log, so a record only proves which
    // build produced it if it carries that build's revision. Hashed over the staged
    // source, which is deterministic and computable before the artifact exists.
    let stamped = built
    if (stamped.includes(BUILD_REVISION_PLACEHOLDER)) {
      const hash = createHash('sha256')
      const sources = (await filesBelow(join(buildRoot, 'packages', 'client', slug, 'src'))).sort()
      for (const file of sources) hash.update(await readFile(file))
      stamped = stamped.replaceAll(BUILD_REVISION_PLACEHOLDER, hash.digest('hex'))
      if (stamped.includes(BUILD_REVISION_PLACEHOLDER)) {
        throw new Error(`${slug}: build revision placeholder survived the stamp`)
      }
    }
    // Gate the exact bytes before publishing them to the release staging tree.
    // A warning-format change must never let an unsupported require() slip through.
    assertForkExternals(slug, stamped, { version: lock.version })
    // Staged under forks-<version>/, not forks/: `npm run build:fork` regenerates
    // forks/ from the active baseline's patches, and the active baseline stays on the
    // previous dsh line until every slug has a source patch.
    await mkdir(join(root, `forks-${lock.version}`, slug, 'lib'), { recursive: true })
    await writeFile(join(root, `forks-${lock.version}`, slug, 'lib', 'client.js'), stamped)
    results.push([slug, 'BUILT', `${stamped.length} bytes, sha256 ${sha256(stamped).slice(0, 16)}...`])
  }
  console.log('')
  for (const [slug, state, detail] of results) console.log(`${state.padEnd(6)} ${slug.padEnd(20)} ${detail}`)
}

async function stage_package_check(slug) {
  const dir = join(buildRoot, 'packages', 'client', slug)
  if (!existsSync(dir)) throw new Error(`${slug}: .srcbuild is not staged; run --stage first`)
}

// ---------------------------------------------------------------- main

if (flag('test-source')) {
  // Tests execute the patched TS contracts but do not need to rebuild or mutate
  // accepted fork artifacts. Re-stage only the generated, ignored source tree.
  if (slash(relative(root, resolve(buildRoot, 'packages'))) !== '.srcbuild/packages') {
    throw new Error('Refusing to replace source outside the generated .srcbuild/packages tree')
  }
  if (slash(relative(root, resolve(buildRoot, 'scripts'))) !== '.srcbuild/scripts') {
    throw new Error('Refusing to replace source outside the generated .srcbuild/scripts tree')
  }
  await stage()
  for (const slug of slugs) {
    await applyOverlay(slug)
    await applyRecordedPatches(slug)
  }
  console.log('a layer staged over pristine sources; accepted fork lib artifacts were not rebuilt')
}
if (flag('stage')) await stage()
if (flag('emit-patch')) await emitPatch(valueOf('emit-patch', 'ui-layout'))
if (flag('build')) {
  // Always re-stage: the recorded patches must apply to pristine tag sources, and a
  // previous build already applied them in place.
  await stage()
  await build()
}
if (!flag('stage') && !flag('build') && !flag('emit-patch') && !flag('test-source')) {
  console.log('nothing to do; pass --stage, --test-source, --emit-patch <slug>, or --build')
}
