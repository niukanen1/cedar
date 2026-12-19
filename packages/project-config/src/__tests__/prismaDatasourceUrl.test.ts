import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getPrismaDatasourceUrlEnvVar } from '../prismaDatasourceUrl.js'

let projectDir: string
let prismaConfigPath: string

beforeEach(() => {
  projectDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'cedar-prisma-datasource-'),
  )
  prismaConfigPath = path.join(projectDir, 'prisma.config.cjs')
})

afterEach(() => {
  fs.rmSync(projectDir, { recursive: true, force: true })
})

function writePrismaConfig(content: string) {
  fs.writeFileSync(prismaConfigPath, content)
}

describe('getPrismaDatasourceUrlEnvVar', () => {
  it('returns no-config when there is no Prisma config file', async () => {
    await expect(
      getPrismaDatasourceUrlEnvVar(prismaConfigPath),
    ).resolves.toEqual({ kind: 'no-config' })
  })

  it('returns DATABASE_URL for the standard template config', async () => {
    writePrismaConfig(`
      const { defineConfig, env } = require('prisma/config')

      module.exports = defineConfig({
        schema: 'db/schema.prisma',
        migrations: {
          path: 'db/migrations',
          seed: 'yarn cedar exec seed',
        },
        datasource: {
          url: env('DATABASE_URL'),
        },
      })
    `)

    await expect(
      getPrismaDatasourceUrlEnvVar(prismaConfigPath),
    ).resolves.toEqual({ kind: 'env', envVarName: 'DATABASE_URL' })
  })

  it('returns the variable a Neon-style config reads', async () => {
    writePrismaConfig(`
      const { defineConfig, env } = require('prisma/config')

      module.exports = defineConfig({
        schema: 'db/schema.prisma',
        migrations: {
          path: 'db/migrations',
          seed: 'yarn cedar exec seed',
        },
        datasource: {
          url: env('DIRECT_DATABASE_URL'),
        },
      })
    `)

    await expect(
      getPrismaDatasourceUrlEnvVar(prismaConfigPath),
    ).resolves.toEqual({ kind: 'env', envVarName: 'DIRECT_DATABASE_URL' })
  })

  it('recognizes process.env.NAME on its own line', async () => {
    writePrismaConfig(`
      module.exports = {
        datasource: {
          url: process.env.MY_DATABASE_URL,
        },
      }
    `)

    await expect(
      getPrismaDatasourceUrlEnvVar(prismaConfigPath),
    ).resolves.toEqual({ kind: 'env', envVarName: 'MY_DATABASE_URL' })
  })

  it('recognizes an inline datasource property', async () => {
    writePrismaConfig(`
      module.exports = {
        datasource: { url: env('DIRECT_DATABASE_URL') },
      }
    `)

    await expect(
      getPrismaDatasourceUrlEnvVar(prismaConfigPath),
    ).resolves.toEqual({ kind: 'env', envVarName: 'DIRECT_DATABASE_URL' })
  })

  it('recognizes an ESM config with a default export', async () => {
    writePrismaConfig(`
      import { defineConfig, env } from 'prisma/config'

      export default defineConfig({
        datasource: {
          url: env('DIRECT_DATABASE_URL'),
        },
      })
    `)

    await expect(
      getPrismaDatasourceUrlEnvVar(prismaConfigPath),
    ).resolves.toEqual({ kind: 'env', envVarName: 'DIRECT_DATABASE_URL' })
  })

  it('recognizes a config assigned to a const and exported by name', async () => {
    writePrismaConfig(`
      import { defineConfig, env } from 'prisma/config'

      const config = defineConfig({
        schema: 'db/schema.prisma',
        migrations: {
          path: 'db/migrations',
          seed: 'yarn cedar exec seed',
        },
        datasource: {
          url: env('DATABASE_URL'),
        },
      })

      await startSomething(config.datasource?.url)

      export default config
    `)

    await expect(
      getPrismaDatasourceUrlEnvVar(prismaConfigPath),
    ).resolves.toEqual({ kind: 'env', envVarName: 'DATABASE_URL' })
  })

  it('keeps a trailing comment from turning into a match', async () => {
    writePrismaConfig(`
      module.exports = {
        datasource: {
          url: env('DATABASE_URL'), // some comment
        },
      }
    `)

    await expect(
      getPrismaDatasourceUrlEnvVar(prismaConfigPath),
    ).resolves.toEqual({ kind: 'env', envVarName: 'DATABASE_URL' })
  })

  it('ignores a commented-out url line', async () => {
    writePrismaConfig(`
      module.exports = {
        // url: env('DIRECT_DATABASE_URL'),
        datasource: {
          url: env('DATABASE_URL'),
        },
      }
    `)

    await expect(
      getPrismaDatasourceUrlEnvVar(prismaConfigPath),
    ).resolves.toEqual({ kind: 'env', envVarName: 'DATABASE_URL' })
  })

  it('treats a config without a datasource property as reading DATABASE_URL', async () => {
    writePrismaConfig(`
      module.exports = {
        schema: 'db/schema.prisma',
      }
    `)

    await expect(
      getPrismaDatasourceUrlEnvVar(prismaConfigPath),
    ).resolves.toEqual({ kind: 'env', envVarName: 'DATABASE_URL' })
  })

  it('refuses a datasource url built by a function call', async () => {
    writePrismaConfig(`
      module.exports = {
        datasource: {
          url: getDirectUrl(),
        },
      }
    `)

    const result = await getPrismaDatasourceUrlEnvVar(prismaConfigPath)

    expect(result).toEqual({ kind: 'unknown', reason: expect.any(String) })
  })

  it('refuses a datasource url written as a literal', async () => {
    writePrismaConfig(`
      module.exports = {
        datasource: {
          url: 'postgres://host:5432/app',
        },
      }
    `)

    const result = await getPrismaDatasourceUrlEnvVar(prismaConfigPath)

    expect(result).toEqual({ kind: 'unknown', reason: expect.any(String) })
  })

  it('refuses a datasource block whose url never appears as a property', async () => {
    writePrismaConfig(`
      module.exports = {
        datasource: {
          ...baseDatasource,
        },
      }
    `)

    const result = await getPrismaDatasourceUrlEnvVar(prismaConfigPath)

    expect(result).toEqual({ kind: 'unknown', reason: expect.any(String) })
  })

  it('refuses two url properties on one line', async () => {
    writePrismaConfig(`
      module.exports = {
        datasource: { url: env('DATABASE_URL'), url: env('DIRECT_DATABASE_URL') },
      }
    `)

    const result = await getPrismaDatasourceUrlEnvVar(prismaConfigPath)

    expect(result).toEqual({ kind: 'unknown', reason: expect.any(String) })
  })

  it('recognizes a quoted datasource key', async () => {
    writePrismaConfig(`
      module.exports = defineConfig({
        "datasource": {
          "url": env('DIRECT_DATABASE_URL'),
        },
      })
    `)

    await expect(
      getPrismaDatasourceUrlEnvVar(prismaConfigPath),
    ).resolves.toEqual({ kind: 'env', envVarName: 'DIRECT_DATABASE_URL' })
  })

  it('refuses a spread that could replace a recognized url', async () => {
    writePrismaConfig(`
      module.exports = defineConfig({
        datasource: {
          url: env('DATABASE_URL'),
          ...productionDatasource,
        },
      })
    `)

    const result = await getPrismaDatasourceUrlEnvVar(prismaConfigPath)

    expect(result).toEqual({ kind: 'unknown', reason: expect.any(String) })
  })

  it('refuses a spread with a comment between the dots and the operand', async () => {
    writePrismaConfig(`
      module.exports = defineConfig({
        datasource: {
          url: env('DATABASE_URL'),
          .../* connection settings */ productionDatasource,
        },
      })
    `)

    const result = await getPrismaDatasourceUrlEnvVar(prismaConfigPath)

    expect(result).toEqual({ kind: 'unknown', reason: expect.any(String) })
  })

  it('refuses a spread whose operand is on the next line', async () => {
    writePrismaConfig(`
      module.exports = defineConfig({
        datasource: {
          url: env('DATABASE_URL'),
          ...
            productionDatasource,
        },
      })
    `)

    const result = await getPrismaDatasourceUrlEnvVar(prismaConfigPath)

    expect(result).toEqual({ kind: 'unknown', reason: expect.any(String) })
  })

  it('does not refuse an ellipsis inside a string', async () => {
    writePrismaConfig(`
      console.log('Loading... please wait')

      module.exports = defineConfig({
        datasource: {
          url: env('DATABASE_URL'),
        },
      })
    `)

    await expect(
      getPrismaDatasourceUrlEnvVar(prismaConfigPath),
    ).resolves.toEqual({ kind: 'env', envVarName: 'DATABASE_URL' })
  })

  it('does not classify a url that only exists inside a logged string', async () => {
    writePrismaConfig(`
      console.log('{ "url": env("DATABASE_URL") }')

      module.exports = defineConfig({
        datasource: productionDatasource,
      })
    `)

    const result = await getPrismaDatasourceUrlEnvVar(prismaConfigPath)

    // The logged text can't stand in for the datasource's url: the real
    // datasource is unclassifiable, so the answer is a refusal.
    expect(result).toEqual({ kind: 'unknown', reason: expect.any(String) })
  })

  it('does not classify a url inside a logged string with leading spaces', async () => {
    writePrismaConfig(`
      console.log(' { "url": env("DATABASE_URL") }')

      module.exports = defineConfig({
        datasource: productionDatasource,
      })
    `)

    const result = await getPrismaDatasourceUrlEnvVar(prismaConfigPath)

    expect(result).toEqual({ kind: 'unknown', reason: expect.any(String) })
  })

  it('does not classify a url inside a multi-line template literal', async () => {
    writePrismaConfig(`
      const help = \`
        datasource: { url: env('DATABASE_URL') },
      \`

      module.exports = defineConfig({
        datasource: productionDatasource,
      })
    `)

    const result = await getPrismaDatasourceUrlEnvVar(prismaConfigPath)

    expect(result).toEqual({ kind: 'unknown', reason: expect.any(String) })
  })

  it('does not refuse an escaped apostrophe or the ellipsis around it', async () => {
    writePrismaConfig(`
      console.log('I\\'m loading...')

      module.exports = defineConfig({
        datasource: {
          url: env('DATABASE_URL'),
        },
      })
    `)

    await expect(
      getPrismaDatasourceUrlEnvVar(prismaConfigPath),
    ).resolves.toEqual({ kind: 'env', envVarName: 'DATABASE_URL' })
  })

  it('does not classify a url inside a block comment', async () => {
    writePrismaConfig(`
      /* datasource: { url: env('DATABASE_URL') } */

      module.exports = defineConfig({
        datasource: productionDatasource,
      })
    `)

    const result = await getPrismaDatasourceUrlEnvVar(prismaConfigPath)

    expect(result).toEqual({ kind: 'unknown', reason: expect.any(String) })
  })

  it('does not classify a url inside a line comment with an example object', async () => {
    writePrismaConfig(`
      // Example: { url: env('DATABASE_URL') }
      module.exports = defineConfig({
        datasource: productionDatasource,
      })
    `)

    const result = await getPrismaDatasourceUrlEnvVar(prismaConfigPath)

    expect(result).toEqual({ kind: 'unknown', reason: expect.any(String) })
  })

  it('does not refuse an ellipsis in a trailing comment', async () => {
    writePrismaConfig(`
      module.exports = defineConfig({
        datasource: {
          url: env('DATABASE_URL'), // loading...
        },
      })
    `)

    await expect(
      getPrismaDatasourceUrlEnvVar(prismaConfigPath),
    ).resolves.toEqual({ kind: 'env', envVarName: 'DATABASE_URL' })
  })

  it('refuses conflicting url variables in one config', async () => {
    writePrismaConfig(`
      module.exports = {
        datasource: {
          url: env('DIRECT_DATABASE_URL'),
        },
        docs: {
          url: env('DATABASE_URL'),
        },
      }
    `)

    const result = await getPrismaDatasourceUrlEnvVar(prismaConfigPath)

    expect(result).toEqual({ kind: 'unknown', reason: expect.any(String) })
  })

  it('refuses an unreadable config file', async () => {
    // A permission failure is simulated by rejecting readFile, so the test
    // doesn't depend on chmod semantics (Windows ignores 0o000).
    writePrismaConfig('module.exports = {}')
    const readFile = vi
      .spyOn(fs.promises, 'readFile')
      .mockRejectedValueOnce(new Error('EACCES: permission denied'))

    try {
      const result = await getPrismaDatasourceUrlEnvVar(prismaConfigPath)

      expect(result).toEqual({ kind: 'unknown', reason: expect.any(String) })
    } finally {
      readFile.mockRestore()
    }
  })
})
