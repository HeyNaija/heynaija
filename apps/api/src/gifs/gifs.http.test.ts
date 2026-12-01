import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { ENV } from '../tokens.js'
import { GifsController } from './gifs.controller.js'

// The real controller and Fastify, driven in-process with `inject` (no port is opened).

const apps: NestFastifyApplication[] = []
after(() => Promise.all(apps.map((app) => app.close())))

const settings = async (env: Record<string, string | undefined>) => {
  @Module({ controllers: [GifsController], providers: [{ provide: ENV, useValue: env }] })
  class TestModule {}
  const app = await NestFactory.create<NestFastifyApplication>(TestModule, new FastifyAdapter(), { logger: false })
  await app.init()
  await app.getHttpAdapter().getInstance().ready()
  apps.push(app)
  // No cookie and no token: a post's GIF shows to a reader who is not signed in.
  const res = await app.inject({ method: 'GET', url: '/v1/gifs/settings' })
  return { status: res.statusCode, body: res.json() as unknown }
}

test('the mobile apps are given each key this server has, and nothing else from its settings', async () => {
  assert.deepEqual(await settings({ GIPHY_API_KEY: 'g1', KLIPY_API_KEY: 'k1', DATABASE_URL: 'postgres://secret', SMTP_CONNECTION_URI: 'smtps://secret' }), {
    status: 200,
    body: { keys: { giphy: 'g1', klipy: 'k1' } },
  })
  assert.deepEqual(await settings({ KLIPY_API_KEY: 'k1' }), { status: 200, body: { keys: { klipy: 'k1' } } })
})

test('a server with no GIF key answers with none, rather than refusing', async () => {
  assert.deepEqual(await settings({}), { status: 200, body: { keys: {} } })
})
