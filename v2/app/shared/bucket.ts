// Links to files in a private S3-compatible bucket, signed so each works for a few minutes without the bucket's keys.
// https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
import { createHash, createHmac } from 'node:crypto'

export interface Bucket {
  endpoint: string
  name: string
  region: string
  keyId: string
  secret: string
}

/** Null where no bucket is set up; the same five variables sign the dashboard's links and the publisher's uploads. */
export function bucketFrom(env: Record<string, string | undefined>): Bucket | null {
  const { INSTALLER_BUCKET_ENDPOINT: endpoint, INSTALLER_BUCKET: name, INSTALLER_BUCKET_REGION: region = 'auto', INSTALLER_BUCKET_KEY_ID: keyId, INSTALLER_BUCKET_SECRET: secret } = env
  return endpoint && name && keyId && secret ? { endpoint, name, region, keyId, secret } : null
}

const escape = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
const hmac = (key: string | Buffer, value: string) => createHmac('sha256', key).update(value).digest()

export function signedUrl(bucket: Bucket, method: 'GET' | 'PUT', key: string, o: { seconds?: number; at?: Date; filename?: string } = {}): string {
  const url = new URL(bucket.endpoint)
  url.hostname = `${bucket.name}.${url.hostname}`
  const time = (o.at ?? new Date()).toISOString().replace(/[-:]|\.\d{3}/g, '')
  const scope = `${time.slice(0, 8)}/${bucket.region}/s3/aws4_request`
  const file = '/' + key.split('/').map(escape).join('/')
  const query = Object.entries({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${bucket.keyId}/${scope}`,
    'X-Amz-Date': time,
    'X-Amz-Expires': String(o.seconds ?? 300),
    'X-Amz-SignedHeaders': 'host',
    ...(o.filename && { 'response-content-disposition': `attachment; filename="${o.filename}"` }),
  }).map(([name, value]) => `${escape(name)}=${escape(value)}`).join('&')
  const request = [method, file, query, `host:${url.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n')
  const signing = [time.slice(0, 8), bucket.region, 's3', 'aws4_request'].reduce<string | Buffer>(hmac, 'AWS4' + bucket.secret)
  const signature = hmac(signing, ['AWS4-HMAC-SHA256', time, scope, createHash('sha256').update(request).digest('hex')].join('\n')).toString('hex')
  return `${url.origin}${file}?${query}&X-Amz-Signature=${signature}`
}
