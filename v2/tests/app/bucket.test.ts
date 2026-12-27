import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bucketFrom, signedUrl } from '../../app/shared/bucket.ts'
import { appFile, workRelease } from '../../app/shared/workRelease.ts'

test('a link is signed as Amazon’s own worked example is', () => {
  const bucket = { endpoint: 'https://s3.amazonaws.com', name: 'examplebucket', region: 'us-east-1', keyId: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' }
  const url = new URL(signedUrl(bucket, 'GET', 'test.txt', { seconds: 86400, at: new Date('2013-05-24T00:00:00Z') }))
  assert.equal(url.host, 'examplebucket.s3.amazonaws.com')
  assert.equal(url.searchParams.get('X-Amz-Signature'), 'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404')
})

test('a link names the download, lasts five minutes and never carries the secret', () => {
  const bucket = bucketFrom({ INSTALLER_BUCKET_ENDPOINT: 'https://storage.example.com', INSTALLER_BUCKET: 'installers', INSTALLER_BUCKET_KEY_ID: 'key', INSTALLER_BUCKET_SECRET: 'example-secret' })!
  const link = signedUrl(bucket, 'GET', appFile('win32', '2.0.0-beta.3'), { filename: 'Daylens.exe' })
  const url = new URL(link)
  assert.equal(url.pathname, '/daylens-enterprise/Daylens-Enterprise-2.0.0-beta.3.exe')
  assert.equal(url.searchParams.get('X-Amz-Expires'), '300')
  assert.equal(url.searchParams.get('response-content-disposition'), 'attachment; filename="Daylens.exe"')
  assert.ok(!link.includes('example-secret'))
  assert.equal(bucketFrom({ INSTALLER_BUCKET_ENDPOINT: 'https://storage.example.com' }), null)
})

test('a release is read only when every part of it is right', () => {
  const release = { version: '2.0.0-beta.4', sha512: 'A'.repeat(86) + '==', size: 10 }
  assert.deepEqual(workRelease({ ...release, extra: 1 }), release)
  for (const wrong of [null, {}, { version: '../2.0.0' }, { sha512: '' }, { size: 0 }, { size: '10' }]) assert.equal(workRelease(wrong && { ...(Object.keys(wrong).length ? release : {}), ...wrong }), null)
})
