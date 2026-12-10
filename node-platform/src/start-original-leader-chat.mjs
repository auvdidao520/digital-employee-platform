import { createServer } from 'node:http';
import { readPrivateJsonFile } from './private-json.js';
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { requestLoopbackJson } from './loopback-json.js';
import { ownerPrincipalReader } from './owner-principal.js';
import { chatTurnStore, LEADER_CHAT_PATH } from './leader-chat/original-chat-api.mjs';
import { createOriginalChatEntry } from './leader-chat/original-chat-entry.mjs';
import { createOriginalSessionChatHandler } from './leader-chat/original-session-chat.mjs';
import { originalUploadStore } from './original-upload.mjs';

const ports = values => values.every(x => Number.isInteger(x) && x >= 1024 && x <= 65535) &&
  new Set(values).size === values.length;

function checked(path, type, allowNew=false) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('Absolute configured path required');
  let st;
  try { st=lstatSync(path); }
  catch (e) {
    if (allowNew && e.code==='ENOENT') {
      checked(dirname(path),'private-dir');
      return null;
    }
    throw e;
  }
  if (realpathSync(path)!==path || (type==='private-dir'
    ? !st.isDirectory() || (st.mode & 0o077)
    : !st.isFile() || st.nlink!==1)) throw new Error('Unexpected storage path');
  if (type==='private-file') {
    checked(dirname(path),'private-dir');
    if (st.mode & 0o077) throw new Error('Storage must be private');
  }
  return st;
}

function close(server) {
  if (!server?.listening) return Promise.resolve();
  return new Promise(resolve=>{
    server.close(resolve);
    server.closeAllConnections();
  });
}

export async function startOriginalLeaderChat(config) {
  const { entryPort, javaPort, enginePort, publicOrigin, contextPath,
    ownerDb, chatDb, uploadDb, runtimeData, pairs, token, tomcatRelay=false }=config??{};
  if (!ports([entryPort,javaPort,enginePort]) ||
      typeof tomcatRelay!=='boolean' ||
      (tomcatRelay ? !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(publicOrigin) : publicOrigin !== 'http://127.0.0.1:'+entryPort) ||
      !Array.isArray(pairs) || pairs.length!==1 ||
      typeof chatDb!=='string' || typeof runtimeData!=='string' || !isAbsolute(runtimeData) || chatDb===ownerDb) throw new Error('Invalid local leader configuration');
  const ownerFile=checked(ownerDb,'private-file');
  const chatFile=checked(chatDb,'private-file',true);
  const nativeDb=join(runtimeData,'superagent.sqlite3');
  const nativeFile=checked(nativeDb,'file');
  const stateDir=join(runtimeData,'dep-state');
  checked(stateDir,'private-dir');
  const sameFile=(a,b)=>a&&b&&a.ino===b.ino&&a.dev===b.dev;
  if (sameFile(ownerFile,chatFile)||sameFile(ownerFile,nativeFile)||sameFile(chatFile,nativeFile))
    throw new Error('Owner, chat and native Vika storage must be separate');

  const uploadFile=uploadDb===undefined ? null : checked(uploadDb,'private-file',true);
  if (uploadDb!==undefined && (!tomcatRelay || [ownerDb,chatDb,nativeDb].includes(uploadDb) ||
      [ownerFile,chatFile,nativeFile].some(f=>sameFile(f,uploadFile)))) throw new Error('Invalid attachment store');

  let owner, chat, files, entry;
  async function teardown() {
    await close(entry);
    files?.close(); chat?.close(); owner?.close();
  }

  try {
    owner=new DatabaseSync(ownerDb,{readOnly:true});
    const readCurrentOwner=ownerPrincipalReader(owner);
    const registered=readCurrentOwner(pairs[0]?.accountId);
    if (!registered || registered.spaceId!==pairs[0].spaceId)
      throw new Error('Leader owner mapping does not match the configured database');

    const health=async()=>{
      const h=await requestLoopbackJson(enginePort,'/health',{Accept:'application/json'},
        {timeoutMs:1500,maxBytes:65536});
      return h.status===200 && h.value?.connectors?.dep?.running===true;
    };
    if (!await health()) throw new Error('The dedicated Vika dep connector is not ready');
    chat=new DatabaseSync(chatDb);
    if (uploadDb!==undefined) files=new DatabaseSync(uploadDb);
    const handler=createOriginalSessionChatHandler({
      uploadStore:files ? originalUploadStore(files) : undefined,
      tomcatRelay,
      session:{javaPort,contextPath,token,pairs,readCurrentOwner},
      routePath:tomcatRelay?LEADER_CHAT_PATH:contextPath+LEADER_CHAT_PATH,expectedOrigin:publicOrigin,instance:'dep',stateDir,nativeDb,store:chatTurnStore(chat),ready:health,
    });
    entry=tomcatRelay ? createServer({requestTimeout:15000,headersTimeout:5000,maxHeaderSize:16384},handler) :
      createOriginalChatEntry({javaPort,contextPath,publicOrigin,chat:handler});
    const entryListening=once(entry,'listening');
    entry.listen(entryPort,'127.0.0.1');
    await entryListening;
    return {close:teardown};
  } catch (error) {
    await teardown();
    throw error;
  }
}

process.umask(0o077);
try {
  if (process.argv.length!==3 || !isAbsolute(process.argv[2])) throw new Error('Private configuration must use an absolute path');
  const server=await startOriginalLeaderChat(readPrivateJsonFile(process.argv[2]));
  let closing=false;
  for (const signal of ['SIGTERM','SIGINT']) process.once(signal,async()=>{
    if (closing) return;
    closing=true;
    try { await server.close(); }
    catch { process.exitCode=1; }
  });
  console.log('Original leader chat is listening on loopback');
} catch (error) {
  console.error('Original leader chat did not start:', error instanceof Error &&
    /^The dedicated Vika dep connector is not ready$/.test(error.message)
      ? error.message : 'invalid configuration or unavailable local storage/service');
  process.exitCode=1;
}
