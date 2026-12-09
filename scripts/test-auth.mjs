import {DatabaseSync} from 'node:sqlite';
import { migrate, verifiedBackup } from '../db-migrations.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { outbox, newClientId } from '../public/offline.js';
import { createAuthClient } from '../public/auth-client.js';

const mysqlTest = process.env.CHATTERBOX_TEST_MYSQL === '1';
if (mysqlTest && !process.env.CHATTERBOX_MYSQL_DATABASE?.endsWith('_ci')) {
  throw new Error('MySQL HTTP integration tests require a disposable schema ending in _ci');
}
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temp = mkdtempSync(path.join(os.tmpdir(), 'chatterbox-auth-test-'));
const dbPath = path.join(temp, 'test.sqlite');
const uploads = path.join(temp, 'uploads');
if (!mysqlTest) migrate(dbPath);
let server;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function getPort() {
  return new Promise((resolve, reject) => {
    const socket = net.createServer();
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const port = socket.address().port;
      socket.close(() => resolve(port));
    });
  });
}
let base;
let serverError = '';
async function startServer(database = dbPath, fileDirectory = uploads) {
  const port = await getPort();
  base = `http://127.0.0.1:${port}`;
  serverError = '';
  server = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, CHATTERBOX_STORAGE: mysqlTest ? 'mysql' : 'sqlite', STUN_PORT:'0', CHATTERBOX_HOST:'127.0.0.1', PORT: String(port), CHATTERBOX_DB_PATH: database, CHATTERBOX_FILES_DIR: fileDirectory },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (buf) => { serverError += String(buf); });
  for (let i = 0; i < 70; i++) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch { /* waiting for startup */ }
    if (server.exitCode !== null) throw new Error(`Server exited: ${serverError}`);
    await sleep(80);
  }
  throw new Error(`Server did not start: ${serverError}`);
}
async function stopServer() {
  if (!server || server.exitCode !== null) return;
  const child = server;
  await new Promise((resolve) => {
    const t = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3000);
    child.once('exit', () => { clearTimeout(t); resolve(); });
    child.kill('SIGTERM');
  });
}
async function api(url, { method = 'GET', body, cookie, csrf, raw, contentType = 'application/json' } = {}) {
  const headers = { ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}) };
  if (body !== undefined || raw !== undefined) headers['Content-Type'] = contentType;
  const res = await fetch(`${base}${url}`, {
    method,
    headers,
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(4000),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, data };
}
function extractIdentity(r) {
  const cookie = r.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie?.startsWith('cb_session='));
  return { cookie, csrf: r.data.csrfToken, user: r.data.user };
}
async function main() {
  try {
    await startServer();
    let browserCookie = '';
    let authRequests = 0;
    const auth = createAuthClient(async (route, options) => {
      authRequests++;
      assert.equal(options.credentials, 'same-origin');
      assert.equal(options.cache, 'no-store');
      assert.ok(options.signal instanceof AbortSignal, 'auth requests have a timeout');
      const headers = new Headers(options.headers);
      headers.set('Origin', base);
      if (browserCookie) headers.set('Cookie', browserCookie);
      const response = await fetch(base + route, { ...options, headers });
      const cookie = response.headers.get('set-cookie');
      if (cookie) browserCookie = cookie.split(';')[0];
      return response;
    });
    let session = await auth.session();
    assert.deepEqual(session, { user: null, csrfToken: null }, 'signed-out session check succeeds without a 401');
    const beforeInvalid = authRequests;
    for (const fields of [
      { name: 'A', username: 'alice', password: 'correct-horse-123' },
      { name: 'Alice Doe', username: 'bad!', password: 'correct-horse-123' },
      { name: 'Alice Doe', username: 'alice', password: 'short' },
    ]) await assert.rejects(auth.submit('register', fields));
    assert.equal(authRequests, beforeInvalid, 'invalid form fields do not consume the registration request budget');
    let r = await api('/api/messages', { method: 'POST', body: { channel: 'general', text: 'anonymous' } });
    assert.equal(r.status, 401, 'anonymous messaging rejected');
    const created = await auth.submit('register', { name: '  Alice   Doe  ', username: ' ALICE ', password: 'correct-horse-123' });
    assert.equal(created.user.name, 'Alice Doe', 'client and server agree on name normalization');
    assert.equal(created.user.username, 'alice', 'client and server agree on username normalization');
    const alice = { cookie: browserCookie, csrf: created.csrfToken, user: created.user };
    session = await auth.session();
    assert.deepEqual(session.user, alice.user, 'the registration cookie signs in subsequent requests');
    assert.equal(session.csrfToken, alice.csrf);
    await assert.rejects(auth.submit('register', { name: 'Other Alice', username: 'ALICE', password: 'somepass890' }),
      error => error.status === 409 && /already taken/.test(error.message), 'duplicate username is shown by the auth client');
    const portal = await (await fetch(base + '/')).text();
    assert.match(portal, /id="registration"/);
    assert.doesNotMatch(portal, /id="composer"/);
    r = await api('/api/signup', { method: 'POST', body: { name: 'Bob Jones', username: 'bob', password: 'differentpass123' } });
    assert.equal(r.status, 201);
    assert.equal(r.headers.get('set-cookie'), null);
    assert.deepEqual(r.data, {ok: true});
    r = await api('/api/auth/login', { method: 'POST', body: { username: 'bob', password: 'differentpass123' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const bob = extractIdentity(r);
    r = await api('/api/auth/me', { cookie: alice.cookie });
    assert.equal(r.status, 200);
    assert.equal(r.data.user.name, 'Alice Doe');
    r = await api('/api/messages', { method: 'POST', cookie: alice.cookie, body: { id: bob.user.id, name: 'Bob Jones', channel: 'general', text: 'spoofed without csrf' } });
    assert.equal(r.status, 403, 'CSRF required');
    r = await api('/api/messages', { method: 'POST', cookie: alice.cookie, csrf: alice.csrf, body: { id: bob.user.id, name: 'Bob Jones', channel: 'general', text: 'Hello from Alice' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.message.userId, alice.user.id, 'session overrides spoofed id');
    assert.equal(r.data.message.name, 'Alice Doe', 'session overrides spoofed name');
    const messageId = r.data.message.id;
    r = await api('/api/messages/edit', { method: 'POST', cookie: bob.cookie, csrf: bob.csrf, body: { id: alice.user.id, channel: 'general', messageId, text: 'Bob edited' } });
    assert.equal(r.status, 403, 'cannot spoof author on edit');
    r = await api('/api/groups', { method: 'POST', cookie: alice.cookie, csrf: alice.csrf, body: { id: bob.user.id, name: 'Fake Bob', nameValue: 'Secret Group', members: [bob.user.id] } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const groupId = r.data.group.channel;
    r = await api('/api/auth/register', { method: 'POST', body: { name: 'Charlie User', username: 'charlie', password: 'differentpass123' } });
    const charlie = extractIdentity(r);
    r = await api(`/api/export?channel=${encodeURIComponent(groupId)}&id=${encodeURIComponent(alice.user.id)}`, { cookie: charlie.cookie });
    assert.equal(r.status, 403, 'nonmember cannot export private group by claiming ID');
    r = await api('/api/messages', { method: 'POST', cookie: alice.cookie, csrf: alice.csrf, raw: 'null' });
    assert.equal(r.status, 400, 'null JSON rejected');
    r = await api('/api/reactions', { method: 'POST', cookie: alice.cookie, csrf: alice.csrf, body: { channel: 'general', messageId, emoji: 'toString', action: 'add' } });
    assert.equal(r.status, 400, 'dangerous reaction key rejected');
    r = await api('/api/health');
    assert.equal(r.status, 200, 'server remains alive after malformed requests');

    const post = (route, identity, body) => api(route,{method:'POST',cookie:identity.cookie,csrf:identity.csrf,body});
    assert.equal((await post('/api/groups/leave',charlie,{id:alice.user.id,channel:groupId})).status,403,'outsider cannot remove a member by spoofing their ID');
    assert.deepEqual((await api('/api/friends',{cookie:alice.cookie})).data.friends,[]);
    assert.equal((await post('/api/friends',alice,{friendId:alice.user.id})).status,400);
    assert.equal((await post('/api/friends',alice,{friendId:bob.user.id})).status,200);
    assert.equal((await api('/api/friends',{cookie:bob.cookie})).data.friends[0].id,alice.user.id,'friendships are mutual');
    assert.deepEqual((await api('/api/friends',{cookie:charlie.cookie})).data.friends,[],'friends are private');
    assert.equal((await post('/api/friends/remove',bob,{friendId:alice.user.id})).status,200);
    assert.deepEqual((await api('/api/friends',{cookie:alice.cookie})).data.friends,[]);
    assert.equal((await post('/api/friends',alice,{friendId:bob.user.id})).status,200);
    for (const raw of ['[]','true','42','"string"','{','x'.repeat(40000)]) {
      r=await api('/api/messages',{method:'POST',cookie:alice.cookie,csrf:alice.csrf,raw});
      assert.ok([400,413].includes(r.status), 'malformed or oversized JSON rejected');
    }
    r=await api('/api/auth/register',{method:'POST',body:{name:'',username:'bad!',password:'short'}});assert.equal(r.status,400);
    const cross=await fetch(base+'/api/messages',{method:'POST',headers:{Origin:'http://other.invalid','Content-Type':'application/json',Cookie:alice.cookie,'X-CSRF-Token':alice.csrf},body:'{}'});assert.equal(cross.status,403);
    assert.equal((await fetch(base+'/api/auth/session',{headers:{Origin:'http://other.invalid',Cookie:alice.cookie}})).status,403,'session probe remains same-origin');
    assert.match((await post('/api/auth/login',alice,{username:'alice',password:'correct-horse-123'})).headers.get('set-cookie'),/HttpOnly; SameSite=Lax/);
    const dm='dm:'+ [alice.user.id,bob.user.id].sort().join(':');
    const values = new Map();
    const storage = {
      get length() { return values.size; },
      key: index => [...values.keys()][index],
      getItem: key => values.get(key),
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    };
    const queue = outbox(storage, alice.user.id);
    const queued = { account: alice.user.id, channel: dm, text: 'Queued offline', clientId: newClientId(), anchor: null, time: Date.now() };
    queue.put(queued);
    assert.deepEqual(outbox(storage, bob.user.id).list(), []);
    const [restored] = outbox(storage, alice.user.id).list();
    assert.deepEqual(restored, queued);
    assert.equal((await post('/api/messages', bob, restored)).status, 403);
    const attempts = await Promise.all([post('/api/messages', alice, restored), post('/api/messages', alice, restored)]);
    assert.ok(attempts.every(result => result.status === 200));
    assert.equal(attempts[0].data.message.id, attempts[1].data.message.id);
    r=await post('/api/messages',alice,{channel:dm,text:'Private DM'});assert.equal(r.status,200);
    const dmMessage=r.data.message.id;
    assert.equal((await post('/api/messages',charlie,{channel:dm,text:'Intrusion'})).status,403);
    assert.equal((await api('/api/export?channel='+dm,{cookie:charlie.cookie})).status,403);
    assert.equal((await post('/api/messages/delete',bob,{channel:dm,messageId:dmMessage})).status,403);
    assert.equal((await post('/api/messages/edit',alice,{channel:dm,messageId:dmMessage,text:'Edited'})).status,200);
    assert.equal((await post('/api/reactions',bob,{channel:dm,messageId:dmMessage,emoji:'\u{1f44d}'})).status,200);
    assert.equal((await post('/api/read-receipt',bob,{channel:dm,messageId:dmMessage})).status,200);
    assert.equal((await post('/api/messages/pin',bob,{channel:dm,messageId:dmMessage})).status,200);
    assert.equal((await post('/api/messages',bob,{channel:groupId,text:'Group member'})).status,200);
    assert.equal((await post('/api/messages',charlie,{channel:groupId,text:'Outsider'})).status,403);
    assert.equal((await post('/api/rooms',alice,{name:'Test room'})).status,200);
    assert.equal((await post('/api/typing',alice,{channel:dm})).status,200);
    const search=await api('/api/search?q=Edited',{cookie:charlie.cookie});assert.equal(search.data.results.length,0);
    const upload=await api('/api/files?channel='+dm+'&filename=unsafe.html&type=text/html',{method:'POST',cookie:alice.cookie,csrf:alice.csrf,raw:'<script>alert(1)</script>',contentType:'text/html'});assert.equal(upload.status,200);
    const fileRoute='/api/files/'+upload.data.message.file.id+'?inline=1';
    let download=await fetch(base+fileRoute,{headers:{Cookie:bob.cookie}});assert.equal(download.status,200);assert.match(download.headers.get('content-disposition'),/^attachment/);assert.equal(download.headers.get('content-security-policy'),'sandbox');assert.equal(download.headers.get('content-type'),'application/octet-stream');await download.arrayBuffer();
    assert.equal((await fetch(base+fileRoute,{headers:{Cookie:charlie.cookie}})).status,403);
    assert.equal((await fetch(base+fileRoute)).status,401);
    assert.equal((await fetch(base+'/events')).status,401);
    const streamAbort=new AbortController();
    const events=await fetch(base+'/events',{headers:{Cookie:bob.cookie},signal:streamAbort.signal});assert.equal(events.status,200);const reader=events.body.getReader();
    const attachEventBuffer=streamReader=>{
      if(streamReader.sseBuffer)return;
      streamReader.sseBuffer='';
      const originalRead=streamReader.read.bind(streamReader);
      const decoder=new TextDecoder();
      streamReader.read=async()=>{
        const chunk=await originalRead();
        if(chunk?.value)streamReader.sseBuffer+=decoder.decode(chunk.value,{stream:true});
        return chunk;
      };
    };
    const waitForEvent=async(streamReader,name,timeout=3000)=>{
      attachEventBuffer(streamReader);
      const marker=`event: ${name}\n`;
      const deadline=Date.now()+timeout;
      while(Date.now()<deadline){
        const index=streamReader.sseBuffer.indexOf(marker);
        if(index>=0){
          const start=index+marker.length;
          const end=streamReader.sseBuffer.indexOf('\n\n',start);
          if(end>=0){
            const line=streamReader.sseBuffer.slice(start,end);
            streamReader.sseBuffer=streamReader.sseBuffer.slice(end+2);
            const dataLine=line.split('\n').find(part=>part.startsWith('data: '));
            return dataLine?JSON.parse(dataLine.slice(6)):{};
          }
        }
        const chunk=await streamReader.read();
        if(chunk.done)throw new Error(`SSE ended before ${name}`);
      }
      throw new Error(`Timed out waiting for ${name}`);
    };
    const waitForCallActivity=async(streamReader,check)=>{
      for(let i=0;i<40;i++){
        const event=await waitForEvent(streamReader,'call-activity');
        if(check(event.users||{}))return event;
      }
      throw new Error('Expected call activity was not received');
    };
    const readInit=async streamReader=>{
      const decoder=new TextDecoder();let text='';
      for(;;){const chunk=await streamReader.read();if(chunk.done)throw new Error('SSE ended before init');text+=decoder.decode(chunk.value,{stream:true});const match=text.match(/event: init\ndata: ([^\n]+)\n\n/);if(match)return JSON.parse(match[1]);}
    };
    attachEventBuffer(reader);
    const bobInit=await readInit(reader);
    const aliceAbort=new AbortController(); const aliceStream=await fetch(base+'/events',{headers:{Cookie:alice.cookie},signal:aliceAbort.signal}); const aliceReader=aliceStream.body.getReader(); attachEventBuffer(aliceReader); const aliceInit=await readInit(aliceReader);
    const groupAction=(action,identity,connectionId,body)=>post('/api/group-calls/'+action,identity,{channel:groupId,connectionId,...body});
    assert.equal((await api('/api/group-calls/start',{method:'POST',body:{channel:groupId,connectionId:aliceInit.connectionId,withVideo:false}})).status,401);
    assert.equal((await api('/api/group-calls/start',{method:'POST',cookie:alice.cookie,body:{channel:groupId,connectionId:aliceInit.connectionId,withVideo:false}})).status,403);
    assert.equal((await groupAction('start',alice,bobInit.connectionId,{withVideo:false})).status,409,'cannot claim another device connection');
    const voice=await groupAction('start',alice,aliceInit.connectionId,{withVideo:false});assert.equal(voice.status,200);assert.equal(voice.data.call.withVideo,false);
    const voiceId=voice.data.call.callId;
    assert.equal((await groupAction('join',charlie,aliceInit.connectionId,{callId:voiceId})).status,403,'nonmember cannot join by claiming an ID');
    assert.equal((await groupAction('join',bob,bobInit.connectionId,{callId:voiceId})).data.call.participants.length,2);
    assert.equal((await groupAction('leave',alice,aliceInit.connectionId,{callId:voiceId})).status,200);
    assert.equal((await groupAction('join',bob,bobInit.connectionId,{callId:voiceId})).data.call.participants.length,1,'creator leaving does not end the call');
    assert.equal((await groupAction('leave',bob,bobInit.connectionId,{callId:voiceId})).status,200);
    assert.equal((await groupAction('join',alice,aliceInit.connectionId,{callId:voiceId})).status,409,'ended calls cannot be rejoined');
    const conference=await post('/api/groups',alice,{nameValue:'Video team',members:[bob.user.id,charlie.user.id]});assert.equal(conference.status,200);
    const channel=conference.data.group.channel;
    const charlieAbort=new AbortController();const charlieStream=await fetch(base+'/events',{headers:{Cookie:charlie.cookie},signal:charlieAbort.signal});const charlieReader=charlieStream.body.getReader();attachEventBuffer(charlieReader);const charlieInit=await readInit(charlieReader);
    const video=await groupAction('start',alice,aliceInit.connectionId,{channel,withVideo:true});assert.equal(video.status,200);
    const groupCallId=video.data.call.callId;
    const groupActivity=await waitForEvent(charlieReader,'call-activity');
    assert.equal(groupActivity.users[alice.user.id]?.kind,'group','group members see who is in a call');
    assert.equal(groupActivity.users[alice.user.id]?.status,'active');
    assert.equal(groupActivity.users[alice.user.id]?.withVideo,true);
    assert.equal((await groupAction('join',bob,bobInit.connectionId,{channel,callId:groupCallId})).status,200);
    assert.equal((await groupAction('join',charlie,charlieInit.connectionId,{channel,callId:groupCallId})).data.call.participants.length,3);
    const conferenceUsers=[{...alice,connectionId:aliceInit.connectionId},{...bob,connectionId:bobInit.connectionId},{...charlie,connectionId:charlieInit.connectionId}].sort((a,b)=>a.user.id<b.user.id?-1:1);
    for(let i=0;i<conferenceUsers.length;i++)for(let j=i+1;j<conferenceUsers.length;j++){
      const from=conferenceUsers[i],to=conferenceUsers[j];
      assert.equal((await groupAction('signal',from,from.connectionId,{channel,callId:groupCallId,toId:to.user.id,type:'offer',data:{type:'offer',sdp:'v=0\r\nm=video'}})).status,200);
      assert.equal((await groupAction('signal',to,to.connectionId,{channel,callId:groupCallId,toId:from.user.id,type:'answer',data:{type:'answer',sdp:'v=0\r\nm=video'}})).status,200);
    }
    assert.equal((await groupAction('update',alice,aliceInit.connectionId,{channel,callId:groupCallId,muted:true,cameraOn:false})).status,200);
    assert.equal((await groupAction('leave',alice,aliceInit.connectionId,{channel,callId:groupCallId})).status,200);
    assert.equal((await groupAction('leave',charlie,charlieInit.connectionId,{channel,callId:groupCallId})).status,200);
    const remaining=await groupAction('join',bob,bobInit.connectionId,{channel,callId:groupCallId});assert.deepEqual(remaining.data.call.participants.map(p=>p.id),[bob.user.id]);
    assert.equal((await post('/api/groups/leave',bob,{id:alice.user.id,channel})).status,200,'leaving uses the authenticated member, ignoring a spoofed ID');
    assert.equal((await groupAction('join',alice,aliceInit.connectionId,{channel,callId:groupCallId})).status,409,'leaving the group also ends its last active call participant');
    assert.equal((await post('/api/messages',alice,{channel,text:'Still a member'})).status,200,'spoofed ID did not remove Alice');
    const groupExport=await api('/api/export?channel='+encodeURIComponent(channel),{cookie:alice.cookie});
    const groupCallMessage=groupExport.data.messages.find(message=>message.kind==='call'&&message.call?.callId===groupCallId);
    assert.ok(groupCallMessage,'ended group call is recorded in the group chat');
    assert.equal(groupCallMessage.call.kind,'group');
    assert.ok(groupCallMessage.call.endedAt,'group call message includes the end time');
    const history=await api('/api/calls',{cookie:alice.cookie});assert.ok(history.data.calls.some(entry=>entry.kind==='group'&&entry.callId===groupCallId&&entry.endedAt));
    console.log('PASS: authenticated group voice/video endpoints, CSRF, three-person signaling, private membership, late joining, leaving, logout cleanup and group history');
    const signal={toId:bob.user.id,callId:'test-call',type:'offer',data:{type:'offer',sdp:'v=0\r\nm=audio'}};
    assert.equal((await post('/api/signal',alice,signal)).status,200);
    const ringingActivity=await waitForCallActivity(reader,users=>users[alice.user.id]?.status==='ringing');
    assert.equal(ringingActivity.users[alice.user.id].kind,'direct','direct call activity reaches group members');
    assert.equal((await post('/api/signal',charlie,{...signal,type:'hangup'})).status,403);
    assert.equal((await post('/api/signal',alice,{...signal,type:'answer',data:{type:'answer',sdp:'v=0'}})).status,403);
    assert.equal((await post('/api/signal',alice,{...signal,type:'ice',data:{candidate:'candidate:test'}})).status,200);
    assert.equal((await post('/api/signal',bob,{toId:alice.user.id,callId:'test-call',type:'answer',data:{type:'answer',sdp:'v=0'}})).status,200);
    const activeActivity=await waitForCallActivity(reader,users=>users[alice.user.id]?.status==='active');
    assert.equal(activeActivity.users[alice.user.id].withVideo,false);
    assert.equal((await post('/api/signal',alice,signal)).status,200,'caller ICE renegotiation');
    assert.equal((await post('/api/signal',alice,{...signal,type:'hangup'})).status,200);
    const verifyAbort=new AbortController();
    const verifyStream=await fetch(base+'/events',{headers:{Cookie:bob.cookie},signal:verifyAbort.signal});
    const verifyReader=verifyStream.body.getReader();
    const verifyInit=await readInit(verifyReader);
    assert.equal(verifyInit.callActivity[alice.user.id],undefined,'ended calls clear the in-call indicator');
    verifyAbort.abort();await verifyReader.cancel().catch(()=>{});
    const dmExport=await api('/api/export?channel='+encodeURIComponent(dm),{cookie:bob.cookie});
    const callMessage=dmExport.data.messages.find(message=>message.kind==='call'&&message.call?.callId==='test-call');
    assert.ok(callMessage,'ended direct call is recorded in the DM chat');
    assert.equal(callMessage.call.fromId,alice.user.id);
    assert.equal(callMessage.call.toId,bob.user.id);
    assert.ok(callMessage.call.endedAt);
    assert.equal(callMessage.call.state,'ended','answered calls keep the ended state');
    const dmCallLog=await api('/api/calls',{cookie:bob.cookie});
    assert.ok(dmCallLog.data.calls.some(entry=>entry.callId==='test-call'&&entry.direction==='incoming'),'call history keeps IDs for jumping back to chat');
    assert.equal((await post('/api/messages/delete',alice,{channel:dm,messageId:callMessage.id})).status,400,'call details cannot be unsent');
    const missedSignal={...signal,callId:'missed-call'};
    assert.equal((await post('/api/signal',alice,missedSignal)).status,200);
    assert.equal((await post('/api/signal',alice,{...missedSignal,type:'hangup'})).status,200);
    const missedExport=await api('/api/export?channel='+encodeURIComponent(dm),{cookie:bob.cookie});
    const missedMessage=missedExport.data.messages.find(message=>message.kind==='call'&&message.call?.callId==='missed-call');
    assert.ok(missedMessage,'unanswered call is recorded in the DM chat');
    assert.equal(missedMessage.call.state,'missed');
    assert.equal(missedMessage.call.answeredAt,0);
    const missedCallLog=await api('/api/calls',{cookie:bob.cookie});
    assert.ok(missedCallLog.data.calls.some(entry=>entry.callId==='missed-call'&&entry.direction==='incoming'&&!entry.answeredAt),'missed calls are available to the missed filter');
    const cleanupCall=await groupAction('start',charlie,charlieInit.connectionId,{channel,withVideo:false});assert.equal(cleanupCall.status,200);
    assert.equal((await post('/api/auth/logout',charlie,{})).status,200,'logout removes the last group participant');
    assert.equal((await groupAction('join',alice,aliceInit.connectionId,{channel,callId:cleanupCall.data.call.callId})).status,409);
    charlieAbort.abort();await charlieReader.cancel().catch(()=>{});
    aliceAbort.abort(); await aliceReader.cancel().catch(()=>{});
    assert.equal((await post('/api/signal',alice,signal)).status,409);
    streamAbort.abort();await reader.cancel().catch(()=>{});
    if (mysqlTest) {
      const { connectMysql } = await import('../mysql-connection.mjs');
      const database = await connectMysql();
      try {
        await database.execute(`UPDATE user_sessions SET created_at = '1970-01-01 00:00:00',
          expires_at = '1970-01-01 00:00:01' WHERE user_id = ?`, [charlie.user.id]);
      } finally {
        await database.end();
      }
    } else {
      const database = new DatabaseSync(dbPath);
      database.prepare('UPDATE user_sessions SET expires_at=0 WHERE user_id=?').run(charlie.user.id);
      database.close();
    }
    assert.equal((await api('/api/auth/me', { cookie: charlie.cookie })).status, 401);
    console.log('PASS: malformed bodies, origin rejection, DM/group isolation, edits/deletes, reactions, receipts, pins, rooms, typing, private search, unsafe attachments, SSE authentication, call ownership, expired sessions');
    r = await api('/api/auth/login', { method: 'POST', body: { username: 'alice', password: 'wrongpassword' } });
    assert.equal(r.status, 401, 'bad password rejected');
    await stopServer();
    if (mysqlTest) {
      await startServer();
    } else {
      const backupFile = await verifiedBackup(dbPath);
      const restored = path.join(temp, 'recovery');
      mkdirSync(restored);
      const recoveredDb = path.join(restored, 'recovered.sqlite');
      const recoveredUploads = path.join(restored, 'uploads');
      copyFileSync(backupFile, recoveredDb);
      cpSync(uploads, recoveredUploads, { recursive: true });
      if (process.platform !== 'win32') {
        assert.equal(statSync(backupFile).mode & 0o077, 0);
        assert.equal(statSync(path.join(uploads, upload.data.message.file.id)).mode & 0o077, 0);
      }
      await startServer(recoveredDb, recoveredUploads);
    }
    const restoredHistory = await api('/api/export?channel=' + encodeURIComponent(dm), { cookie: bob.cookie });
    const replay = await post('/api/messages', alice, queued);
    assert.equal(replay.data.message.id, attempts[0].data.message.id);
    assert.equal(restoredHistory.data.messages.filter(m => m.text === queued.text).length, 1);
    queue.remove(queued.clientId);
    assert.deepEqual(queue.list(), []);
    console.log('PASS: account-isolated text queue, concurrent replay, restart acknowledgement and deduplication');
    assert.equal(restoredHistory.status, 200);
    assert.ok(restoredHistory.data.messages.some(message => message.id === dmMessage && message.text === 'Edited'),
      'private chat history survives restart');
    assert.ok(restoredHistory.data.messages.some(message => message.file?.id === upload.data.message.file.id),
      'attachment metadata survives restart');
    download = await fetch(base + fileRoute, { headers: { Cookie: bob.cookie } });
    assert.equal(download.status, 200);
    assert.equal(await download.text(), '<script>alert(1)</script>', 'attachment bytes survive restart');
    const outsider = extractIdentity(await api('/api/auth/login', {
      method: 'POST', body: { username: 'charlie', password: 'differentpass123' },
    }));
    assert.equal((await api(fileRoute, { cookie: outsider.cookie })).status, 403,
      'an outsider still cannot download a private attachment after restart');
    assert.equal((await api(fileRoute)).status, 401);
    const removed = await post('/api/messages/delete', alice, { channel: dm, messageId: upload.data.message.id });
    assert.equal(removed.status, 200);
    assert.equal((await api(fileRoute, { cookie: bob.cookie })).status, 404);
    if (!mysqlTest) {
      assert.ok(statSync(path.join(uploads, upload.data.message.file.id)).isFile(),
        'deleting the restored attachment leaves the source upload intact');
      console.log('PASS: recovered SQLite backup and independent uploads, private history, authorized file bytes and outsider denial');
    }
    console.log('PASS: chat and attachments survive restart with private access checks and deletion');
    assert.equal((await api('/api/friends',{cookie:alice.cookie})).data.friends[0].id,bob.user.id,'friendships survive restart');
    assert.deepEqual((await auth.session()).user, alice.user, 'client session restore survives a server restart');
    if (mysqlTest) {
      const calls = (await api('/api/calls', { cookie: alice.cookie })).data.calls;
      assert.ok(calls.some(entry => entry.callId === voiceId && entry.kind === 'group' && entry.endedAt),
        'group call history survives the MySQL restart');
      assert.ok(calls.some(entry => entry.callId === 'test-call' && entry.endedAt),
        'direct call history survives the MySQL restart');
    }

    r = await api('/api/auth/me', { cookie: alice.cookie });
    assert.equal(r.status, 200, 'session survives restart');
    r = await api('/api/auth/login', { method: 'POST', body: { username: 'alice', password: 'correct-horse-123' } });
    assert.equal(r.status, 200, 'credentials survive restart');
    r = await api('/api/auth/logout', { method: 'POST', cookie: alice.cookie, csrf: alice.csrf, body: {} });
    assert.equal(r.status, 200);
    r = await api('/api/auth/me', { cookie: alice.cookie });
    assert.equal(r.status, 401, 'logout destroys the session');
    assert.deepEqual(await auth.session(), { user: null, csrfToken: null }, 'client sees logout as a signed-out session');
    const loggedIn = await auth.submit('login', { username: 'ALICE', password: 'correct-horse-123' });
    assert.deepEqual(loggedIn.user, alice.user, 'client login succeeds after logout');
    for(let i=0;i<8;i++) r=await api('/api/auth/login',{method:'POST',body:{username:'alice',password:'wrong'}});
    assert.equal(r.status,429,'authentication rate limit');
    for(let i=0;i<245;i++) r=await post('/api/messages',bob,{channel:'general',text:'Rate test'});
    assert.equal(r.status,429,'message rate limit');
    console.log('PASS: authentication and message rate limits');
    console.log('PASS: registration, case-insensitive uniqueness, login, SQLite persistence, cookies, CSRF, impersonation, safe malformed-input handling, private export, logout');
    for (const [failure, message] of [
      [new TypeError('Failed to fetch'), /Cannot connect to Chatterbox/],
      [new DOMException('timeout', 'TimeoutError'), /too long to respond/],
    ]) {
      const broken = createAuthClient(async () => { throw failure; });
      await assert.rejects(broken.session(), message);
    }
    const malformed = createAuthClient(async () => new Response('not JSON'));
    await assert.rejects(malformed.session(), /Unexpected sign-in response/);
    console.log('PASS: browser auth client, normalized form fields, public session probe, registration cookie, restore, logout/login, duplicate username, connection and timeout errors');
  } finally {
    await stopServer();
    rmSync(temp, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
