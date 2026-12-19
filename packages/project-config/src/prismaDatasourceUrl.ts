import fs from 'node:fs'

/**
 * The result of looking for the environment variable that the Prisma
 * config's `datasource.url` reads.
 *
 * Prisma CLI commands (like the `db push` used to reset the test database)
 * connect through `datasource.url` in `api/prisma.config.*`, not through
 * `DATABASE_URL`. When that expression reads a different variable, callers
 * that only override `DATABASE_URL` would point a destructive command at
 * whatever the other variable holds — the app database in a
 * `cedar setup neon` project, for instance.
 */
export type PrismaDatasourceUrlEnvVar =
  | { kind: 'no-config' }
  | { kind: 'env'; envVarName: string }
  | { kind: 'unknown'; reason: string }

// The first two recognize a standalone `url:` property line, with an
// optional trailing `//` comment. The last two recognize a property that
// follows `{ ` or `, ` on a single line, as in
// `datasource: { url: env('DATABASE_URL') },`.
const URL_ENV_VAR_PATTERNS = [
  /^\s*url: process\.env\.(\w+),?(\s*\/\/.*)?$/,
  /^\s*url: env\(['"](\w+)['"]\),?(\s*\/\/.*)?$/,
  /[{,] url: process\.env\.(\w+)(?:,| })/,
  /[{,] url: env\(['"](\w+)['"]\)(?:,| })/,
]

// A `url:` property in any other shape — a function call, a literal, a
// computed value. It means the config's url may be built in a way line
// scanning can't see, so the caller refuses to act on it.
const URL_PROPERTY = /(?:^|[{,])\s*url\s*:/

const DATASOURCE_PROPERTY = /(?:^|[{,])\s*datasource\s*:/

/**
 * Which parts of each line are code, as opposed to string literals and
 * comments. A property match may only anchor in code: text inside a string
 * can be shaped exactly like a property (`console.log('{ "url":
 * env("X") }')`), and a template literal can carry such a line across
 * several source lines, so the string state carries over between lines.
 *
 * The scan is approximate — it doesn't model regex literals or template
 * interpolations. Each approximation leaves some text looking like code
 * or vice versa; both directions err toward refusing, but a config that
 * leans on them should be treated as unresolvable rather than trusted.
 */
class CodeRegions {
  private inBlockComment = false
  private inString = false
  private quote = ''

  /**
   * Returns the code regions of one line as [start, end) offsets. Feeds
   * the scanner state, so lines must be passed in order and exactly once.
   */
  lineRegions(line: string): [number, number][] {
    const regions: [number, number][] = []
    // Inside a string or comment at the start of the line: nothing is code
    // until it closes, and `start` is set when it does.
    let start = this.inString || this.inBlockComment ? -1 : 0

    for (let i = 0; i < line.length; i++) {
      const c = line[i]

      if (this.inString) {
        if (c === '\\') {
          // Skip the escaped character.
          i++
        } else if (c === this.quote) {
          this.inString = false
          start = i + 1
        }

        continue
      }

      if (this.inBlockComment) {
        if (c === '*' && line[i + 1] === '/') {
          this.inBlockComment = false
          start = i + 2
          i++
        }

        continue
      }

      // Not inside a string or comment.
      if (c === "'" || c === '"' || c === '`') {
        if (start !== -1 && i > start) {
          regions.push([start, i])
        }

        this.inString = true
        this.quote = c
        start = -1

        continue
      }

      if (c === '/' && line[i + 1] === '/') {
        // A line comment ends the code part of the line; the pending
        // region is emitted up to here, and nothing after it is code.
        if (start !== -1 && i > start) {
          regions.push([start, i])
        }

        start = -1
        break
      }

      if (c === '/' && line[i + 1] === '*') {
        if (start !== -1 && i > start) {
          regions.push([start, i])
        }

        this.inBlockComment = true
        i++
        start = -1
      }
    }

    if (
      !this.inString &&
      !this.inBlockComment &&
      start !== -1 &&
      start < line.length
    ) {
      regions.push([start, line.length])
    }

    return regions
  }
}

/**
 * Runs a regex over a line and returns only the matches whose property
 * key lies inside the line's code regions — the key is what decides
 * whether a match is a real property, while the captured variable name
 * naturally sits inside the string literal that follows `env(`.
 *
 * @param keyword - The property name the match must anchor on (`url` or
 * `datasource`).
 */
function matchInCode(
  pattern: RegExp,
  line: string,
  regions: [number, number][],
  keyword: 'url' | 'datasource',
): RegExpExecArray[] {
  const global = new RegExp(
    pattern.source,
    pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g',
  )
  const matches: RegExpExecArray[] = []
  let match: RegExpExecArray | null

  while ((match = global.exec(line)) !== null) {
    if (match[0].length === 0) {
      break
    }

    const keywordIndex = match.index + match[0].indexOf(keyword)
    const inCode = regions.some(
      ([from, to]) =>
        keywordIndex >= from && keywordIndex + keyword.length <= to,
    )

    if (inCode) {
      matches.push(match)
    }
  }

  return matches
}

/**
 * Finds which environment variable the Prisma config's `datasource.url`
 * reads, so a caller can override that variable (and only that variable)
 * when it needs a Prisma CLI command to reach a different database.
 *
 * The config file is a plain js/ts file, so this can only recognize a
 * bounded set of forms rather than interpret the file:
 *
 * - `url: env('NAME')` and `url: process.env.NAME`, each either on its own
 *   line or inline in an object literal. Quoted property keys (`"url":`)
 *   are the same form.
 * - A config without a `datasource` property at all: there is no config
 *   url to override, and the connection comes from `schema.prisma`.
 *
 * Everything else — a url property that isn't one of those forms, several
 * conflicting url variables, a datasource block whose url never appears as
 * a recognizable property, any spread syntax that could define or replace
 * the url from elsewhere — resolves to `{ kind: 'unknown' }` so callers
 * fail closed instead of guessing at a destructive command's target. See
 * https://github.com/cedarjs/cedar/issues/3579.
 *
 * A quoted key is the same property to JavaScript, so `"url":` and
 * `"datasource":` are normalized to the unquoted form first. Matches may
 * only anchor in code, never inside a string literal or a comment, so
 * logged or commented text shaped like a property can't stand in for the
 * real one.
 *
 * @param prismaConfigPath - Absolute path to the Prisma configuration file
 */
export async function getPrismaDatasourceUrlEnvVar(
  prismaConfigPath: string,
): Promise<PrismaDatasourceUrlEnvVar> {
  let prismaConfig: string

  if (!fs.existsSync(prismaConfigPath)) {
    // No Prisma config file: there is no config url to override, and the
    // connection comes from schema.prisma's datasource.
    return { kind: 'no-config' }
  }

  try {
    prismaConfig = await fs.promises.readFile(prismaConfigPath, 'utf-8')
  } catch {
    return { kind: 'unknown', reason: 'the Prisma config file is unreadable' }
  }

  const envVarNames = new Set<string>()
  let unclassifiableUrlProperties = 0
  let hasDatasourceProperty = false
  const codeRegions = new CodeRegions()

  for (const line of prismaConfig.split('\n')) {
    // A quoted key is the same property to JavaScript, so `"url":` and
    // `"datasource":` are normalized to the unquoted form the patterns
    // recognize. The regions below are computed on the normalized line.
    const sourceLine = line.replace(/['"](url|datasource)['"](\s*:)/g, '$1$2')
    const regions = codeRegions.lineRegions(sourceLine)

    // A line entirely inside a string or comment carries no code.
    if (regions.length === 0) {
      continue
    }

    // A spread (or rest) can define or replace the datasource's url from
    // outside the recognizable forms, in a way line scanning can't see —
    // even next to a recognized url property, a later spread wins. Any
    // `...` in code counts, whatever sits between it and its operand.
    const codeText = regions
      .map(([from, to]) => sourceLine.slice(from, to))
      .join('')

    if (codeText.includes('...')) {
      return {
        kind: 'unknown',
        reason:
          'the config uses spread syntax, so the datasource url may be defined elsewhere',
      }
    }

    if (
      matchInCode(DATASOURCE_PROPERTY, sourceLine, regions, 'datasource')
        .length > 0
    ) {
      hasDatasourceProperty = true
    }

    const urlProperties = matchInCode(URL_PROPERTY, sourceLine, regions, 'url')
    const classified = URL_ENV_VAR_PATTERNS.map((pattern) =>
      matchInCode(pattern, sourceLine, regions, 'url'),
    )
      .flat()
      .at(0)

    if (classified) {
      envVarNames.add(classified[1])

      // Two url properties on one line (an object literal can't be
      // trusted to say which one wins) are as unclassifiable as none.
      if (urlProperties.length > 1) {
        unclassifiableUrlProperties++
      }

      continue
    }

    // A url property in a form the patterns can't classify. It might be
    // the datasource's url, built in a way line scanning can't see —
    // refuse rather than assume the datasource reads DATABASE_URL.
    unclassifiableUrlProperties += urlProperties.length
  }

  if (!hasDatasourceProperty) {
    // Without a datasource property in the config there is no config url
    // to override: the connection comes from schema.prisma's datasource,
    // whose `url = env("DATABASE_URL")` line reads the environment the
    // same way, and a schema that names no url at all makes the command
    // fail before it can touch any database.
    return { kind: 'env', envVarName: 'DATABASE_URL' }
  }

  if (unclassifiableUrlProperties > 0) {
    return {
      kind: 'unknown',
      reason: `the datasource url is not one of the recognized forms env('VAR') or process.env.VAR (${unclassifiableUrlProperties} unclassifiable url propert${unclassifiableUrlProperties === 1 ? 'y' : 'ies'})`,
    }
  }

  if (envVarNames.size === 0) {
    return {
      kind: 'unknown',
      reason:
        'the config has a datasource block but no recognizable url property',
    }
  }

  if (envVarNames.size > 1) {
    return {
      kind: 'unknown',
      reason: `the config names several different datasource url env vars (${[...envVarNames].join(', ')})`,
    }
  }

  return { kind: 'env', envVarName: [...envVarNames][0] }
}
