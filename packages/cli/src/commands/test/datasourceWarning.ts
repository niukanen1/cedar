import Enquirer from 'enquirer'

import { getPaths, getPrismaDatasourceUrlEnvVar } from '@cedarjs/project-config'

// Prisma CLI commands (like the `db push` used to reset the test database)
// connect through `datasource.url` in `api/prisma.config.*`, not through
// DATABASE_URL. A project can point that at any variable — `cedar setup
// neon` writes `url: env('DIRECT_DATABASE_URL')`, for instance. The test
// environment (`CedarApiVitestEnv` in @cedarjs/testing) resolves
// the variable and points it at the test database for the reset command,
// so the reset reaches the test database rather than whatever the
// variable holds.
// See https://github.com/cedarjs/cedar/issues/3579.
//
// The variable resolution lives in @cedarjs/project-config
// (`getPrismaDatasourceUrlEnvVar`) so both the CLI and @cedarjs/testing
// share one interpretation. A config whose url can't be resolved resolves
// to `{ kind: 'unknown' }` there, and the test environment refuses to
// reset rather than guessing at the target; this warning stays silent
// about it, because there is nothing to confirm — the refusal in the test
// environment is the actionable error.
//
// A separate variable for a direct test connection, as in Redwood's
// TEST_DIRECT_URL, isn't read by Cedar: the reset goes to TEST_DATABASE_URL.

interface Args {
  force?: boolean
}

// Warns about a non-standard datasource url env var (i.e. anything other
// than DATABASE_URL) and prompts the user to confirm before continuing.
// This must be called before Jest/Vitest starts, while the process still
// has an interactive TTY attached.
export async function warnIfNonStandardDatasourceUrl({ force }: Args = {}) {
  const cedarPaths = getPaths()

  const datasourceUrlEnvVar = await getPrismaDatasourceUrlEnvVar(
    cedarPaths.api.prismaConfig,
  )

  if (
    datasourceUrlEnvVar.kind !== 'env' ||
    datasourceUrlEnvVar.envVarName === 'DATABASE_URL'
  ) {
    return
  }

  if (force) {
    return
  }

  console.warn(
    'Found a non-standard prisma config datasource url env var: ' +
      `"${datasourceUrlEnvVar.envVarName}".\n` +
      'Cedar will point this env var at the test database for the reset ' +
      'command.',
  )

  const { proceed } = await Enquirer.prompt<{ proceed: boolean }>({
    type: 'confirm',
    name: 'proceed',
    message: 'Are you sure you want to continue with this setup?',
    initial: false,
  })

  if (!proceed) {
    console.log('Aborting.')
    process.exit(1)
  }
}
