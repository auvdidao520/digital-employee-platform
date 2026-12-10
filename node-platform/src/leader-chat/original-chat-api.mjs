import { randomUUID } from 'node:crypto';
import { originalUploadId } from '../original-upload.mjs';
import { parseTextAttachment, textAttachmentMaxBytes } from '../../../tools/dep-connector-poc/text-attachment.mjs';
import { buildChatTurn } from './chat-turn.mjs';
import { chatTurnQueued, queueChatTurn } from './chat-queue.mjs';
import { readNativeWorkOrders } from './native-work-orders.mjs';
import { NativeReplyUnavailable, readVikaChatReplies } from './chat-reply-native.mjs';

export const LEADER_CHAT_PATH = '/api/chat/leader';
const MAX_BYTES = 24 * 1024;
const LEGACY_WINDOW_BYTES = 2 * 1024 * 1024;
const LEGACY_HISTORY_NOTICE = '旧工单记录较多或暂时无法加载，聊天中仅显示最近一部分；更早记录仍保留，可在工单列表查看。';
const DEFAULT_REPLY_WAIT_MS = 2 * 60_000;
const DEFAULT_LATE_POLL_MS = 5 * 60_000;
const WAIT_NOTICE = '系统提示：暂未收到数字领导的回复，可以继续发送。也可以稍后刷新查看回复。';
const UNDELIVERED_NOTICE = '系统提示：这条消息尚未送达执行队列，未在等待数字领导回复。可用原请求编号重新发送，正文已保留。';
const OFFLINE_NOTICE = '系统提示：暂时无法查询数字领导的回复。消息已保留，可继续发送，稍后刷新查看。';
const ownerOk = o => Number.isSafeInteger(o?.accountId) && o.accountId>0 &&
  Number.isSafeInteger(o?.spaceId) && o.spaceId>0;
const sameOwner = (o,n) => ownerOk(n) && o.accountId===n.accountId && o.spaceId===n.spaceId;
export class ClientError extends Error {
  constructor(status,message){super(message);this.status=status;}
}
export function chatTurnStore(db) {
  db.exec('CREATE TABLE IF NOT EXISTS original_chat_turns ('+
    'seq INTEGER PRIMARY KEY AUTOINCREMENT, space_id INTEGER NOT NULL, account_id INTEGER NOT NULL, '+
    'turn_id TEXT NOT NULL, text TEXT NOT NULL, received_at INTEGER NOT NULL, '+
    'UNIQUE (space_id,account_id,turn_id))');
  // Persist whether the body actually reached the execution queue. Rows from
  // before this column existed are presumed delivered; new turns start
  // 'undelivered' and only flip once queueChatTurn confirms.
  if(!db.prepare("SELECT 1 FROM pragma_table_info('original_chat_turns') WHERE name='delivery'").get()){
    db.exec("ALTER TABLE original_chat_turns ADD COLUMN delivery TEXT NOT NULL DEFAULT 'queued' "+
      "CHECK(delivery IN ('undelivered','queued'))");
  }
  db.exec('CREATE TABLE IF NOT EXISTS original_chat_verified_replies ('+
    'space_id INTEGER NOT NULL, account_id INTEGER NOT NULL, turn_id TEXT NOT NULL, '+
    'event_id TEXT NOT NULL, reply_id TEXT NOT NULL, markdown TEXT NOT NULL, '+
    'PRIMARY KEY(space_id,account_id,turn_id,event_id), '+
    'FOREIGN KEY(space_id,account_id,turn_id) REFERENCES original_chat_turns (space_id,account_id,turn_id) ON DELETE CASCADE) STRICT');
  db.exec('CREATE TABLE IF NOT EXISTS original_chat_attachments ('+
    'space_id INTEGER NOT NULL, account_id INTEGER NOT NULL, turn_id TEXT NOT NULL, '+
    'attachment_id TEXT NOT NULL, attachment_name TEXT NOT NULL, capability TEXT NOT NULL, '+
    'PRIMARY KEY(space_id,account_id,turn_id), '+
    'FOREIGN KEY(space_id,account_id,turn_id) REFERENCES original_chat_turns (space_id,account_id,turn_id) ON DELETE CASCADE) STRICT');
  const saveAttachment=db.prepare('INSERT INTO original_chat_attachments VALUES (?,?,?,?,?,?)');
  const cached=db.prepare('SELECT reply_id AS replyId,markdown FROM original_chat_verified_replies WHERE space_id=? AND account_id=? AND turn_id=? AND event_id=?');
  const save=db.prepare(
    'INSERT INTO original_chat_verified_replies(space_id,account_id,turn_id,event_id,reply_id,markdown) VALUES(?,?,?,?,?,?) '+
    'ON CONFLICT(space_id,account_id,turn_id,event_id) DO UPDATE SET reply_id=excluded.reply_id,markdown=excluded.markdown '+
    'WHERE reply_id<>excluded.reply_id OR markdown<>excluded.markdown');
  const forget=db.prepare('DELETE FROM original_chat_verified_replies WHERE space_id=? AND account_id=? AND turn_id=? AND event_id=?');
  const receiptKey=(owner,turn,scope)=>[owner.spaceId,owner.accountId,turn.turnId,scope.eventId];
  const insert=db.prepare('INSERT OR IGNORE INTO original_chat_turns (space_id,account_id,turn_id,text,received_at,delivery) VALUES (?,?,?,?,?,\'undelivered\')');
  const markQueued=db.prepare('UPDATE original_chat_turns SET delivery=\'queued\' WHERE space_id=? AND account_id=? AND turn_id=?');
  const select='SELECT t.turn_id AS turnId,t.text,t.received_at AS receivedAt,t.delivery, '+
    'a.attachment_id AS attachmentId,a.attachment_name AS attachmentName,a.capability FROM original_chat_turns t '+
    'LEFT JOIN original_chat_attachments a USING(space_id,account_id,turn_id) WHERE t.space_id=? AND t.account_id=?';
  const one=db.prepare(select+' AND t.turn_id=?');
  const list=db.prepare(select+' ORDER BY t.seq');
  const withoutNullAttachment=({attachmentId,attachmentName,capability,...turn}) =>
    attachmentId ? {...turn,attachmentId,attachmentName,capability} : turn;
  return {
    remember(owner,turn) {
      const key=[owner.spaceId,owner.accountId,turn.turnId];
      db.exec('BEGIN IMMEDIATE');
      try {
        const inserted=insert.run(...key,turn.text,turn.receivedAt).changes;
        if(inserted&&turn.attachmentId)saveAttachment.run(...key,turn.attachmentId,turn.attachmentName,'file_'+randomUUID());
        const saved=withoutNullAttachment(one.get(...key));
        if(saved.text!==turn.text||saved.attachmentId!==turn.attachmentId||saved.attachmentName!==turn.attachmentName){
          throw new ClientError(409,'该请求编号已用于另一条消息或附件');
        }
        db.exec('COMMIT');
        return saved;
      } catch(error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    list(owner){return list.all(owner.spaceId,owner.accountId).map(withoutNullAttachment);},
    markQueued(owner,turn){markQueued.run(owner.spaceId,owner.accountId,turn.turnId);},
    savedReply(owner,turn,scope){return cached.get(...receiptKey(owner,turn,scope))??null;},
    syncVerifiedReplies(owner,turns,scopes,replies){
      for(const [index,turn] of turns.entries()){
        const key=receiptKey(owner,turn,scopes[index]);
        const reply=replies?.[index];
        if(reply)save.run(...key,reply.replyId,reply.markdown);
        else forget.run(...key);
      }
    },
  };
}
function bind(instance,owner) {
  return {instance,tenantId:String(owner.spaceId),accountId:String(owner.accountId),conversationId:'leader-home'};
}
async function parseTurn(req) {
  const type=req.headers['content-type'];
  if(typeof type!=='string'||!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(type)){
    throw new ClientError(415,'需要 JSON 请求');
  }
  if(Number(req.headers['content-length'])>MAX_BYTES)throw new ClientError(413,'消息请求太大');
  let n=0; const chunks=[];
  for await(const chunk of req){
    n+=chunk.length;if(n>MAX_BYTES)throw new ClientError(413,'消息请求太大');
    chunks.push(chunk);
  }
  let x;try{x=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{throw new ClientError(400,'消息格式无效');}
  if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(field=>!['text','requestId','attachmentId'].includes(field))||
      !Object.hasOwn(x,'text')||!Object.hasOwn(x,'requestId')||
      (Object.hasOwn(x,'attachmentId')&&(typeof x.attachmentId!=='string'||!originalUploadId.test(x.attachmentId)))||
      typeof x.requestId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(x.requestId)||
      typeof x.text!=='string'||!x.text.trim()||x.text.length>4000)throw new ClientError(400,'消息文本或请求编号不合法');
  return {turnId:x.requestId,text:x.text.trim(),...(x.attachmentId?{attachmentId:x.attachmentId}:{})};
}

// The reverse proxy would forward only the two exact conversation operations.
// Work orders are kept on the existing Java routes and are never queued here.
// verifySession is the existing original Java / Node account pairing verifier.
// legacyHistory remains on the Java server and uses the same Java session.
function legacyWindow(history) {
  const selected=[];
  let bytes=0, omitted=false;
  for(let index=history.length-1;index>=0;index--){
    let turn=history[index];
    let size=Buffer.byteLength(JSON.stringify(turn)??'');
    if(size>LEGACY_WINDOW_BYTES && turn && typeof turn==='object'){
      turn={...turn};
      for(const field of ['user','assistant','assistantMarkdown']){
        if(typeof turn[field]==='string'&&turn[field].length>32768){
          turn[field]=turn[field].slice(0,32768)+'\n\n（内容过长，聊天中仅显示开头；原记录未删除。）';
          omitted=true;
        }
      }
      size=Buffer.byteLength(JSON.stringify(turn));
    }
    if(selected.length&&bytes+size>LEGACY_WINDOW_BYTES){omitted=true;break;}
    if(size>LEGACY_WINDOW_BYTES){omitted=true;continue;}
    selected.push(turn);bytes+=size;
  }
  selected.reverse();
  if(omitted||selected.length<history.length){
    selected.unshift({user:'系统提示',assistant:LEGACY_HISTORY_NOTICE,status:'complete',active:false,
      assistantMarkdown:LEGACY_HISTORY_NOTICE,workOrder:null});
  }
  return selected;
}
export function createOriginalChatHandler({verifySession,legacyHistory,verifyLegacyAccess,expectedOrigin,instance,stateDir,nativeDb,store,attachments,
  routePath=LEADER_CHAT_PATH,ready=async()=>true,now=Date.now,replyWaitMs=DEFAULT_REPLY_WAIT_MS,latePollMs=DEFAULT_LATE_POLL_MS}) {
  if(typeof verifySession!=='function'||typeof legacyHistory!=='function'||
     (verifyLegacyAccess!==undefined&&typeof verifyLegacyAccess!=='function')||
     !URL.canParse(expectedOrigin)||new URL(expectedOrigin).origin!==expectedOrigin||
     !/^https?:/.test(expectedOrigin)||!store||typeof now!=='function'||typeof ready!=='function'||
     !Number.isSafeInteger(replyWaitMs)||replyWaitMs<=0||!Number.isSafeInteger(latePollMs)||latePollMs<0||
     !Number.isSafeInteger(replyWaitMs+latePollMs))throw new TypeError('Invalid original chat service configuration');
  return async(req,res)=>{
    const json=(status,data)=>res.writeHead(status,{
      'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      ...(status===413?{Connection:'close'}:{})
    }).end(JSON.stringify(data));
    const ok=(data)=>json(200,{code:0,msg:'success',data});
    try{
      if(req.url!==routePath||!['GET','POST'].includes(req.method))return json(404,{code:404,data:null,msg:'找不到请求'});
      if(req.method==='POST'&&req.headers.origin!==expectedOrigin)return json(403,{code:403,data:null,msg:'来源验证失败'});
      const owner=await verifySession(req.headers.cookie);
      if(!ownerOk(owner))return json(401,{code:401,data:null,msg:'请先登录'});
      const binding=bind(instance,owner);
      if(req.method==='POST'){
        const input=await parseTurn(req);
        const access=await (verifyLegacyAccess??legacyHistory)(owner,req.headers.cookie);
        if(access!==true&&!Array.isArray(access))throw new Error("Legacy leader access unavailable");
        if(!await ready())throw new ClientError(503,'Vika is offline; no message was accepted.');
        if(!sameOwner(owner,await verifySession(req.headers.cookie)))return json(401,{code:401,data:null,msg:'请先登录'});
        let attachment;
        if(input.attachmentId){
          if(!attachments)throw new ClientError(503,'随消息发送附件暂不可用。');
          const saved=attachments.read(owner,input.attachmentId);
          if(!saved)throw new ClientError(404,'附件不存在。');
          if(saved.content.byteLength<=textAttachmentMaxBytes){
            attachment=parseTextAttachment({name:saved.filename,content:Buffer.from(saved.content).toString('base64')});
          }
          if(!attachment)throw new ClientError(422,'随消息发送目前只支持 4 KiB 以内的 UTF-8 文本文件（.txt）。');
        }
        // Reuse the persisted body, timestamp, and capability for an identical retry.
        const request={...input,receivedAt:now(),...(attachment?{attachmentName:attachment.name}:{})};
        buildChatTurn(binding,request);
        const turn=store.remember(owner,request);
        try {
          await queueChatTurn(stateDir,binding,turn,attachment);
        } catch(error) {
          // Body stays persisted as undelivered; retrying the same requestId
          // re-queues the identical turn without duplicating it.
          console.error('聊天消息未能写入执行队列',error);
          throw new ClientError(503,'消息已保留但尚未送达执行队列，可用原请求编号重新发送。');
        }
        try {
          store.markQueued(owner,turn);
        } catch(error) {
          // queueChatTurn already confirmed registration, so a lost local
          // marker must not be reported as a failed send. History reconciles
          // the original turn id against the queue and repairs the marker.
          console.error('聊天消息已写入执行队列，但本地送达标记写入失败',error);
        }
        return ok('消息已登记，等待回复。');
      }
      let history, legacyUnavailable=false;
      try {
        history=await legacyHistory(owner,req.headers.cookie);
        if(!Array.isArray(history))throw new Error('Legacy history unavailable');
      } catch(error) {
        if(error instanceof ClientError&&[401,403].includes(error.status))throw error;
        if(!verifyLegacyAccess)throw error;
        // Entitlement is checked separately from the potentially large
        // history body, so an oversized/failed legacy read can degrade
        // without hiding ordinary turns or their verified replies.
        const access=await verifyLegacyAccess(owner,req.headers.cookie);
        if(access!==true&&!Array.isArray(access))throw error;
        history=[];legacyUnavailable=true;
      }
      history=legacyWindow(history);
      if(legacyUnavailable)history.unshift({user:'系统提示',assistant:LEGACY_HISTORY_NOTICE,
        status:'complete',active:false,assistantMarkdown:LEGACY_HISTORY_NOTICE,workOrder:null});
      if(!sameOwner(owner,await verifySession(req.headers.cookie)))return json(401,{code:401,data:null,msg:'请先登录'});
      const readAt=now();
      const turns=store.list(owner);
      const built=turns.map(turn=>buildChatTurn(binding,turn));
      const scopes=built.map(turn=>turn.scope);
      // A turn marked undelivered may only have lost its local marker after
      // reaching the queue. Reconcile by the original turn id before ever
      // asserting undelivered; repair the marker when the queue confirms.
      // Unknown queue state also must not assert undelivered, while a turn
      // definitively absent from the queue keeps #281 undelivered semantics.
      const delivery=new Map();
      for(const turn of turns){
        if(turn.delivery!=='undelivered')continue;
        try {
          if(await chatTurnQueued(stateDir,binding,turn)){
            let markerUnavailable=false;
            try { store.markQueued(owner,turn); }
            catch(error) {
              markerUnavailable=true;
              console.error('聊天消息已在执行队列中，但送达标记恢复失败',error);
            }
            delivery.set(turn.turnId,{undelivered:false,markerUnavailable});
          } else {
            delivery.set(turn.turnId,{undelivered:true});
          }
        } catch(error) {
          console.error('无法核对聊天消息是否已写入执行队列，不再断言未送达',error);
          delivery.set(turn.turnId,{undelivered:false,checkUnavailable:true});
        }
      }
      let orders, workOrdersUnavailable=false;
      try { orders=readNativeWorkOrders(nativeDb,built); }
      catch { workOrdersUnavailable=true; }
      let replies, unavailable=false, receiptCacheUnavailable=false;
      // The cache is only a copy for later outages. Its write failure must not
      // hide replies verified from the native store in this very read, but it
      // stays diagnosable via the log and a per-turn flag.
      const syncCache=(verified)=>{
        try { store.syncVerifiedReplies(owner,turns,scopes,verified); }
        catch(error) {
          receiptCacheUnavailable=true;
          console.error('聊天回执缓存写入失败，本次已核验回复仍按原端结果返回',error);
        }
      };
      try {
        replies=readVikaChatReplies(nativeDb,scopes);
      } catch(error) {
        if(!(error instanceof NativeReplyUnavailable)){
          // A later outage must not restore an answer from an invalid source.
          syncCache(null);
          throw error;
        }
        unavailable=true;
      }
      if(!unavailable)syncCache(replies);
      const ordinary=turns.map((turn,index)=>{
        const reply=unavailable?store.savedReply(owner,turn,scopes[index]):replies[index];
        const age=readAt-turn.receivedAt;
        const nativeWorkOrders=orders?.[index]??[];
        const workActive=nativeWorkOrders.some(order=>order.active);
        const timedOut=!reply&&age>=replyWaitMs;
        // A turn that never reached the queue is not awaiting a reply and
        // must never age into timed_out. A genuine reply or tracked work
        // order still wins: it proves delivery happened despite local state.
        const reconciled=delivery.get(turn.turnId);
        const undelivered=reconciled?reconciled.undelivered:turn.delivery==='undelivered';
        // After dispatch, the tracked work order explains the wait until a genuine reply arrives.
        const status=reply?'complete':nativeWorkOrders.length?'dispatched':undelivered?'undelivered':unavailable?'reply_unavailable':timedOut?'timed_out':'pending';
        const notice=status==='undelivered'?UNDELIVERED_NOTICE:status==='reply_unavailable'?OFFLINE_NOTICE:status==='timed_out'?WAIT_NOTICE:null;
        return {user:turn.text,...(turn.attachmentName?{attachmentName:turn.attachmentName}:{}),assistant:reply?.markdown??notice,status,
          ...(status==='undelivered'?{requestId:turn.turnId,
            ...(turn.attachmentId?{attachmentId:turn.attachmentId}:{})}:{}),
          active:workActive||(status!=='undelivered'&&!reply&&age<replyWaitMs+latePollMs),
          assistantMarkdown:reply?.markdown??null,workOrder:null,
          ...(nativeWorkOrders.length?{nativeWorkOrders}:{}),...(workOrdersUnavailable?{nativeWorkOrdersUnavailable:true}:{}),
          ...(receiptCacheUnavailable?{receiptCacheUnavailable:true}:{}),
          ...(reconciled?.markerUnavailable?{deliveryMarkerUnavailable:true}:{}),
          ...(reconciled?.checkUnavailable?{deliveryCheckUnavailable:true}:{})};
      });
      return ok([...history,...ordinary]);
    }catch(e){
      if(!res.headersSent&&!res.destroyed){
        const status=e instanceof ClientError?e.status:503;
        json(status,{code:status,data:null,msg:e instanceof ClientError?e.message:'普通聊天服务暂未就绪'});
      }
    }
  };
}
