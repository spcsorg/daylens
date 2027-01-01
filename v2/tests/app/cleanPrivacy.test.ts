import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isPrivateWindow } from '../../app/main/cleanPrivacy.ts'

const work = {
  app_id: 'app.writer', app_name: 'Writer', title: 'Orchard Hotels VAT reconciliation',
  site: 'desk.orchard.example', url: 'https://desk.orchard.example/ledger', private: false,
}

test('the flag alone is enough, even before reading the title', () => {
  assert.equal(isPrivateWindow({ ...work, private: true, get title(): string { throw Error() } }), true)
})

test('a work site cannot clear a private app or identifier', () => {
  for (const app_name of [
    '\u200eWhatsApp.exe', 'Windows Media Player', 'Films & TV', 'VLC media player', 'QuickTime Player',
    'Messages', 'Signal', 'Telegram Desktop', 'Apple Music', 'Photos', 'Spotify', '1Password', 'Mobile Banking',
  ]) assert.equal(isPrivateWindow({ ...work, app_name }), true, app_name)
  for (const app_id of [
    'com.apple.iChat', 'org.telegram.desktop', 'net.whatsapp.WhatsApp', 'com.apple.TV',
    'C:\\Apps\\Discord.exe', '/opt/tools/vlc', '5319275A.WhatsAppDesktop_test!App',
  ]) assert.equal(isPrivateWindow({ ...work, app_id }), true, app_id)
})

test('either address can veto a client title, including when it is the only evidence', () => {
  for (const site of [
    'Web.WhatsApp.COM.', 'messages.google.com', 'm.youtube.com', 'youtu.be', 'open.spotify.com',
    'music.apple.com', 'photos.google.com', 'x.com', 'www.reddit.com', 'watch.netflix.com',
    'rw.indeed.com', 'www.linkedin.com', 'jobinrwanda.com', 'careers.orchard.example', 'jobs.example',
    'secure.twigbank.example', 'bank.example', 'mychart.example', 'health.example', 'shop.example',
    'www.amazon.co.uk', 'mail.google.com', 'outlook.live.com', 'mail.proton.me',
  ]) {
    assert.equal(isPrivateWindow({ ...work, site }), true, site)
    assert.equal(isPrivateWindow({ ...work, title: null, site: null, url: 'https://' + site + ':443/a' }), true, site)
  }
  for (const path of ['careers/apply', 'files/%70rivate', 'files/%2570rivate', 'files/%2564octor', 'search?q=my+tax+return', 'docs#family_budget', '%ff'])
    assert.equal(isPrivateWindow({ ...work, url: work.url + '/' + path }), true, path)
})

test('private titles outweigh even explicit client and tax words', () => {
  assert.equal(isPrivateWindow({ ...work, app_name: 'Notes', title: 'Dinner at Orchard Hotels with Sam', site: null, url: null }), true)
  for (const title of [
    'InPrivate', 'Ｉｎｃｏｇｎｉｔｏ', 'Pri\u200bvate appointment', 'Personal documents',
    'Internal Affairs trailer', 'Payroll song lyrics', 'Audit comedy sketch', 'The group stage draw',
    'The Ledger (Film)', 'The.Ledger.1080p.mkv', 'Year-end party photos', 'Family group chat',
    'Twigbank', 'Bank', 'Telehealth', 'PatientPortal', 'Access your account', 'Online banking', 'Bank statement', 'Savings account balance', 'Doctor’s appointment', 'Lab results',
    'Bakery near me', 'C200 for sale', 'Booking.com: Hotels in Pine Bay', 'Shopping cart',
    'Accountant jobs', 'Job application', 'My CV', 'Résumé.pdf', 'Inbox - sky@gmail.com', 'sky@outlook.com',
    'My tax return.xlsx', 'Household budget', 'Wedding plans',
  ]) assert.equal(isPrivateWindow({ ...work, title: work.title + ' — ' + title }), true, title)
})

test('ordinary client work remains eligible for a separate attribution decision', () => {
  for (const title of [
    'Orchard Hotels corporation tax return.xlsx', 'Marlow Bakery internal audit', 'Orchard Hotels VAT',
    'Orchard Hotels bank reconciliation', 'Orchard Hotels payroll', 'Operations Room',
    'Orchard Hotels bank account reconciliation', 'Orchard Hotels job costing',
    'Orchard Hotels operations notes', 'Internal audit checklist', 'Audit questions', 'Personnel costs',
    'Orchard Hotels annual budget', 'Filmstrip Studios ledger', 'Inbox - sky@orchard.example',
  ]) assert.equal(isPrivateWindow({ ...work, title }), false, title)
  assert.equal(isPrivateWindow({ ...work, app_name: 'Notes', title: 'Operations review', site: null, url: null }), false)
  assert.equal(isPrivateWindow({ ...work, site: 'docs.google.com', url: null }), false)
  assert.equal(isPrivateWindow({ ...work, site: 'notyoutube.com', url: 'https://work.example/workshop' }), false)
})
